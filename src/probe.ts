import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, mkdirSync } from 'node:fs'
import {
  clampInteger,
  computeCompetitionAccountBests,
  isLiveRunningExperiment,
  normalizeSotaVerdict,
  sortAccountBests
} from './scoring'
import type {
  CompetitionAccountBest,
  CompetitionZhSummary,
  ExperimentZhSummary,
  LiveDockerContainer,
  MetricDirection,
  PluginSettings,
  RsiAccount,
  RsiBoardSnapshot,
  RsiCompetition,
  RsiExperiment,
  RsiExperimentDetails,
  RsiSources,
  RsiSummary,
  SshRoute
} from './types'

export interface CommandExecOptions {
  timeout: number
  maxBuffer: number
  env?: Record<string, string | undefined>
  input?: string
}

export type CommandExecFn = (
  file: string,
  args: string[],
  options: CommandExecOptions
) => Promise<{ stdout: string; stderr: string }>

export const MAX_SNAPSHOT_BYTES = 196 * 1024 // Strictly below 200 KiB (204,800 bytes)
export const SUPPORTED_SCHEMA_VERSION = 1
export const PRIMARY_SSH_CONNECT_TIMEOUT_SEC = 6
export const FALLBACK_SSH_CONNECT_TIMEOUT_SEC = 4
export const MIN_HTTP_READ_TIMEOUT_SEC = 35
export const MIN_SSH_PROCESS_TIMEOUT_SEC = 42

const DEFAULT_MAX_BUFFER = 8 * 1024 * 1024
const SSH_TARGET_RE = /^[A-Za-z0-9._-]+(?:@[A-Za-z0-9._-]+)?$/
const LOOPBACK_HTTP_URL_RE =
  /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d{1,5}))?(?:\/[^\s'"<>]*)?$/i

export function isValidSshTarget(target: string): boolean {
  const trimmed = target.trim()
  if (!trimmed || trimmed.startsWith('-') || trimmed.length > 128) return false
  return SSH_TARGET_RE.test(trimmed)
}

export function parseSshRoutes(raw: string): SshRoute[] {
  const seen = new Set<string>()
  const routes: SshRoute[] = []

  const tokens = raw
    .split(/[\n,|]+/)
    .map((part) => part.trim())
    .filter(Boolean)

  for (const token of tokens) {
    if (token.includes('>')) {
      const parts = token.split('>').map((s) => s.trim())
      if (parts.length !== 2) continue
      const [jumpHost, target] = parts
      if (!isValidSshTarget(jumpHost) || !isValidSshTarget(target)) continue
      const display = `${jumpHost}>${target}`
      if (seen.has(display)) continue
      seen.add(display)
      routes.push({ jumpHost, target, display })
      continue
    }

    if (!isValidSshTarget(token)) continue
    if (seen.has(token)) continue
    seen.add(token)
    routes.push({ target: token, display: token })
  }

  return routes
}

export function isValidLoopbackHttpUrl(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 512 || trimmed.includes('@')) return false
  const m = trimmed.match(LOOPBACK_HTTP_URL_RE)
  if (!m) return false
  if (m[1]) {
    const port = Number(m[1])
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:') return false
    if (parsed.username || parsed.password) return false
    const host = parsed.hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1'
  } catch {
    return false
  }
}

export function sanitizeLoopbackHttpUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  return isValidLoopbackHttpUrl(trimmed) ? trimmed : fallback
}

export function buildApiRequestUrl(
  baseUrl: string,
  opts: { ownOnly: boolean; limit: number }
): string {
  if (!isValidLoopbackHttpUrl(baseUrl)) {
    throw new Error('Unsafe non-loopback API URL rejected')
  }
  const url = new URL(baseUrl.trim())
  const safeLimit = clampInteger(opts.limit, 150, 20, 200)
  url.searchParams.set('compact', 'true')
  url.searchParams.set('own_only', opts.ownOnly ? 'true' : 'false')
  url.searchParams.set('limit', String(safeLimit))
  return url.toString()
}

export function buildExecEnv(): Record<string, string | undefined> {
  const defaultPath = '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin'
  const existingPath = process.env.PATH || ''
  const combinedPath = existingPath ? `${existingPath}:${defaultPath}` : defaultPath
  return {
    ...process.env,
    LC_ALL: 'C',
    LANG: 'C',
    PATH: combinedPath
  }
}

export function getSharedControlMasterDir(): string {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'default'
  return `/tmp/orca-ssh-cm-${uid}`
}

export function ensureSharedControlMasterDir(dir: string = getSharedControlMasterDir()): string {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    chmodSync(dir, 0o700)
  } catch {
    // best-effort; ssh falls back cleanly if socket directory is unavailable
  }
  return dir
}

export function resolveRouteConnectTimeoutSec(sshTimeoutSec: number, routeIndex: number): number {
  const clamped = clampInteger(sshTimeoutSec, 12, 3, 60)
  const cap = routeIndex > 0 ? FALLBACK_SSH_CONNECT_TIMEOUT_SEC : PRIMARY_SSH_CONNECT_TIMEOUT_SEC
  return Math.min(clamped, cap)
}

export function resolveProbeTimeouts(sshTimeoutSec: number): {
  httpReadTimeoutSec: number
  sshProcessTimeoutMs: number
} {
  const configured = clampInteger(sshTimeoutSec, 12, 3, 60)
  const httpReadTimeoutSec = Math.max(configured, MIN_HTTP_READ_TIMEOUT_SEC)
  const sshProcessTimeoutSec = Math.max(httpReadTimeoutSec + 7, MIN_SSH_PROCESS_TIMEOUT_SEC)
  return {
    httpReadTimeoutSec,
    sshProcessTimeoutMs: sshProcessTimeoutSec * 1000
  }
}

export interface BuildSshArgsOptions {
  routeIndex?: number
  isFallback?: boolean
  controlDir?: string
}

