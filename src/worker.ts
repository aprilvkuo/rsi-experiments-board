import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import './protocol'
import {
  buildExecEnv,
  collectRsiSnapshot,
  defaultExecRunner,
  enforceSnapshotPayloadBudget,
  MAX_SNAPSHOT_BYTES,
  sanitizeLoopbackHttpUrl,
  SUPPORTED_SCHEMA_VERSION,
  type CommandExecFn
} from './probe'
import {
  buildStatusBarSummary,
  clampInteger,
  DEFAULT_UI_FILTERS,
  normalizeUiFilterState,
  truncateStatusBarTooltip
} from './scoring'
import type {
  PluginSettings,
  RsiBoardSnapshot,
  StatusBarMode,
  StatusBarSummary,
  UiFilterState
} from './types'

export const PANEL_ID = 'board'
export const STATUS_BAR_ITEM_ID = 'summary'
export const STATUS_BAR_ICON = 'lightbulb' as const
export const OPEN_COMMAND_ID = 'rsi-experiments-board.open'
export const REFRESH_COMMAND_ID = 'rsi-experiments-board.refresh'
export const DEFAULT_FILTER_CACHE_PATH = join(
  homedir(),
  '.cache',
  'orca-rsi-experiments-board',
  'ui-filters.json'
)
export const DEFAULT_SNAPSHOT_CACHE_PATH = join(
  homedir(),
  '.cache',
  'orca-rsi-experiments-board',
  'snapshot-v1.json'
)

const PLUGIN_KEY_CANDIDATES = ['aprilvkuo.rsi-experiments-board', 'local.rsi-experiments-board']
export const CACHE_TTL_MS = 5000
export const BOOT_DELAY_MS = 2200

export const DEFAULT_SETTINGS: PluginSettings = {
  sshHost: 'gpu3_ali,gpu3',
  apiUrl: 'http://127.0.0.1:8000/api/rsi-experiments',
  refreshIntervalSec: 90,
  defaultOwnOnly: true,
  webUrl: 'https://kaggle.egguo.com/',
  sshTimeoutSec: 12,
  limit: 150,
  statusBarMode: 'summary'
}

export interface WorkerDeps {
  runner?: CommandExecFn
  now?: () => number
  disableBackgroundPolling?: boolean
  filterCachePath?: string
  snapshotCachePath?: string
  bootDelayMs?: number
}