export function buildSshArgs(
  route: SshRoute,
  sshTimeoutSec: number,
  options: BuildSshArgsOptions = {}
): string[] {
  const routeIndex =
    typeof options.routeIndex === 'number'
      ? options.routeIndex
      : options.isFallback
        ? 1
        : 0
  const connectTimeout = resolveRouteConnectTimeoutSec(sshTimeoutSec, routeIndex)
  const cmDir = ensureSharedControlMasterDir(options.controlDir)

  const commonOpts = [
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    `ConnectTimeout=${connectTimeout}`,
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3'
  ]

  const localOpts = [
    '-T',
    '-o',
    'BatchMode=yes',
    '-o',
    `ConnectTimeout=${connectTimeout}`,
    '-o',
    'StrictHostKeyChecking=accept-new',
    '-o',
    'ControlMaster=auto',
    '-o',
    `ControlPath=${cmDir}/%C`,
    '-o',
    'ControlPersist=300',
    '-o',
    'ServerAliveInterval=15',
    '-o',
    'ServerAliveCountMax=3'
  ]

  if (route.jumpHost) {
    if (!isValidSshTarget(route.jumpHost) || !isValidSshTarget(route.target)) {
      throw new Error(`Unsafe SSH route rejected: ${route.jumpHost}>${route.target}`)
    }
    return [
      ...localOpts,
      '--',
      route.jumpHost,
      'ssh',
      ...commonOpts,
      '--',
      route.target,
      'python3',
      '-'
    ]
  }

  if (!isValidSshTarget(route.target)) {
    throw new Error(`Unsafe SSH target rejected: ${route.target}`)
  }
  return [...localOpts, '--', route.target, 'python3', '-']
}

export function sanitizeErrorText(raw: string): string {
  return raw
    .replace(/(?:Bearer|Token|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '[redacted]')
    .replace(/(?:cookie|authorization|x-api-key|password|secret)\s*[:=]\s*[^\s;,'"]+/gi, '[redacted]')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, 260)
}

/**
 * Pure Python 3 stdlib loopback HTTP probe piped over SSH.
 * Strictly bypasses proxy environment variables via ProxyHandler({}).
 * Never sends or echoes cookies, tokens, or authorization headers.
 */
export function buildRemotePythonProbeScript(requestUrl: string, timeoutSec: number): string {
  if (!isValidLoopbackHttpUrl(requestUrl)) {
    throw new Error('Unsafe non-loopback request URL rejected')
  }
  const safeTimeout = clampInteger(timeoutSec, 12, 3, 60)
  const cfgJson = JSON.stringify({
    url: requestUrl,
    timeout: safeTimeout
  })

  return [
    'import json, sys, urllib.error, urllib.request',
    'from urllib.parse import urlsplit',
    '',
    `CFG = json.loads(${JSON.stringify(cfgJson)})`,
    '',
    'def is_loopback(raw_url):',
    '    try:',
    '        p = urlsplit(str(raw_url))',
    '    except Exception:',
    '        return False',
    '    if p.scheme != "http" or p.username or p.password:',
    '        return False',
    '    host = (p.hostname or "").lower()',
    '    return host in ("127.0.0.1", "localhost", "::1")',
    '',
    'def emit(obj):',
    '    sys.stdout.write(json.dumps(obj, ensure_ascii=False))',
    '    sys.stdout.flush()',
    '',
    'url = CFG.get("url", "")',
    'timeout = max(3, min(60, int(CFG.get("timeout", 35))))',
    'if not is_loopback(url):',
    '    emit({"ok": False, "status": 0, "kind": "api_error", "message": "Rejected non-loopback API URL"})',
    '    sys.exit(0)',
    '',
    'opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))',
    'req = urllib.request.Request(',
    '    url,',
    '    method="GET",',
    '    headers={"Accept": "application/json", "User-Agent": "orca-rsi-experiments-board/0.4.0"},',
    ')',
    '',
    'try:',
    '    with opener.open(req, timeout=timeout) as resp:',
    '        status = int(getattr(resp, "status", 200) or 200)',
    '        raw = resp.read(8 * 1024 * 1024)',
    '    text = raw.decode("utf-8", errors="replace")',
    '    payload = json.loads(text)',
    '    if not isinstance(payload, dict):',
    '        emit({"ok": False, "status": status, "kind": "api_error", "message": "Unexpected non-object JSON payload"})',
    '    else:',
    '        emit({"ok": True, "status": status, "payload": payload})',
    'except urllib.error.HTTPError as exc:',
    '    code = int(getattr(exc, "code", 0) or 0)',
    '    if code in (401, 404):',
    '        emit({',
    '            "ok": False,',
    '            "status": code,',
    '            "kind": "api_not_ready",',
    '            "message": f"HTTP {code}: /api/rsi-experiments 尚未上线或尚未开放免鉴权只读端点（等待 kaggle_dashboard 更新）。",',
    '        })',
    '    else:',
    '        reason = str(getattr(exc, "reason", "HTTP error") or "HTTP error")[:120]',
    '        emit({',
    '            "ok": False,',
    '            "status": code,',
    '            "kind": "api_error",',
    '            "message": f"HTTP {code}: {reason}",',
    '        })',
    'except urllib.error.URLError as exc:',
    '    reason = str(getattr(exc, "reason", exc) or "Connection error")[:160]',
    '    emit({"ok": False, "status": 0, "kind": "api_error", "message": f"Loopback API unreachable: {reason}"})',
    'except (ValueError, json.JSONDecodeError):',
    '    emit({"ok": False, "status": 200, "kind": "api_error", "message": "Invalid JSON returned by /api/rsi-experiments"})',
    'except Exception as exc:',
    '    emit({"ok": False, "status": 0, "kind": "api_error", "message": f"Probe error: {type(exc).__name__}"})',
    ''
  ].join('\n')
}

export const defaultExecRunner: CommandExecFn = (file, args, options) => {
  return new Promise((resolve, reject) => {
    const child: ChildProcess = spawn(file, args, {
      env: options.env,
      stdio: ['pipe', 'pipe', 'pipe']
    })

    const stdoutChunks: Buffer[] = []
    const stderrChunks: Buffer[] = []
    let stdoutLen = 0
    let stderrLen = 0
    let settled = false

    const maxBuffer = options.maxBuffer || DEFAULT_MAX_BUFFER
    const timeoutMs = Math.max(1000, options.timeout || 15000)

    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill('SIGKILL')
      } catch {
        // ignore kill error
      }
      reject(new Error(`Command timed out after ${Math.round(timeoutMs / 1000)}s`))
    }, timeoutMs)

    const finish = (err: Error | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const stdout = Buffer.concat(stdoutChunks).toString('utf8')
      const stderr = Buffer.concat(stderrChunks).toString('utf8')
      if (err) {
        reject(err)
      } else {
        resolve({ stdout, stderr })
      }
    }

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutLen += chunk.length
      if (stdoutLen > maxBuffer) {
        try {
          child.kill('SIGKILL')
        } catch {
          // ignore
        }
        finish(new Error(`Command stdout exceeded ${maxBuffer} bytes`))
        return
      }
      stdoutChunks.push(chunk)
    })

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrLen += chunk.length
      if (stderrLen <= maxBuffer) {
        stderrChunks.push(chunk)
      }
    })

    child.on('error', (err: unknown) => {
      finish(err instanceof Error ? err : new Error(String(err)))
    })

    child.on('close', (code: number | null) => {
      if (code === 0) {
        finish(null)
      } else {
        const stderr = Buffer.concat(stderrChunks).toString('utf8').trim()
        finish(new Error(sanitizeErrorText(stderr || `Process exited with code ${code}`)))
      }
    })

    if (options.input !== undefined && child.stdin) {
      child.stdin.on('error', () => {
        // ignore EPIPE if remote closes early
      })
      child.stdin.end(options.input, 'utf8')
    } else {
      child.stdin?.end()
    }
  })
}

function asNonNegInt(raw: unknown, fallback = 0): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback
}

function asNullableNumber(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
  return Number.isFinite(n) ? n : null
}

function asNullableString(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  return trimmed ? trimmed : null
}

function asNullableRound(raw: unknown): number | string | null {
  if (raw === null || raw === undefined) return null
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    return trimmed ? trimmed : null
  }
  return null
}

export function normalizeLiveDockerContainer(raw: unknown): LiveDockerContainer | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const containerName = asNullableString(obj.container_name)
  if (!containerName) return null
  return {
    container_name: containerName,
    image: asNullableString(obj.image),
    status_text: asNullableString(obj.status_text),
    uptime: asNullableString(obj.uptime),
    competition: asNullableString(obj.competition),
    competition_title: asNullableString(obj.competition_title),
    run_id: asNullableString(obj.run_id),
    gpu_slot: asNullableString(obj.gpu_slot),
    brain_model: asNullableString(obj.brain_model),
    worker_model: asNullableString(obj.worker_model),
    harness_id: asNullableString(obj.harness_id),
    current_stage: asNullableString(obj.current_stage),
    current_round: asNullableRound(obj.current_round)
  }
}

function asStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const t = item.trim()
    if (!t || seen.has(t)) continue
    seen.add(t)
    out.push(t)
  }
  return out
}

function asNumberRecord(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim()
    if (!key) continue
    const n = asNullableNumber(v)
    if (n !== null) {
      out[key] = n
    }
  }
  return out
}

function asDirection(raw: unknown): MetricDirection {
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'minimize'
    ? 'minimize'
    : 'maximize'
}

function asNullableBoolean(raw: unknown): boolean | null {
  if (typeof raw === 'boolean') return raw
  return null
}

export function normalizeCompetitionZhSummary(raw: unknown): CompetitionZhSummary | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const overview = asNullableString(obj.overview)
  const keyRoutes = asStringArray(obj.key_routes)
  const nextFocus = asNullableString(obj.next_focus)
  if (!overview && keyRoutes.length === 0 && !nextFocus) return undefined
  const out: CompetitionZhSummary = {}
  if (overview) out.overview = overview
  if (keyRoutes.length > 0) out.key_routes = keyRoutes
  if (nextFocus) out.next_focus = nextFocus
  return out
}

export function normalizeCompetitionAccountBests(
  raw: unknown,
  direction: MetricDirection,
  preferPrivate = false
): CompetitionAccountBest[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const seen = new Set<string>()
  const items: CompetitionAccountBest[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const obj = item as Record<string, unknown>
    const account = asNullableString(obj.account)
    if (!account || seen.has(account)) continue
    seen.add(account)
    const role = asNullableString(obj.account_role) || 'test'
    const label = asNullableString(obj.account_label) || (role === 'main' ? '主号' : '测试号')
    const bestPub = asNullableNumber(obj.best_public_score)
    const bestPriv = asNullableNumber(obj.best_private_score)
    const bestCv = asNullableNumber(obj.best_cv_score)
    const pubRank = asNullableNumber(obj.public_rank)
    const privRank = asNullableNumber(obj.private_rank)
    const entry: CompetitionAccountBest = {
      account,
      account_role: role,
      account_label: label,
      submitted_count: asNonNegInt(obj.submitted_count),
      total_count: asNonNegInt(obj.total_count)
    }
    if (bestPub !== null) entry.best_public_score = bestPub
    if (bestPriv !== null) entry.best_private_score = bestPriv
    if (bestCv !== null) entry.best_cv_score = bestCv
    if (pubRank !== null) entry.public_rank = pubRank
    if (privRank !== null) entry.private_rank = privRank
    items.push(entry)
  }
  return items.length > 0 ? sortAccountBests(items, direction, preferPrivate) : undefined
}

export function normalizeExperimentZhSummary(raw: unknown): ExperimentZhSummary | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const headline = asNullableString(obj.headline)
  const method = asNullableString(obj.method)
  const takeaway = asNullableString(obj.takeaway)
  if (!headline && !method && !takeaway) return undefined
  const out: ExperimentZhSummary = {}
  if (headline) out.headline = headline
  if (method) out.method = method
  if (takeaway) out.takeaway = takeaway
  return out
}

export function normalizeExperimentDetails(raw: unknown): RsiExperimentDetails {
  const obj = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}

  let syncedToMain = Boolean(obj.synced_to_main)
  if (!syncedToMain) {
    for (const [key, val] of Object.entries(obj)) {
      if (key.startsWith('synced_to_') && Boolean(val)) {
        syncedToMain = true
        break
      }
    }
  }

  const description = asNullableString(obj.description)
  const notesExcerpt = asNullableString(obj.notes_excerpt) || asNullableString(obj.notes)
  const hypothesis = asNullableString(obj.hypothesis)
  const failureReason = asNullableString(obj.failure_reason)
  const ensembleWeights = asNumberRecord(obj.ensemble_weights)
  const hardware = asNullableString(obj.hardware)
  const commitId = asNullableString(obj.commit_id)

  const out: RsiExperimentDetails = {}
  if (description) out.description = description
  if (notesExcerpt) out.notes_excerpt = notesExcerpt
  if (hypothesis) out.hypothesis = hypothesis
  if (failureReason) out.failure_reason = failureReason
  if (Object.keys(ensembleWeights).length > 0) out.ensemble_weights = ensembleWeights
  if (hardware) out.hardware = hardware
  if (commitId) out.commit_id = commitId
  if (syncedToMain) out.synced_to_main = true
  return out
}