export function loadPersistedUiFilters(
  cachePath: string = DEFAULT_FILTER_CACHE_PATH
): UiFilterState {
  try {
    const raw = readFileSync(cachePath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    return normalizeUiFilterState(parsed)
  } catch {
    return { ...DEFAULT_UI_FILTERS }
  }
}

export function savePersistedUiFilters(
  filters: UiFilterState,
  cachePath: string = DEFAULT_FILTER_CACHE_PATH
): boolean {
  const normalized = normalizeUiFilterState(filters)
  const tmpPath = `${cachePath}.tmp.${process.pid}.${Date.now()}`
  try {
    mkdirSync(dirname(cachePath), { recursive: true })
    writeFileSync(tmpPath, JSON.stringify(normalized, null, 2), 'utf8')
    renameSync(tmpPath, cachePath)
    return true
  } catch {
    try {
      unlinkSync(tmpPath)
    } catch {
      // ignore cleanup failure
    }
    return false
  }
}

function isValidCachedSnapshot(raw: unknown): raw is RsiBoardSnapshot {
  if (!raw || typeof raw !== 'object') return false
  const candidate = raw as Partial<RsiBoardSnapshot>
  if (candidate.schemaVersion !== SUPPORTED_SCHEMA_VERSION) return false
  if (!Array.isArray(candidate.experiments) || !Array.isArray(candidate.competitions)) return false
  if (!candidate.summary || typeof candidate.summary !== 'object') return false
  if (!candidate.health || typeof candidate.health !== 'object') return false
  return true
}

export function loadPersistedSnapshot(
  cachePath: string = DEFAULT_SNAPSHOT_CACHE_PATH
): RsiBoardSnapshot | null {
  try {
    const raw = readFileSync(cachePath, 'utf8')
    if (!raw || Buffer.byteLength(raw, 'utf8') > 256 * 1024) return null
    const parsed: unknown = JSON.parse(raw)
    if (!isValidCachedSnapshot(parsed)) return null
    return toStrictJson(enforceSnapshotPayloadBudget(parsed))
  } catch {
    return null
  }
}

export function savePersistedSnapshot(
  snapshot: RsiBoardSnapshot,
  cachePath: string = DEFAULT_SNAPSHOT_CACHE_PATH
): boolean {
  if (!isValidCachedSnapshot(snapshot) || !snapshot.ok) return false
  const tmpPath = `${cachePath}.tmp.${process.pid}.${Date.now()}`
  try {
    const budgeted = toStrictJson(enforceSnapshotPayloadBudget(snapshot))
    const serialized = JSON.stringify(budgeted)
    if (Buffer.byteLength(serialized, 'utf8') > Math.max(MAX_SNAPSHOT_BYTES, 200 * 1024)) {
      return false
    }
    mkdirSync(dirname(cachePath), { recursive: true })
    writeFileSync(tmpPath, serialized, 'utf8')
    renameSync(tmpPath, cachePath)
    return true
  } catch {
    try {
      unlinkSync(tmpPath)
    } catch {
      // ignore cleanup failure
    }
    return false
  }
}

let activeCleanup: (() => void) | null = null

function parseStatusBarMode(raw: unknown): StatusBarMode {
  if (raw === 'summary' || raw === 'errors-only' || raw === 'off') return raw
  return DEFAULT_SETTINGS.statusBarMode
}

function sanitizeWebUrl(raw: unknown, fallback: string): string {
  if (typeof raw !== 'string') return fallback
  const trimmed = raw.trim()
  if (/^https?:\/\/[^\s<>"']+$/i.test(trimmed)) return trimmed
  return fallback
}

export async function readPluginSettings(orca: OrcaWorkerApi): Promise<PluginSettings> {
  try {
    const [
      sshHost,
      apiUrl,
      refreshIntervalSec,
      defaultOwnOnly,
      webUrl,
      sshTimeoutSec,
      limit,
      statusBarMode
    ] = await Promise.all([
      orca.settings.get('sshHost'),
      orca.settings.get('apiUrl'),
      orca.settings.get('refreshIntervalSec'),
      orca.settings.get('defaultOwnOnly'),
      orca.settings.get('webUrl'),
      orca.settings.get('sshTimeoutSec'),
      orca.settings.get('limit'),
      orca.settings.get('statusBarMode')
    ])

    return {
      sshHost:
        typeof sshHost === 'string' && sshHost.trim()
          ? sshHost.trim()
          : DEFAULT_SETTINGS.sshHost,
      apiUrl: sanitizeLoopbackHttpUrl(apiUrl, DEFAULT_SETTINGS.apiUrl),
      refreshIntervalSec: clampInteger(
        refreshIntervalSec,
        DEFAULT_SETTINGS.refreshIntervalSec,
        0,
        3600
      ),
      defaultOwnOnly:
        typeof defaultOwnOnly === 'boolean'
          ? defaultOwnOnly
          : DEFAULT_SETTINGS.defaultOwnOnly,
      webUrl: sanitizeWebUrl(webUrl, DEFAULT_SETTINGS.webUrl),
      sshTimeoutSec: clampInteger(sshTimeoutSec, DEFAULT_SETTINGS.sshTimeoutSec, 3, 60),
      limit: clampInteger(limit, DEFAULT_SETTINGS.limit, 20, 200),
      statusBarMode: parseStatusBarMode(statusBarMode)
    }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

async function resolveOrcaBinary(): Promise<string> {
  const candidates = [
    process.env.ORCA_CLI_COMMAND,
    '/Applications/Orca.app/Contents/Resources/bin/orca',
    '/opt/homebrew/bin/orca',
    '/usr/local/bin/orca'
  ].filter((c): c is string => Boolean(c && c.trim()))

  for (const bin of candidates) {
    try {
      await access(bin)
      return bin
    } catch {
      // try next candidate
    }
  }
  return 'orca'
}

function settingsKey(s: PluginSettings): string {
  return JSON.stringify([
    s.sshHost,
    s.apiUrl,
    s.refreshIntervalSec,
    s.defaultOwnOnly,
    s.webUrl,
    s.sshTimeoutSec,
    s.limit,
    s.statusBarMode
  ])
}

function toStrictJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function activateWithDeps(orca: OrcaWorkerApi, deps: WorkerDeps = {}): () => void {
  const runner = deps.runner ?? defaultExecRunner
  const now = deps.now ?? Date.now
  const filterCachePath = deps.filterCachePath ?? DEFAULT_FILTER_CACHE_PATH
  const snapshotCachePath = deps.snapshotCachePath ?? DEFAULT_SNAPSHOT_CACHE_PATH
  const bootDelayMs =
    typeof deps.bootDelayMs === 'number' && Number.isFinite(deps.bootDelayMs) && deps.bootDelayMs >= 0
      ? deps.bootDelayMs
      : BOOT_DELAY_MS

  const prewarmedSnapshot = loadPersistedSnapshot(snapshotCachePath)

  let disposed = false
  let lastSnapshot: RsiBoardSnapshot | null = prewarmedSnapshot
  let lastGoodSnapshot: RsiBoardSnapshot | null = prewarmedSnapshot?.ok ? prewarmedSnapshot : null
  let lastSettings: PluginSettings | null = null
  let activeFilters: UiFilterState = loadPersistedUiFilters(filterCachePath)
  let lastSettingsKey = ''
  let lastStatusBarSig = ''
  let lastFetchedMs = 0
  let inFlight: Promise<RsiBoardSnapshot> | null = null
  let pollTimer: ReturnType<typeof setInterval> | null = null
  let bootTimer: ReturnType<typeof setTimeout> | null = null
  let currentPollMs = 0

  const log = (msg: string) => {
    try {
      orca.log(`[rsi-experiments-board] ${msg}`)
    } catch {
      // ignore logging failures
    }
  }

  async function updateStatusBar(
    snapshot: RsiBoardSnapshot | null,
    settings: PluginSettings
  ): Promise<StatusBarSummary> {
    const rawSummary = buildStatusBarSummary(snapshot, settings.statusBarMode, activeFilters, now())
    const summary: StatusBarSummary = {
      ...rawSummary,
      tooltip: truncateStatusBarTooltip(rawSummary.tooltip)
    }
    if (disposed) return summary
    const sig = JSON.stringify(summary)
    if (sig === lastStatusBarSig) return summary

    try {
      if (typeof orca.host?.call === 'function') {
        await orca.host.call('statusBar.update', {
          id: STATUS_BAR_ITEM_ID,
          icon: STATUS_BAR_ICON,
          text: summary.text,
          tone: summary.tone,
          tooltip: summary.tooltip,
          visible: summary.visible
        })
      }
      lastStatusBarSig = sig
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log(`statusBar.update skipped: ${msg}`)
    }
    return summary
  }

  function broadcastSnapshot(snapshot: RsiBoardSnapshot): void {
    if (disposed) return
    try {
      orca.panels.post('rsi.updated', snapshot)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log(`panel broadcast skipped: ${msg}`)
    }
  }

  function startCollectRun(
    settings: PluginSettings,
    nextSettingsKey: string
  ): Promise<RsiBoardSnapshot> {
    let run!: Promise<RsiBoardSnapshot>
    run = (async () => {
      try {
        const fresh = await collectRsiSnapshot(settings, runner, now())
        let effective: RsiBoardSnapshot

        if (fresh.ok) {
          effective = toStrictJson(fresh)
          lastGoodSnapshot = effective
          savePersistedSnapshot(effective, snapshotCachePath)
        } else if (lastGoodSnapshot) {
          effective = toStrictJson(
            enforceSnapshotPayloadBudget({
              ...lastGoodSnapshot,
              ok: false,
              stale: true,
              fetchedAt: fresh.fetchedAt,
              refreshIntervalSec: settings.refreshIntervalSec,
              webUrl: settings.webUrl,
              error: fresh.error || fresh.health.message,
              health: {
                state: 'degraded',
                httpStatus: fresh.health.httpStatus,
                message: fresh.health.message
              }
            })
          )
        } else {
          effective = toStrictJson(fresh)
        }

        if (!disposed) {
          lastSnapshot = effective
          lastSettingsKey = nextSettingsKey
          lastFetchedMs = now()
          await updateStatusBar(effective, settings)
          broadcastSnapshot(effective)
        }
        return effective
      } finally {
        if (inFlight === run) {
          inFlight = null
        }
      }
    })()

    inFlight = run
    return run
  }

  async function collect(force = false): Promise<RsiBoardSnapshot> {
    const settings = await readPluginSettings(orca)
    lastSettings = settings
    const nextSettingsKey = settingsKey(settings)

    if (!force && lastSnapshot) {
      const isFresh =
        lastSettingsKey === nextSettingsKey && now() - lastFetchedMs < CACHE_TTL_MS
      if (!isFresh && !inFlight && !disposed) {
        void startCollectRun(settings, nextSettingsKey).catch((err) => {
          log(`background revalidate error: ${err instanceof Error ? err.message : String(err)}`)
        })
      }
      return lastSnapshot
    }

    if (inFlight && !force) {
      return inFlight
    }

    return startCollectRun(settings, nextSettingsKey)
  }

  function reschedulePolling(intervalSec: number): void {
    if (disposed || deps.disableBackgroundPolling) return
    if (intervalSec <= 0) {
      if (pollTimer) {
        clearInterval(pollTimer)
        pollTimer = null
      }
      currentPollMs = 0
      return
    }
    const nextMs = Math.max(15_000, Math.round(intervalSec * 1000))
    if (pollTimer && currentPollMs === nextMs) return
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    currentPollMs = nextMs
    pollTimer = setInterval(() => {
      if (disposed) return
      void collect(true).catch((err) => {
        log(`poll error: ${err instanceof Error ? err.message : String(err)}`)
      })
    }, nextMs)
    const timerObj = pollTimer as unknown as { unref?: () => void }
    if (typeof timerObj?.unref === 'function') {
      timerObj.unref()
    }
  }

  orca.panels.handle('rsi.snapshot', async (input) => {
    return collect(Boolean(input?.force))
  })

  orca.panels.handle('rsi.settings', async () => {
    const settings = await readPluginSettings(orca)
    lastSettings = settings
    return settings
  })

  orca.panels.handle('rsi.filters', async () => {
    return { ...activeFilters }
  })

  orca.panels.handle('rsi.setFilters', async (input) => {
    activeFilters = normalizeUiFilterState(input)
    savePersistedUiFilters(activeFilters, filterCachePath)
    const settings = lastSettings ?? (await readPluginSettings(orca))
    lastSettings = settings
    const statusBar = await updateStatusBar(lastSnapshot, settings)
    return {
      ok: true as const,
      filters: activeFilters,
      statusBar
    }
  })

  orca.commands.register(OPEN_COMMAND_ID, async () => {
    const orcaBin = await resolveOrcaBinary()
    const env = buildExecEnv()
    for (const pluginKey of PLUGIN_KEY_CANDIDATES) {
      try {
        const { stdout } = await runner(
          orcaBin,
          ['plugin', 'open', pluginKey, '--panel', PANEL_ID, '--json'],
          { timeout: 4000, maxBuffer: 1024 * 1024, env }
        )
        const parsed = JSON.parse(stdout || '{}') as { ok?: boolean }
        if (parsed.ok !== false) {
          void collect(false).catch(() => {})
          return 'Opened RSI Experiments Board panel.'
        }
      } catch {
        // try next key candidate
      }
    }
    return 'Open RSI Experiments Board from Orca right sidebar.'
  })

  orca.commands.register(REFRESH_COMMAND_ID, async () => {
    const snap = await collect(true)
    if (snap.ok) {
      const dockerPart =
        snap.runningDockerCount > 0 ? `${snap.runningDockerCount} running Docker, ` : ''
      return `Refreshed ${snap.summary.total} RSI experiments (${dockerPart}${snap.summary.beats_opensota} beat OpenSOTA) via ${snap.connectedVia || 'ssh'}.`
    }
    return `RSI refresh failed: ${snap.error || snap.health.message || 'unknown error'}`
  })

  const settingsSub = orca.settings.onDidChange(() => {
    if (disposed) return
    lastSettingsKey = ''
    lastSettings = null
    void readPluginSettings(orca)
      .then((s) => {
        lastSettings = s
        reschedulePolling(s.refreshIntervalSec)
        return collect(true)
      })
      .catch((err) => {
        log(`settings refresh error: ${err instanceof Error ? err.message : String(err)}`)
      })
  })

  if (!deps.disableBackgroundPolling) {
    if (prewarmedSnapshot) {
      void readPluginSettings(orca)
        .then((s) => {
          if (disposed) return
          lastSettings = s
          return updateStatusBar(prewarmedSnapshot, s)
        })
        .catch(() => {})
    }
    bootTimer = setTimeout(() => {
      if (disposed) return
      void readPluginSettings(orca)
        .then((s) => {
          reschedulePolling(s.refreshIntervalSec)
          return collect(true)
        })
        .catch((err) => {
          log(`initial poll error: ${err instanceof Error ? err.message : String(err)}`)
        })
    }, bootDelayMs)
    const timerObj = bootTimer as unknown as { unref?: () => void }
    if (typeof timerObj?.unref === 'function') {
      timerObj.unref()
    }
  }

  const cleanup = () => {
    disposed = true
    if (bootTimer) {
      clearTimeout(bootTimer)
      bootTimer = null
    }
    if (pollTimer) {
      clearInterval(pollTimer)
      pollTimer = null
    }
    const sub = settingsSub as unknown as (() => void) | { dispose?: () => void } | undefined
    if (typeof sub === 'function') {
      sub()
    } else if (sub && typeof sub.dispose === 'function') {
      sub.dispose()
    }
  }

  activeCleanup = cleanup
  return cleanup
}

export default function activate(orca: OrcaWorkerApi): void {
  activateWithDeps(orca)
}

export function deactivate(): void {
  if (activeCleanup) {
    activeCleanup()
    activeCleanup = null
  }
}