export function normalizeExperiment(raw: unknown, index: number): RsiExperiment | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>

  const competition = asNullableString(obj.competition) || 'unknown'
  const competitionTitle = asNullableString(obj.competition_title) || competition
  const submissionRef = asNullableString(obj.submission_ref)
  const runId = asNullableString(obj.run_id)
  const id =
    asNullableString(obj.id) ||
    (submissionRef ? `sub:${submissionRef}` : runId ? `run:${runId}` : `exp:${index}`)

  const publicScore = asNullableNumber(obj.public_score)
  const privateScore = asNullableNumber(obj.private_score)
  const status = asNullableString(obj.status) || (publicScore !== null ? 'complete' : 'local')
  const sourceType = asNullableString(obj.source_type) || 'local_experiment'
  const hasSubmission =
    sourceType === 'manifest_submission' ||
    Boolean(submissionRef) ||
    publicScore !== null ||
    privateScore !== null

  const account = asNullableString(obj.account)
  const accountRole = asNullableString(obj.account_role) || (account ? 'test' : 'unknown')
  const accountLabel =
    asNullableString(obj.account_label) ||
    (accountRole === 'main' ? '主号' : account ? '测试号' : '本地')

  const zhSummary = normalizeExperimentZhSummary(obj.zh_summary)
  const publicRank = asNullableNumber(obj.public_rank)
  const privateRank = asNullableNumber(obj.private_rank)
  const legacyRank = asNullableNumber(obj.rank)

  const exp: RsiExperiment = {
    id,
    timestamp: asNullableString(obj.timestamp),
    competition,
    competition_title: competitionTitle,
    metric: asNullableString(obj.metric),
    direction: asDirection(obj.direction),
    account,
    account_role: accountRole,
    account_label: accountLabel,
    source_type: sourceType,
    run_id: runId,
    submission_ref: submissionRef,
    title: asNullableString(obj.title) || runId || id,
    method_summary: asNullableString(obj.method_summary),
    model_families: asStringArray(obj.model_families),
    optimization_tags: asStringArray(obj.optimization_tags),
    cv_score: asNullableNumber(obj.cv_score),
    cv_scheme: asNullableString(obj.cv_scheme),
    public_score: publicScore,
    private_score: privateScore,
    open_sota_score: asNullableNumber(obj.open_sota_score),
    delta_open_sota: asNullableNumber(obj.delta_open_sota),
    sota_verdict: normalizeSotaVerdict(obj.sota_verdict, status, hasSubmission),
    rank: legacyRank ?? publicRank,
    total_teams: asNullableNumber(obj.total_teams),
    status,
    is_opensota_derived: Boolean(obj.is_opensota_derived),
    oof_exists: Boolean(obj.oof_exists),
    pred_exists: Boolean(obj.pred_exists),
    brain_model: asNullableString(obj.brain_model),
    worker_model: asNullableString(obj.worker_model),
    harness_id: asNullableString(obj.harness_id),
    details: normalizeExperimentDetails(obj.details)
  }

  if (publicRank !== null) {
    exp.public_rank = publicRank
  }
  if (privateRank !== null) {
    exp.private_rank = privateRank
  }
  if (zhSummary) {
    exp.zh_summary = zhSummary
  }

  return exp
}

export function normalizeRsiPayload(rawPayload: unknown): {
  ok: true
  schemaVersion: number
  generatedAt: string | null
  sources: RsiSources
  accounts: RsiAccount[]
  competitions: RsiCompetition[]
  summary: RsiSummary
  liveDockerAvailable: boolean
  runningDockerCount: number
  liveDockerContainers: LiveDockerContainer[]
  experiments: RsiExperiment[]
} | {
  ok: false
  message: string
} {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return { ok: false, message: 'Invalid RSI payload: expected JSON object' }
  }
  const obj = rawPayload as Record<string, unknown>
  const schemaVersion = typeof obj.schema_version === 'number' ? obj.schema_version : NaN
  if (schemaVersion !== SUPPORTED_SCHEMA_VERSION) {
    return {
      ok: false,
      message: `Unsupported schema_version=${String(obj.schema_version)} (expected ${SUPPORTED_SCHEMA_VERSION})`
    }
  }

  const rawSources =
    obj.sources && typeof obj.sources === 'object' && !Array.isArray(obj.sources)
      ? (obj.sources as Record<string, unknown>)
      : {}
  const sources: RsiSources = {
    manifest_rows: asNonNegInt(rawSources.manifest_rows),
    ledger_rows: asNonNegInt(rawSources.ledger_rows),
    ledger_parse_warnings: asNonNegInt(rawSources.ledger_parse_warnings),
    runs_scanned: asNonNegInt(rawSources.runs_scanned),
    db_available: Boolean(rawSources.db_available)
  }

  const rawSummary =
    obj.summary && typeof obj.summary === 'object' && !Array.isArray(obj.summary)
      ? (obj.summary as Record<string, unknown>)
      : {}

  const hasSummaryDockerCount = typeof rawSummary.running_docker_count === 'number'
  const hasLiveDockerArray = Array.isArray(obj.live_docker_containers)
  const liveDockerAvailable = hasSummaryDockerCount || hasLiveDockerArray

  const liveDockerContainers: LiveDockerContainer[] = []
  if (liveDockerAvailable && Array.isArray(obj.live_docker_containers)) {
    const seenContainers = new Set<string>()
    for (const item of obj.live_docker_containers) {
      const normalizedContainer = normalizeLiveDockerContainer(item)
      if (!normalizedContainer) continue
      if (seenContainers.has(normalizedContainer.container_name)) continue
      seenContainers.add(normalizedContainer.container_name)
      liveDockerContainers.push(normalizedContainer)
    }
  }

  const runningDockerCount = liveDockerAvailable
    ? hasSummaryDockerCount &&
      Number.isFinite(rawSummary.running_docker_count as number) &&
      (rawSummary.running_docker_count as number) >= 0
      ? Math.round(rawSummary.running_docker_count as number)
      : liveDockerContainers.length
    : 0

  const containersByComp = new Map<string, string[]>()
  for (const container of liveDockerContainers) {
    if (!container.competition) continue
    const list = containersByComp.get(container.competition)
    if (list) {
      list.push(container.container_name)
    } else {
      containersByComp.set(container.competition, [container.container_name])
    }
  }

  const accounts: RsiAccount[] = Array.isArray(obj.accounts)
    ? obj.accounts
        .map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return null
          const a = item as Record<string, unknown>
          const username = asNullableString(a.username)
          if (!username) return null
          const role = asNullableString(a.role) || 'test'
          const label = asNullableString(a.label) || (role === 'main' ? '主号' : '测试号')
          return {
            username,
            role,
            label,
            count: asNonNegInt(a.count)
          }
        })
        .filter((a): a is RsiAccount => a !== null)
    : []

  const experiments: RsiExperiment[] = Array.isArray(obj.experiments)
    ? obj.experiments
        .map((item, idx) => normalizeExperiment(item, idx))
        .filter((e): e is RsiExperiment => e !== null)
    : []

  const competitions: RsiCompetition[] = Array.isArray(obj.competitions)
    ? obj.competitions
        .map((item): RsiCompetition | null => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return null
          const c = item as Record<string, unknown>
          const slug = asNullableString(c.slug)
          if (!slug) return null
          const direction = asDirection(c.direction)
          const rawDockerNames = liveDockerAvailable ? asStringArray(c.running_docker_names) : []
          const derivedNames = liveDockerAvailable ? containersByComp.get(slug) || [] : []
          const runningDockerNames = rawDockerNames.length > 0 ? rawDockerNames : derivedNames
          const hasCompDockerCount =
            typeof c.running_docker_count === 'number' &&
            Number.isFinite(c.running_docker_count) &&
            c.running_docker_count >= 0
          const compRunningDockerCount = liveDockerAvailable
            ? hasCompDockerCount
              ? Math.round(c.running_docker_count as number)
              : runningDockerNames.length
            : 0
          const zhSummary = normalizeCompetitionZhSummary(c.zh_summary)
          const deadline = asNullableString(c.deadline)
          const competitionStatus = asNullableString(c.competition_status)
          const isExpired = asNullableBoolean(c.is_expired)
          const teamCount = asNullableNumber(c.team_count)
          const awardsMedals = asNullableBoolean(c.awards_medals)
          const hasPrivateLb = asNullableBoolean(c.has_private_lb)
          const mainBestPrivateScore = asNullableNumber(c.main_best_private_score)
          const mainBestPrivateRank = asNullableNumber(c.main_best_private_rank)
          const mainBestPublicRank = asNullableNumber(c.main_best_public_rank)
          const allOwnBestPrivateScore = asNullableNumber(c.all_own_best_private_score)
          const allOwnBestPrivateAccount = asNullableString(c.all_own_best_private_account)
          const allOwnBestPrivateRank = asNullableNumber(c.all_own_best_private_rank)
          const preferPrivate =
            hasPrivateLb === true ||
            mainBestPrivateScore !== null ||
            allOwnBestPrivateScore !== null

          const parsedAccountBests = normalizeCompetitionAccountBests(
            c.account_bests,
            direction,
            preferPrivate
          )
          const computedAccountBests =
            parsedAccountBests ??
            computeCompetitionAccountBests({ slug, direction }, experiments, preferPrivate).map(
              (entry) => {
                const compact: CompetitionAccountBest = {
                  account: entry.account,
                  account_role: entry.account_role,
                  account_label: entry.account_label,
                  submitted_count: entry.submitted_count,
                  total_count: entry.total_count
                }
                if (entry.best_public_score !== null && entry.best_public_score !== undefined) {
                  compact.best_public_score = entry.best_public_score
                }
                if (entry.best_private_score !== null && entry.best_private_score !== undefined) {
                  compact.best_private_score = entry.best_private_score
                }
                if (entry.best_cv_score !== null && entry.best_cv_score !== undefined) {
                  compact.best_cv_score = entry.best_cv_score
                }
                if (entry.public_rank !== null && entry.public_rank !== undefined) {
                  compact.public_rank = entry.public_rank
                }
                if (entry.private_rank !== null && entry.private_rank !== undefined) {
                  compact.private_rank = entry.private_rank
                }
                return compact
              }
            )

          const comp: RsiCompetition = {
            slug,
            title: asNullableString(c.title) || slug,
            metric: asNullableString(c.metric) || '',
            direction,
            open_sota_score: asNullableNumber(c.open_sota_score),
            main_best_score: asNullableNumber(c.main_best_score),
            all_own_best_score: asNullableNumber(c.all_own_best_score),
            all_own_best_account: asNullableString(c.all_own_best_account),
            count: asNonNegInt(c.count),
            submitted_count: asNonNegInt(c.submitted_count),
            pending_count: asNonNegInt(c.pending_count),
            running_docker_count: compRunningDockerCount,
            running_docker_names: runningDockerNames
          }
          if (deadline !== null) comp.deadline = deadline
          if (competitionStatus !== null) comp.competition_status = competitionStatus
          if (isExpired !== null) comp.is_expired = isExpired
          if (teamCount !== null) comp.team_count = teamCount
          if (awardsMedals !== null) comp.awards_medals = awardsMedals
          if (hasPrivateLb !== null) comp.has_private_lb = hasPrivateLb
          if (mainBestPrivateScore !== null) comp.main_best_private_score = mainBestPrivateScore
          if (mainBestPrivateRank !== null) comp.main_best_private_rank = mainBestPrivateRank
          if (mainBestPublicRank !== null) comp.main_best_public_rank = mainBestPublicRank
          if (allOwnBestPrivateScore !== null) comp.all_own_best_private_score = allOwnBestPrivateScore
          if (allOwnBestPrivateAccount !== null) {
            comp.all_own_best_private_account = allOwnBestPrivateAccount
          }
          if (allOwnBestPrivateRank !== null) comp.all_own_best_private_rank = allOwnBestPrivateRank
          if (zhSummary) {
            comp.zh_summary = zhSummary
          }
          if (computedAccountBests.length > 0) {
            comp.account_bests = computedAccountBests
          }
          return comp
        })
        .filter((c): c is RsiCompetition => c !== null)
    : []

  const summary: RsiSummary = {
    total: asNonNegInt(rawSummary.total, experiments.length),
    submitted: asNonNegInt(rawSummary.submitted),
    pending: asNonNegInt(rawSummary.pending),
    local_only: asNonNegInt(rawSummary.local_only),
    beats_opensota: asNonNegInt(rawSummary.beats_opensota),
    pure_rsi_runs: asNonNegInt(rawSummary.pure_rsi_runs),
    running_docker_count: runningDockerCount,
    by_account: asNumberRecord(rawSummary.by_account),
    by_source: asNumberRecord(rawSummary.by_source)
  }

  return {
    ok: true,
    schemaVersion,
    generatedAt: asNullableString(obj.generated_at),
    sources,
    accounts,
    competitions,
    summary,
    liveDockerAvailable,
    runningDockerCount,
    liveDockerContainers,
    experiments
  }
}

export function measureSnapshotBytes(snapshot: RsiBoardSnapshot): number {
  return Buffer.byteLength(JSON.stringify(snapshot), 'utf8')
}

function truncateStr(val: string | null, maxLen: number): string | null {
  if (!val || val.length <= maxLen) return val
  return `${val.slice(0, Math.max(1, maxLen - 1))}…`
}

function truncateOptStr(val: string | null | undefined, maxLen: number): string | undefined {
  if (!val) return undefined
  if (val.length <= maxLen) return val
  return `${val.slice(0, Math.max(1, maxLen - 1))}…`
}

function compactDetails(raw: RsiExperimentDetails): RsiExperimentDetails {
  const out: RsiExperimentDetails = {}
  if (raw.description) out.description = raw.description
  if (raw.notes_excerpt) out.notes_excerpt = raw.notes_excerpt
  if (raw.hypothesis) out.hypothesis = raw.hypothesis
  if (raw.failure_reason) out.failure_reason = raw.failure_reason
  if (raw.ensemble_weights && Object.keys(raw.ensemble_weights).length > 0) {
    out.ensemble_weights = raw.ensemble_weights
  }
  if (raw.hardware) out.hardware = raw.hardware
  if (raw.commit_id) out.commit_id = raw.commit_id
  if (raw.synced_to_main) out.synced_to_main = true
  return out
}

function trimDetailsStrings(experiments: RsiExperiment[], maxLen: number): RsiExperiment[] {
  return experiments.map((exp) => ({
    ...exp,
    details: compactDetails({
      ...exp.details,
      description: truncateOptStr(exp.details.description, maxLen),
      notes_excerpt: truncateOptStr(exp.details.notes_excerpt, maxLen),
      hypothesis: truncateOptStr(exp.details.hypothesis, maxLen),
      failure_reason: truncateOptStr(exp.details.failure_reason, maxLen)
    })
  }))
}

function capDetailsWeightsAndTags(
  experiments: RsiExperiment[],
  detailMaxLen: number,
  maxWeights: number,
  maxTags: number,
  methodMaxLen: number
): RsiExperiment[] {
  return experiments.map((exp) => {
    const entries = Object.entries(exp.details.ensemble_weights || {}).sort(
      (a, b) => Math.abs(b[1]) - Math.abs(a[1])
    )
    const topWeights: Record<string, number> = {}
    for (const [k, v] of entries.slice(0, maxWeights)) {
      topWeights[k] = v
    }
    return {
      ...exp,
      method_summary: truncateStr(exp.method_summary, methodMaxLen),
      model_families: exp.model_families.slice(0, maxTags),
      optimization_tags: exp.optimization_tags.slice(0, maxTags),
      details: compactDetails({
        ...exp.details,
        description: truncateOptStr(exp.details.description, detailMaxLen),
        notes_excerpt: truncateOptStr(exp.details.notes_excerpt, detailMaxLen),
        hypothesis: truncateOptStr(exp.details.hypothesis, detailMaxLen),
        failure_reason: truncateOptStr(exp.details.failure_reason, detailMaxLen),
        ensemble_weights: topWeights
      })
    }
  })
}

function stripVerboseDetailsKeepZh(
  experiments: RsiExperiment[],
  aggressive: boolean
): RsiExperiment[] {
  return experiments.map((exp) => {
    const hasZhMethod = Boolean(exp.zh_summary?.method)
    const nextMethod = aggressive
      ? hasZhMethod
        ? null
        : truncateStr(exp.method_summary, 48)
      : truncateStr(exp.method_summary, 80)
    return {
      ...exp,
      method_summary: nextMethod,
      model_families: aggressive ? [] : exp.model_families.slice(0, 2),
      optimization_tags: aggressive ? [] : exp.optimization_tags.slice(0, 2),
      details: compactDetails({
        failure_reason: aggressive ? undefined : truncateOptStr(exp.details.failure_reason, 60),
        hardware: exp.details.hardware,
        commit_id: exp.details.commit_id,
        synced_to_main: exp.details.synced_to_main
      })
    }
  })
}

function shortenZhSummariesLastResort(
  snapshot: RsiBoardSnapshot,
  experiments: RsiExperiment[]
): { competitions: RsiCompetition[]; experiments: RsiExperiment[] } {
  const competitions = snapshot.competitions.map((comp) => {
    if (!comp.zh_summary) return comp
    const z = comp.zh_summary
    const nextZh: CompetitionZhSummary = {}
    const ov = truncateOptStr(z.overview, 120)
    const routes = Array.isArray(z.key_routes)
      ? z.key_routes
          .slice(0, 3)
          .map((r) => truncateOptStr(r, 48))
          .filter((r): r is string => Boolean(r))
      : []
    const nf = truncateOptStr(z.next_focus, 72)
    if (ov) nextZh.overview = ov
    if (routes.length > 0) nextZh.key_routes = routes
    if (nf) nextZh.next_focus = nf
    return { ...comp, zh_summary: Object.keys(nextZh).length > 0 ? nextZh : undefined }
  })

  const shortenedExps = experiments.map((exp) => {
    if (!exp.zh_summary) return exp
    const z = exp.zh_summary
    const nextZh: ExperimentZhSummary = {}
    const hl = truncateOptStr(z.headline, 48)
    const mt = truncateOptStr(z.method, 64)
    const tk = truncateOptStr(z.takeaway, 64)
    if (hl) nextZh.headline = hl
    if (mt) nextZh.method = mt
    if (tk) nextZh.takeaway = tk
    return { ...exp, zh_summary: Object.keys(nextZh).length > 0 ? nextZh : undefined }
  })

  return { competitions, experiments: shortenedExps }
}

function isPendingRow(exp: RsiExperiment): boolean {
  return exp.status.toLowerCase() === 'pending' || exp.sota_verdict === 'pending'
}

function sortTimestampDesc(a: RsiExperiment, b: RsiExperiment): number {
  const ta = a.timestamp ? Date.parse(a.timestamp) : NaN
  const tb = b.timestamp ? Date.parse(b.timestamp) : NaN
  const aValid = Number.isFinite(ta)
  const bValid = Number.isFinite(tb)
  if (aValid && bValid && ta !== tb) return tb - ta
  if (aValid && !bValid) return -1
  if (!aValid && bValid) return 1
  return 0
}

/**
 * Interleave non-priority experiments round-robin across competitions (newest first
 * per competition) so budget row-slicing preserves fresh rows for every competition.
 */
function orderNewestPerCompetition(rows: RsiExperiment[]): RsiExperiment[] {
  const buckets = new Map<string, RsiExperiment[]>()
  for (const exp of rows) {
    const list = buckets.get(exp.competition)
    if (list) list.push(exp)
    else buckets.set(exp.competition, [exp])
  }
  const queues = Array.from(buckets.values()).map((list) => [...list].sort(sortTimestampDesc))
  queues.sort((a, b) => sortTimestampDesc(a[0], b[0]))

  const interleaved: RsiExperiment[] = []
  let round = 0
  let added = true
  while (added) {
    added = false
    for (const q of queues) {
      if (round < q.length) {
        interleaved.push(q[round])
        added = true
      }
    }
    round += 1
  }
  return interleaved
}

/**
 * Progressively trims an RsiBoardSnapshot so its UTF-8 JSON representation stays
 * strictly under maxBytes (default 196 KiB < 200 KiB), preserving:
 * 1. live_docker_containers, competitions[].zh_summary, competitions[].account_bests,
 *    and experiments[].zh_summary intact first,
 * 2. trimming verbose English details / ensemble_weights / tags next,
 * 3. slicing experiments (preserving running/pending + newest per competition) only if still over,
 * 4. shortening zh_summary text only as absolute last resort.
 */
export function enforceSnapshotPayloadBudget(
  snapshot: RsiBoardSnapshot,
  maxBytes: number = MAX_SNAPSHOT_BYTES
): RsiBoardSnapshot {
  const totalCount = snapshot.experiments.length

  const finalize = (candidate: RsiBoardSnapshot, truncated: boolean): RsiBoardSnapshot => {
    const withPlaceholder: RsiBoardSnapshot = {
      ...candidate,
      budget: {
        bytes: 0,
        maxBytes,
        truncated,
        returnedCount: candidate.experiments.length,
        totalCount
      }
    }
    const bytes = measureSnapshotBytes(withPlaceholder)
    const out: RsiBoardSnapshot = {
      ...withPlaceholder,
      budget: {
        ...withPlaceholder.budget,
        bytes
      }
    }
    const finalBytes = measureSnapshotBytes(out)
    out.budget.bytes = finalBytes
    return out
  }

  let current = finalize(snapshot, false)
  if (current.budget.bytes <= maxBytes) {
    return current
  }

  // Step 1a: Trim verbose English details to 160 chars (zh_summary & liveDockerContainers intact)
  const step1aExps = trimDetailsStrings(snapshot.experiments, 160)
  current = finalize({ ...snapshot, experiments: step1aExps }, true)
  if (current.budget.bytes <= maxBytes) {
    return current
  }

  // Step 1b: Trim verbose English details to 60 chars, cap ensemble_weights (top 4) & tags (4)
  const step1bExps = capDetailsWeightsAndTags(step1aExps, 60, 4, 4, 140)
  current = finalize({ ...snapshot, experiments: step1bExps }, true)
  if (current.budget.bytes <= maxBytes) {
    return current
  }

  // Step 1c: Strip verbose English details (description/notes/hypothesis/weights) while keeping zh_summary intact
  const step1cExps = stripVerboseDetailsKeepZh(step1bExps, false)
  current = finalize({ ...snapshot, experiments: step1cExps }, true)
  if (current.budget.bytes <= maxBytes) {
    return current
  }

  // Step 1d: Aggressively strip all verbose English details & tags while keeping zh_summary & all rows intact
  const step1dExps = stripVerboseDetailsKeepZh(step1cExps, true)
  current = finalize({ ...snapshot, experiments: step1dExps }, true)
  if (current.budget.bytes <= maxBytes) {
    return current
  }

  // Step 2: Slice experiments preserving running/pending + newest rows per competition (zh_summary still intact)
  const orderWithPriority = (source: RsiExperiment[]) => {
    const priorityRows: RsiExperiment[] = []
    const otherRows: RsiExperiment[] = []
    for (const exp of source) {
      if (
        isPendingRow(exp) ||
        isLiveRunningExperiment(exp, snapshot.liveDockerContainers, snapshot.liveDockerAvailable)
      ) {
        priorityRows.push(exp)
      } else {
        otherRows.push(exp)
      }
    }
    priorityRows.sort(sortTimestampDesc)
    const orderedOthers = orderNewestPerCompetition(otherRows)
    return { priorityCount: priorityRows.length, ordered: [...priorityRows, ...orderedOthers] }
  }

  const pickSlice = (
    baseSnap: RsiBoardSnapshot,
    source: RsiExperiment[],
    count: number
  ): RsiBoardSnapshot => {
    const kept = source.slice(0, count)
    kept.sort(sortTimestampDesc)
    return finalize({ ...baseSnap, experiments: kept }, true)
  }

  const binarySearchSlice = (
    baseSnap: RsiBoardSnapshot,
    ordered: RsiExperiment[]
  ): RsiBoardSnapshot | null => {
    let lo = 0
    let hi = ordered.length
    let best: RsiBoardSnapshot | null = null
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2)
      const candidate = pickSlice(baseSnap, ordered, mid)
      if (candidate.budget.bytes <= maxBytes) {
        best = candidate
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    return best
  }

  const { priorityCount, ordered } = orderWithPriority(step1dExps)
  let best = binarySearchSlice(snapshot, ordered)

  // Step 3 (Absolute last resort): Shorten zh_summary text only if priority rows couldn't all fit
  if (!best || best.experiments.length < priorityCount) {
    const shortened = shortenZhSummariesLastResort(snapshot, ordered)
    const shortenedBase: RsiBoardSnapshot = {
      ...snapshot,
      competitions: shortened.competitions
    }
    const shortenedBest = binarySearchSlice(shortenedBase, shortened.experiments)
    if (
      shortenedBest &&
      (!best || shortenedBest.experiments.length > best.experiments.length)
    ) {
      best = shortenedBest
    }
  }

  return best ?? finalize({ ...snapshot, experiments: [] }, true)
}

export function createEmptySnapshot(
  settings: PluginSettings,
  health: RsiBoardSnapshot['health'],
  fetchedAt: string,
  connectedVia: string | null = null
): RsiBoardSnapshot {
  return enforceSnapshotPayloadBudget({
    ok: false,
    stale: false,
    schemaVersion: SUPPORTED_SCHEMA_VERSION,
    generatedAt: null,
    fetchedAt,
    connectedVia,
    apiUrl: settings.apiUrl,
    webUrl: settings.webUrl,
    ownOnly: settings.defaultOwnOnly,
    limit: settings.limit,
    refreshIntervalSec: settings.refreshIntervalSec,
    health,
    error: health.message,
    sources: {
      manifest_rows: 0,
      ledger_rows: 0,
      ledger_parse_warnings: 0,
      runs_scanned: 0,
      db_available: false
    },
    accounts: [],
    competitions: [],
    summary: {
      total: 0,
      submitted: 0,
      pending: 0,
      local_only: 0,
      beats_opensota: 0,
      pure_rsi_runs: 0,
      running_docker_count: 0,
      by_account: {},
      by_source: {}
    },
    liveDockerAvailable: false,
    runningDockerCount: 0,
    liveDockerContainers: [],
    experiments: [],
    budget: {
      bytes: 0,
      maxBytes: MAX_SNAPSHOT_BYTES,
      truncated: false,
      returnedCount: 0,
      totalCount: 0
    }
  })
}

export async function collectRsiSnapshot(
  settings: PluginSettings,
  runner: CommandExecFn = defaultExecRunner,
  nowMs: number = Date.now()
): Promise<RsiBoardSnapshot> {
  const fetchedAt = new Date(nowMs).toISOString()

  if (!isValidLoopbackHttpUrl(settings.apiUrl)) {
    return createEmptySnapshot(
      settings,
      {
        state: 'api_error',
        httpStatus: null,
        message: 'apiUrl 仅允许远端本机回环地址（http://127.0.0.1 / localhost / [::1]）'
      },
      fetchedAt
    )
  }

  const routes = parseSshRoutes(settings.sshHost)
  if (routes.length === 0) {
    return createEmptySnapshot(
      settings,
      {
        state: 'ssh_error',
        httpStatus: null,
        message: 'sshHost 配置为空或包含非法 SSH 主机别名'
      },
      fetchedAt
    )
  }

  const requestUrl = buildApiRequestUrl(settings.apiUrl, {
    ownOnly: settings.defaultOwnOnly,
    limit: settings.limit
  })
  const { httpReadTimeoutSec, sshProcessTimeoutMs } = resolveProbeTimeouts(settings.sshTimeoutSec)
  const script = buildRemotePythonProbeScript(requestUrl, httpReadTimeoutSec)
  const env = buildExecEnv()
  const sshErrors: string[] = []

  for (let routeIndex = 0; routeIndex < routes.length; routeIndex += 1) {
    const route = routes[routeIndex]
    let stdout = ''
    try {
      const args = buildSshArgs(route, settings.sshTimeoutSec, { routeIndex })
      const res = await runner('ssh', args, {
        timeout: sshProcessTimeoutMs,
        maxBuffer: DEFAULT_MAX_BUFFER,
        env,
        input: script
      })
      stdout = res.stdout.trim()
    } catch (err) {
      const msg = sanitizeErrorText(err instanceof Error ? err.message : String(err))
      sshErrors.push(`${route.display}: ${msg}`)
      continue
    }

    let envelope: {
      ok?: boolean
      status?: number
      kind?: string
      message?: string
      payload?: unknown
    }
    try {
      envelope = JSON.parse(stdout) as typeof envelope
    } catch {
      return createEmptySnapshot(
        settings,
        {
          state: 'api_error',
          httpStatus: null,
          message: `远端探针返回非 JSON 响应（via ${route.display}）`
        },
        fetchedAt,
        route.display
      )
    }

    if (!envelope.ok) {
      const httpStatus = typeof envelope.status === 'number' && envelope.status > 0 ? envelope.status : null
      const kind = envelope.kind === 'api_not_ready' ? 'api_not_ready' : 'api_error'
      const message = sanitizeErrorText(
        envelope.message ||
          (kind === 'api_not_ready'
            ? '/api/rsi-experiments 尚未上线'
            : '远端 /api/rsi-experiments 探针返回异常')
      )
      return createEmptySnapshot(
        settings,
        {
          state: kind,
          httpStatus,
          message
        },
        fetchedAt,
        route.display
      )
    }

    const normalized = normalizeRsiPayload(envelope.payload)
    if (!normalized.ok) {
      return createEmptySnapshot(
        settings,
        {
          state: 'api_error',
          httpStatus: typeof envelope.status === 'number' ? envelope.status : 200,
          message: sanitizeErrorText(normalized.message)
        },
        fetchedAt,
        route.display
      )
    }

    const rawSnapshot: RsiBoardSnapshot = {
      ok: true,
      stale: false,
      schemaVersion: normalized.schemaVersion,
      generatedAt: normalized.generatedAt,
      fetchedAt,
      connectedVia: route.display,
      apiUrl: settings.apiUrl,
      webUrl: settings.webUrl,
      ownOnly: settings.defaultOwnOnly,
      limit: settings.limit,
      refreshIntervalSec: settings.refreshIntervalSec,
      health: {
        state: 'ok',
        httpStatus: typeof envelope.status === 'number' ? envelope.status : 200,
        message: null
      },
      error: null,
      sources: normalized.sources,
      accounts: normalized.accounts,
      competitions: normalized.competitions,
      summary: normalized.summary,
      liveDockerAvailable: normalized.liveDockerAvailable,
      runningDockerCount: normalized.runningDockerCount,
      liveDockerContainers: normalized.liveDockerContainers,
      experiments: normalized.experiments,
      budget: {
        bytes: 0,
        maxBytes: MAX_SNAPSHOT_BYTES,
        truncated: false,
        returnedCount: normalized.experiments.length,
        totalCount: normalized.experiments.length
      }
    }

    return enforceSnapshotPayloadBudget(rawSnapshot, MAX_SNAPSHOT_BYTES)
  }

  return createEmptySnapshot(
    settings,
    {
      state: 'ssh_error',
      httpStatus: null,
      message: `所有 SSH 路由不可达：${sshErrors.join(' | ') || '连接失败'}`
    },
    fetchedAt
  )
}
