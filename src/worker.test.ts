import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import {
  buildOversizedSyntheticSnapshot,
  SYNTHETIC_API_PAYLOAD,
  SYNTHETIC_LIVE_API_PAYLOAD,
  SYNTHETIC_V040_API_PAYLOAD,
  SYNTHETIC_ZH_API_PAYLOAD
} from './fixtures'
import {
  buildApiRequestUrl,
  buildRemotePythonProbeScript,
  buildSshArgs,
  collectRsiSnapshot,
  defaultExecRunner,
  enforceSnapshotPayloadBudget,
  FALLBACK_SSH_CONNECT_TIMEOUT_SEC,
  getSharedControlMasterDir,
  isValidLoopbackHttpUrl,
  isValidSshTarget,
  MAX_SNAPSHOT_BYTES,
  measureSnapshotBytes,
  MIN_HTTP_READ_TIMEOUT_SEC,
  MIN_SSH_PROCESS_TIMEOUT_SEC,
  normalizeRsiPayload,
  parseSshRoutes,
  PRIMARY_SSH_CONNECT_TIMEOUT_SEC,
  resolveProbeTimeouts,
  resolveRouteConnectTimeoutSec,
  sanitizeErrorText,
  sanitizeLoopbackHttpUrl,
  type CommandExecFn
} from './probe'
import {
  activateWithDeps,
  BOOT_DELAY_MS,
  CACHE_TTL_MS,
  DEFAULT_SETTINGS,
  loadPersistedSnapshot,
  loadPersistedUiFilters,
  REFRESH_COMMAND_ID,
  savePersistedSnapshot,
  savePersistedUiFilters,
  STATUS_BAR_ICON
} from './worker'

describe('SSH safety, loopback SSRF guard, proxy bypass, and payload budget', () => {
  test('parses SSH routes & jump hosts and rejects shell injection flags', () => {
    assert.equal(isValidSshTarget('gpu3_ali'), true)
    assert.equal(isValidSshTarget('user@10.0.0.1'), true)
    assert.equal(isValidSshTarget('-oProxyCommand=evil'), false)
    assert.equal(isValidSshTarget('gpu3; rm -rf /'), false)

    const routes = parseSshRoutes('gpu3_ali, gpu3 | bastion>worker@10.0.0.2, -bad, ;evil')
    assert.deepEqual(
      routes.map((r) => r.display),
      ['gpu3_ali', 'gpu3', 'bastion>worker@10.0.0.2']
    )

    const tempCmRoot = mkdtempSync(join(tmpdir(), 'rsi-ssh-cm-test-'))
    const customCmDir = join(tempCmRoot, 'cm-dir')
    try {
      const directArgs = buildSshArgs(routes[0], 12, { routeIndex: 0, controlDir: customCmDir })
      assert.ok(directArgs.includes('BatchMode=yes'))
      assert.ok(directArgs.includes(`ConnectTimeout=${PRIMARY_SSH_CONNECT_TIMEOUT_SEC}`))
      assert.ok(directArgs.includes('ControlMaster=auto'))
      assert.ok(directArgs.includes(`ControlPath=${customCmDir}/%C`))
      assert.ok(directArgs.includes('ControlPersist=300'))
      assert.ok(directArgs.includes('ServerAliveInterval=15'))
      assert.ok(directArgs.includes('ServerAliveCountMax=3'))
      assert.equal(directArgs[directArgs.length - 3], 'gpu3_ali')
      assert.equal(directArgs[directArgs.length - 2], 'python3')
      assert.equal(directArgs[directArgs.length - 1], '-')
      assert.equal(existsSync(customCmDir), true)
      assert.equal(statSync(customCmDir).mode & 0o777, 0o700)

      const fallbackArgs = buildSshArgs(routes[1], 12, { routeIndex: 1, controlDir: customCmDir })
      assert.ok(fallbackArgs.includes(`ConnectTimeout=${FALLBACK_SSH_CONNECT_TIMEOUT_SEC}`))
      assert.ok(fallbackArgs.includes('ControlMaster=auto'))
      assert.equal(resolveRouteConnectTimeoutSec(12, 0), 6)
      assert.equal(resolveRouteConnectTimeoutSec(12, 1), 4)
      assert.equal(resolveRouteConnectTimeoutSec(3, 0), 3)
      assert.equal(resolveRouteConnectTimeoutSec(3, 1), 3)

      const defaultCmDir = getSharedControlMasterDir()
      assert.match(defaultCmDir, /^\/tmp\/orca-ssh-cm-/)

      const timeouts = resolveProbeTimeouts(12)
      assert.equal(timeouts.httpReadTimeoutSec, MIN_HTTP_READ_TIMEOUT_SEC)
      assert.equal(timeouts.sshProcessTimeoutMs, MIN_SSH_PROCESS_TIMEOUT_SEC * 1000)

      const jumpArgs = buildSshArgs(routes[2], 12, { routeIndex: 2, controlDir: customCmDir })
      assert.ok(jumpArgs.includes('bastion'))
      assert.ok(jumpArgs.includes('worker@10.0.0.2'))
      assert.ok(jumpArgs.includes('ConnectTimeout=4'))
    } finally {
      rmSync(tempCmRoot, { recursive: true, force: true })
    }
  })

  test('enforces strict loopback-only HTTP URL guard and builds compact query params cleanly', () => {
    assert.equal(isValidLoopbackHttpUrl('http://127.0.0.1:8000/api/rsi-experiments'), true)
    assert.equal(isValidLoopbackHttpUrl('http://localhost:8000/api/rsi-experiments'), true)
    assert.equal(isValidLoopbackHttpUrl('http://[::1]:8000/api/rsi-experiments'), true)

    assert.equal(isValidLoopbackHttpUrl('https://127.0.0.1:8000/api/rsi-experiments'), false)
    assert.equal(isValidLoopbackHttpUrl('http://10.0.0.5:8000/api/rsi-experiments'), false)
    assert.equal(isValidLoopbackHttpUrl('http://evil.example.com/api/rsi-experiments'), false)
    assert.equal(isValidLoopbackHttpUrl('http://user:pass@127.0.0.1:8000/api'), false)
    assert.equal(isValidLoopbackHttpUrl('http://127.0.0.1:99999/api'), false)

    assert.equal(
      sanitizeLoopbackHttpUrl('https://evil.example.com', DEFAULT_SETTINGS.apiUrl),
      DEFAULT_SETTINGS.apiUrl
    )

    const built = buildApiRequestUrl(
      'http://127.0.0.1:8000/api/rsi-experiments?compact=false&limit=10',
      { ownOnly: true, limit: 150 }
    )
    const parsed = new URL(built)
    assert.equal(parsed.pathname, '/api/rsi-experiments')
    assert.equal(parsed.searchParams.get('compact'), 'true')
    assert.equal(parsed.searchParams.get('own_only'), 'true')
    assert.equal(parsed.searchParams.get('limit'), '150')
  })

  test('remote Python probe script strictly bypasses proxy env vars (ProxyHandler({})) on live localhost server', async () => {
    const scriptCheck = buildRemotePythonProbeScript(
      'http://127.0.0.1:8000/api/rsi-experiments?compact=true',
      8
    )
    assert.match(scriptCheck, /ProxyHandler\(\{\}\)/)
    assert.match(scriptCheck, /urllib\.request\.build_opener/)

    const server = createServer((req: IncomingMessage, res: ServerResponse) => {
      if (req.url?.startsWith('/api/rsi-experiments')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(SYNTHETIC_API_PAYLOAD))
        return
      }
      if (req.url?.startsWith('/api/not-ready')) {
        res.writeHead(401, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ detail: 'Unauthorized' }))
        return
      }
      res.writeHead(502, { 'Content-Type': 'text/plain' })
      res.end('Bad Gateway')
    })

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
    const addr = server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0

    try {
      const brokenProxyEnv = {
        ...process.env,
        http_proxy: 'http://127.0.0.1:1',
        https_proxy: 'http://127.0.0.1:1',
        HTTP_PROXY: 'http://127.0.0.1:1',
        ALL_PROXY: 'http://127.0.0.1:1'
      }

      // HTTP 200 succeeds despite broken proxy env vars
      const okScript = buildRemotePythonProbeScript(
        `http://127.0.0.1:${port}/api/rsi-experiments?compact=true&own_only=true&limit=150`,
        5
      )
      const okRes = await defaultExecRunner('python3', ['-'], {
        timeout: 8000,
        maxBuffer: 2 * 1024 * 1024,
        input: okScript,
        env: brokenProxyEnv
      })
      const okEnvelope = JSON.parse(okRes.stdout) as { ok: boolean; status: number; payload: { schema_version: number } }
      assert.equal(okEnvelope.ok, true)
      assert.equal(okEnvelope.status, 200)
      assert.equal(okEnvelope.payload.schema_version, 1)

      // HTTP 401 maps to api_not_ready
      const notReadyScript = buildRemotePythonProbeScript(
        `http://127.0.0.1:${port}/api/not-ready`,
        5
      )
      const nrRes = await defaultExecRunner('python3', ['-'], {
        timeout: 8000,
        maxBuffer: 2 * 1024 * 1024,
        input: notReadyScript,
        env: brokenProxyEnv
      })
      const nrEnvelope = JSON.parse(nrRes.stdout) as { ok: boolean; status: number; kind: string }
      assert.equal(nrEnvelope.ok, false)
      assert.equal(nrEnvelope.status, 401)
      assert.equal(nrEnvelope.kind, 'api_not_ready')

      // HTTP 502 maps to api_error
      const errScript = buildRemotePythonProbeScript(
        `http://127.0.0.1:${port}/api/broken`,
        5
      )
      const errRes = await defaultExecRunner('python3', ['-'], {
        timeout: 8000,
        maxBuffer: 2 * 1024 * 1024,
        input: errScript,
        env: brokenProxyEnv
      })
      const errEnvelope = JSON.parse(errRes.stdout) as { ok: boolean; status: number; kind: string }
      assert.equal(errEnvelope.ok, false)
      assert.equal(errEnvelope.status, 502)
      assert.equal(errEnvelope.kind, 'api_error')
    } finally {
      server.close()
    }
  })

  test('normalizes Schema v1 payload including dynamic synced_to_* and rejects unsupported schema_version', () => {
    const parsed = normalizeRsiPayload(SYNTHETIC_API_PAYLOAD)
    assert.equal(parsed.ok, true)
    if (parsed.ok) {
      assert.equal(parsed.experiments.length, 7)
      // Pre-Item-226 payload falls back cleanly with liveDockerAvailable=false
      assert.equal(parsed.liveDockerAvailable, false)
      assert.equal(parsed.runningDockerCount, 0)
      assert.deepEqual(parsed.liveDockerContainers, [])
      assert.equal(parsed.summary.running_docker_count, 0)
      assert.equal(parsed.competitions[0].running_docker_count, 0)
      // sub:9000103 has synced_to_alice: true -> normalized to synced_to_main: true without hardcoding account names
      const tabBeat = parsed.experiments.find((e) => e.id === 'sub:9000103')
      assert.equal(tabBeat?.details.synced_to_main, true)
    }

    // Item-226 payload with live Docker telemetry parses cleanly & deduplicates containers
    const livePayloadWithDup = {
      ...SYNTHETIC_LIVE_API_PAYLOAD,
      live_docker_containers: [
        ...SYNTHETIC_LIVE_API_PAYLOAD.live_docker_containers,
        SYNTHETIC_LIVE_API_PAYLOAD.live_docker_containers[0]
      ]
    }
    const parsedLive = normalizeRsiPayload(livePayloadWithDup)
    assert.equal(parsedLive.ok, true)
    if (parsedLive.ok) {
      assert.equal(parsedLive.liveDockerAvailable, true)
      assert.equal(parsedLive.runningDockerCount, 2)
      assert.equal(parsedLive.liveDockerContainers.length, 2)
      assert.equal(parsedLive.liveDockerContainers[0].container_name, 'rsi-spectral-gpu0')
      assert.equal(parsedLive.liveDockerContainers[0].gpu_slot, 'GPU 0')
      assert.equal(parsedLive.liveDockerContainers[0].current_round, 3)
      assert.equal(parsedLive.competitions[0].running_docker_count, 1)
      assert.deepEqual(parsedLive.competitions[0].running_docker_names, ['rsi-spectral-gpu0'])
    }

    // When summary.running_docker_count is omitted but live_docker_containers is present, derive length
    const arrayOnlyPayload = {
      ...SYNTHETIC_LIVE_API_PAYLOAD,
      summary: { ...SYNTHETIC_API_PAYLOAD.summary }
    }
    const parsedArrayOnly = normalizeRsiPayload(arrayOnlyPayload)
    assert.equal(parsedArrayOnly.ok, true)
    if (parsedArrayOnly.ok) {
      assert.equal(parsedArrayOnly.liveDockerAvailable, true)
      assert.equal(parsedArrayOnly.runningDockerCount, 2)
    }

    // Null account falls back to unknown/本地 and details.notes falls back into notes_excerpt
    const nullAcctPayload = {
      ...SYNTHETIC_API_PAYLOAD,
      experiments: [
        {
          ...SYNTHETIC_API_PAYLOAD.experiments[6],
          id: 'run:null-acct-notes',
          account: null,
          account_role: null,
          account_label: null,
          details: {
            ...SYNTHETIC_API_PAYLOAD.experiments[6].details,
            notes_excerpt: null,
            notes: 'Synthetic fallback note text'
          }
        }
      ]
    }
    const parsedNull = normalizeRsiPayload(nullAcctPayload)
    assert.equal(parsedNull.ok, true)
    if (parsedNull.ok) {
      assert.equal(parsedNull.experiments[0].account, null)
      assert.equal(parsedNull.experiments[0].account_role, 'unknown')
      assert.equal(parsedNull.experiments[0].account_label, '本地')
      assert.equal(parsedNull.experiments[0].details.notes_excerpt, 'Synthetic fallback note text')
    }

    // Item-229 payload with zh_summary and account_bests parses cleanly and falls back for missing account_bests
    const parsedZh = normalizeRsiPayload(SYNTHETIC_ZH_API_PAYLOAD)
    assert.equal(parsedZh.ok, true)
    if (parsedZh.ok) {
      const spectralComp = parsedZh.competitions.find((c) => c.slug === 'demo-spectral-2026')
      const tabComp = parsedZh.competitions.find((c) => c.slug === 'demo-tabular-2026')
      assert.ok(spectralComp?.zh_summary?.overview?.includes('OpenSOTA'))
      assert.equal(spectralComp?.zh_summary?.key_routes?.length, 3)
      assert.ok(spectralComp?.zh_summary?.next_focus)
      assert.equal(spectralComp?.account_bests?.length, 3)
      // demo-tabular-2026 omitted account_bests in API -> computed dynamically with minimize direction
      assert.ok(tabComp?.account_bests && tabComp.account_bests.length >= 2)
      const tabBob = tabComp?.account_bests?.find((a) => a.account === 'bob-test')
      assert.equal(tabBob?.best_public_score, 0.138)
      const exp0 = parsedZh.experiments.find((e) => e.id === 'sub:9000101')
      assert.ok(exp0?.zh_summary?.headline?.includes('12 模型融合'))
      assert.ok(exp0?.zh_summary?.takeaway?.includes('0.542'))
      // Experiments without zh_summary omit it cleanly (no null bloat)
      const expNoZh = parsedZh.experiments.find((e) => e.id === 'sub:9000102')
      assert.equal(expNoZh?.zh_summary, undefined)
    }

    const bad = normalizeRsiPayload({ schema_version: 2, experiments: [] })
    assert.equal(bad.ok, false)

    assert.equal(
      sanitizeErrorText('Bearer secret-token-123 cookie=abc123'),
      '[redacted] [redacted]'
    )
  })

  test('enforces <200 KiB payload budget progressively while preserving zh_summary, account_bests, live_docker_containers, pending & newest rows', () => {
    const huge = buildOversizedSyntheticSnapshot(160, { withLiveDocker: true, withZhSummary: true })
    const rawBytes = measureSnapshotBytes(huge)
    assert.ok(rawBytes > 250 * 1024, `Expected oversized fixture > 250 KiB, got ${rawBytes}`)

    const trimmed = enforceSnapshotPayloadBudget(huge, MAX_SNAPSHOT_BYTES)
    const finalBytes = measureSnapshotBytes(trimmed)
    assert.ok(finalBytes <= MAX_SNAPSHOT_BYTES, `Expected <= ${MAX_SNAPSHOT_BYTES}, got ${finalBytes}`)
    assert.ok(finalBytes < 200 * 1024, `Expected strictly < 200 KiB, got ${finalBytes}`)
    assert.equal(trimmed.budget.truncated, true)
    assert.equal(trimmed.budget.bytes, finalBytes)
    assert.equal(trimmed.budget.totalCount, 160)
    assert.equal(trimmed.budget.returnedCount, trimmed.experiments.length)

    // live_docker_containers, competition zh_summary, account_bests, and experiment zh_summary stay intact!
    assert.equal(trimmed.liveDockerAvailable, true)
    assert.equal(trimmed.runningDockerCount, 2)
    assert.equal(trimmed.liveDockerContainers.length, 2)
    assert.equal(trimmed.liveDockerContainers[0].container_name, 'rsi-spectral-gpu0')
    assert.equal(trimmed.liveDockerContainers[1].container_name, 'rsi-tabular-gpu1')
    assert.ok(trimmed.competitions[0].zh_summary?.overview?.includes('OpenSOTA'))
    assert.equal(trimmed.competitions[0].account_bests?.length, 3)
    assert.ok(trimmed.experiments[0].zh_summary?.headline?.startsWith('中文实验标题'))
    // Verbose English details were stripped/trimmed before touching zh_summary
    assert.ok((trimmed.experiments[0].details.description?.length ?? 0) <= 160)

    // All pending rows must survive trimming
    const pendingIds = trimmed.experiments.filter((e) => e.status === 'pending').map((e) => e.id)
    assert.equal(pendingIds.length, 2)
    assert.ok(pendingIds.includes('sub:pending-158'))
    assert.ok(pendingIds.includes('sub:pending-159'))
  })

  test('collectRsiSnapshot handles SSH fallback, HTTP 401/404 api_not_ready, and 502 api_error', async () => {
    const calls: string[][] = []
    const fallbackRunner: CommandExecFn = async (_file, args) => {
      calls.push(args)
      if (args.includes('gpu3_ali')) {
        throw new Error('ssh: connect to host gpu3_ali port 22: Operation timed out')
      }
      return {
        stdout: JSON.stringify({ ok: true, status: 200, payload: SYNTHETIC_API_PAYLOAD }),
        stderr: ''
      }
    }

    const snap = await collectRsiSnapshot(DEFAULT_SETTINGS, fallbackRunner, Date.parse('2026-12-09T12:00:05Z'))
    assert.equal(snap.ok, true)
    assert.equal(snap.connectedVia, 'gpu3')
    assert.equal(calls.length, 2)
    assert.ok(snap.budget.bytes < 200 * 1024)

    const notReadyRunner: CommandExecFn = async () => ({
      stdout: JSON.stringify({
        ok: false,
        status: 404,
        kind: 'api_not_ready',
        message: 'HTTP 404: endpoint not deployed'
      }),
      stderr: ''
    })
    const nrSnap = await collectRsiSnapshot(DEFAULT_SETTINGS, notReadyRunner)
    assert.equal(nrSnap.ok, false)
    assert.equal(nrSnap.health.state, 'api_not_ready')
    assert.equal(nrSnap.health.httpStatus, 404)

    const errRunner: CommandExecFn = async () => ({
      stdout: JSON.stringify({
        ok: false,
        status: 502,
        kind: 'api_error',
        message: 'HTTP 502: Bad Gateway'
      }),
      stderr: ''
    })
    const errSnap = await collectRsiSnapshot(DEFAULT_SETTINGS, errRunner)
    assert.equal(errSnap.ok, false)
    assert.equal(errSnap.health.state, 'api_error')
    assert.equal(errSnap.health.httpStatus, 502)
  })
})

describe('Worker lifecycle, RPC roundtrips, SWR fallback & filter persistence', () => {
  test('serves rsi.snapshot, rsi.settings, rsi.setFilters, updates status bar, and falls back to lastGoodSnapshot on failure', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'rsi-worker-test-'))
    const filterCachePath = join(tempDir, 'ui-filters.json')
    const snapshotCachePath = join(tempDir, 'snapshot-v1.json')
    let shouldFail = false
    let clock = Date.parse('2026-12-09T12:00:00Z')

    const host = mockHost({
      settings: {
        sshHost: 'demo-host',
        apiUrl: 'http://127.0.0.1:8000/api/rsi-experiments',
        refreshIntervalSec: 90,
        defaultOwnOnly: true,
        webUrl: 'https://kaggle.egguo.com/',
        sshTimeoutSec: 10,
        limit: 150,
        statusBarMode: 'summary'
      },
      results: {
        'statusBar.update': { ok: true }
      }
    })

    const fakeRunner: CommandExecFn = async () => {
      if (shouldFail) {
        throw new Error('ssh: connection reset by peer')
      }
      return {
        stdout: JSON.stringify({ ok: true, status: 200, payload: SYNTHETIC_API_PAYLOAD }),
        stderr: ''
      }
    }

    const cleanupRef: { fn: (() => void) | null } = { fn: null }
    try {
      const worker = await mountWorker(
        {
          default: (orca) => {
            cleanupRef.fn = activateWithDeps(orca, {
              runner: fakeRunner,
              now: () => clock,
              disableBackgroundPolling: true,
              filterCachePath,
              snapshotCachePath
            })
          },
          deactivate: () => {
            cleanupRef.fn?.()
            cleanupRef.fn = null
          }
        },
        { host }
      )

      // 1. rsi.settings & rsi.filters RPC
      const settings = await worker.request('rsi.settings')
      assert.equal(settings.sshHost, 'demo-host')
      assert.equal(settings.limit, 150)
      const initialFilters = await worker.request('rsi.filters')
      assert.equal(initialFilters.viewMode, 'grouped')
      assert.equal(initialFilters.status, 'all')

      // 2. rsi.snapshot RPC (healthy)
      const snap1 = await worker.request('rsi.snapshot', { force: true })
      assert.equal(snap1.ok, true)
      assert.equal(snap1.stale, false)
      assert.equal(snap1.experiments.length, 7)
      assert.ok(worker.posts.some((p) => p.event === 'rsi.updated'))
      const sbCalls1 = host.callsOf('statusBar.update') as Array<Record<string, unknown>>
      assert.ok(sbCalls1.length >= 1)
      assert.equal(sbCalls1[sbCalls1.length - 1].text, 'RSI 7 · 5提 · 2超SOTA · 1计分')
      assert.equal(sbCalls1[sbCalls1.length - 1].icon, STATUS_BAR_ICON)

      // 3. rsi.setFilters RPC persists atomically and updates status bar immediately
      const filterRes = await worker.request('rsi.setFilters', {
        competition: 'demo-tabular-2026',
        account: 'bob-test',
        status: 'beat_sota',
        search: 'gbdt'
      })
      assert.equal(filterRes.ok, true)
      assert.equal(filterRes.filters.competition, 'demo-tabular-2026')
      assert.match(filterRes.statusBar.text, /RSI 1 · 1提 · 1超SOTA \(筛\)/)
      assert.deepEqual(loadPersistedUiFilters(filterCachePath), filterRes.filters)

      // 4. SWR fallback when a subsequent force refresh fails
      shouldFail = true
      clock += 60_000
      const snap2 = await worker.request('rsi.snapshot', { force: true })
      assert.equal(snap2.ok, false)
      assert.equal(snap2.stale, true)
      assert.equal(snap2.health.state, 'degraded')
      assert.equal(snap2.experiments.length, 7)
      const sbCalls2 = host.callsOf('statusBar.update') as Array<Record<string, unknown>>
      assert.equal(sbCalls2[sbCalls2.length - 1].tone, 'warning')
      assert.equal(sbCalls2[sbCalls2.length - 1].icon, 'lightbulb')

      // 5. Refresh command returns concise error message when degraded
      const cmdRes = await worker.command(REFRESH_COMMAND_ID)
      assert.match(String(cmdRes), /RSI refresh failed/)

      // Verify direct save/load atomic persistence helper including status='running' and viewMode='timeline'
      assert.equal(
        savePersistedUiFilters(
          {
            competition: 'all',
            account: 'alice-main',
            status: 'running',
            source: 'pure_rsi_container',
            lifecycle: 'active',
            search: '',
            viewMode: 'timeline'
          },
          filterCachePath
        ),
        true
      )
      const reloaded = loadPersistedUiFilters(filterCachePath)
      assert.equal(reloaded.account, 'alice-main')
      assert.equal(reloaded.status, 'running')
      assert.equal(reloaded.viewMode, 'timeline')
      await worker.deactivate()
    } finally {
      cleanupRef.fn?.()
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('passes primary/fallback ConnectTimeout and relaxed background read timeout in collectRsiSnapshot', async () => {
    const recorded: Array<{ args: string[]; timeout: number; input: string }> = []
    const runner: CommandExecFn = async (_file, args, options) => {
      recorded.push({ args, timeout: options.timeout, input: options.input || '' })
      if (recorded.length === 1) {
        throw new Error('primary timeout')
      }
      return {
        stdout: JSON.stringify({ ok: true, status: 200, payload: SYNTHETIC_API_PAYLOAD }),
        stderr: ''
      }
    }

    const snap = await collectRsiSnapshot(
      { ...DEFAULT_SETTINGS, sshHost: 'gpu3_ali,gpu3', sshTimeoutSec: 12 },
      runner
    )
    assert.equal(snap.ok, true)
    assert.equal(snap.connectedVia, 'gpu3')
    assert.equal(recorded.length, 2)
    assert.ok(recorded[0].args.includes('ConnectTimeout=6'))
    assert.ok(recorded[1].args.includes('ConnectTimeout=4'))
    assert.ok(recorded[0].args.includes('ControlMaster=auto'))
    assert.ok(recorded[0].args.includes('ControlPersist=300'))
    assert.ok(recorded[0].args.includes('ServerAliveInterval=15'))
    assert.ok(recorded[0].args.includes('ServerAliveCountMax=3'))
    assert.equal(recorded[0].timeout, 42_000)
    assert.equal(recorded[1].timeout, 42_000)
    assert.equal(recorded[0].input.includes('\\"timeout\\":35'), true)
  })

  test('persists disk snapshot atomically (<200 KiB) and serves L1/L2 SWR in 0ms with async background revalidation', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'rsi-swr-test-'))
    const filterCachePath = join(tempDir, 'ui-filters.json')
    const snapshotCachePath = join(tempDir, 'snapshot-v1.json')
    let clock = Date.parse('2026-12-10T04:00:00Z')
    let callCount = 0
    let shouldFail = false
    const deferred: { resolve: (() => void) | null } = { resolve: null }

    const host = mockHost({
      settings: {
        sshHost: 'gpu3_ali,gpu3',
        apiUrl: 'http://127.0.0.1:8000/api/rsi-experiments',
        refreshIntervalSec: 90,
        defaultOwnOnly: true,
        webUrl: 'https://kaggle.egguo.com/',
        sshTimeoutSec: 12,
        limit: 150,
        statusBarMode: 'summary'
      },
      results: {
        'statusBar.update': { ok: true }
      }
    })

    // Seed disk cache first via savePersistedSnapshot
    const seededSnap = await collectRsiSnapshot(
      DEFAULT_SETTINGS,
      async () => ({
        stdout: JSON.stringify({ ok: true, status: 200, payload: SYNTHETIC_API_PAYLOAD }),
        stderr: ''
      }),
      clock - 120_000
    )
    assert.equal(savePersistedSnapshot(seededSnap, snapshotCachePath), true)
    const loadedDisk = loadPersistedSnapshot(snapshotCachePath)
    assert.ok(loadedDisk)
    assert.equal(loadedDisk?.experiments.length, 7)
    assert.ok(measureSnapshotBytes(loadedDisk!) < 200 * 1024)

    // Non-ok snapshot is ignored by savePersistedSnapshot; corrupt file loads as null
    assert.equal(savePersistedSnapshot({ ...seededSnap, ok: false }, snapshotCachePath), false)
    const corruptPath = join(tempDir, 'corrupt.json')
    writeFileSync(corruptPath, '{not valid json', 'utf8')
    assert.equal(loadPersistedSnapshot(corruptPath), null)

    const slowRunner: CommandExecFn = async () => {
      callCount += 1
      if (shouldFail) {
        throw new Error('simulated transient ssh error')
      }
      await new Promise<void>((resolve) => {
        deferred.resolve = resolve
      })
      return {
        stdout: JSON.stringify({ ok: true, status: 200, payload: SYNTHETIC_LIVE_API_PAYLOAD }),
        stderr: ''
      }
    }

    const cleanupRef: { fn: (() => void) | null } = { fn: null }
    try {
      const worker = await mountWorker(
        {
          default: (orca) => {
            cleanupRef.fn = activateWithDeps(orca, {
              runner: slowRunner,
              now: () => clock,
              disableBackgroundPolling: true,
              filterCachePath,
              snapshotCachePath
            })
          },
          deactivate: () => {
            cleanupRef.fn?.()
            cleanupRef.fn = null
          }
        },
        { host }
      )

      // 1. Prewarmed disk cache returns immediately (0ms) while background refresh is still pending
      const prewarmRes = await worker.request('rsi.snapshot', { force: false })
      assert.equal(prewarmRes.ok, true)
      assert.equal(prewarmRes.runningDockerCount, 0)
      assert.equal(callCount, 1)

      // 2. Concurrent non-forced request while background refresh is in flight also returns immediately without spawning a 2nd probe
      const secondRes = await worker.request('rsi.snapshot', { force: false })
      assert.equal(secondRes.runningDockerCount, 0)
      assert.equal(callCount, 1)

      // 3. Complete background refresh -> pushes rsi.updated and updates disk cache
      deferred.resolve?.()
      await new Promise((r) => setTimeout(r, 25))
      assert.ok(worker.posts.some((p) => p.event === 'rsi.updated'))
      const latestPost = worker.posts[worker.posts.length - 1]?.payload as { runningDockerCount?: number }
      assert.equal(latestPost?.runningDockerCount, 2)
      const persistedAfter = loadPersistedSnapshot(snapshotCachePath)
      assert.equal(persistedAfter?.runningDockerCount, 2)

      // 4. Within TTL -> returns immediately WITHOUT starting background refresh
      clock += CACHE_TTL_MS - 1000
      const withinTtl = await worker.request('rsi.snapshot', { force: false })
      assert.equal(withinTtl.runningDockerCount, 2)
      assert.equal(callCount, 1)

      // 5. Past TTL -> returns cached snapshot immediately (0ms) AND triggers background revalidation
      clock += 2000
      const expiredRes = await worker.request('rsi.snapshot', { force: false })
      assert.equal(expiredRes.runningDockerCount, 2)
      assert.equal(callCount, 2)
      deferred.resolve?.()
      await new Promise((r) => setTimeout(r, 25))

      // 6. Degraded lastSnapshot past TTL also returns immediately (0ms) and recovers in background
      shouldFail = true
      clock += CACHE_TTL_MS + 1000
      const degradedSnap = await worker.request('rsi.snapshot', { force: true })
      assert.equal(degradedSnap.ok, false)
      assert.equal(degradedSnap.stale, true)
      shouldFail = false
      clock += CACHE_TTL_MS + 1000
      const degradedImmediate = await worker.request('rsi.snapshot', { force: false })
      assert.equal(degradedImmediate.ok, false)
      assert.equal(degradedImmediate.stale, true)
      assert.equal(callCount, 5)
      deferred.resolve?.()
      await new Promise((r) => setTimeout(r, 25))
      const recoveredPost = worker.posts[worker.posts.length - 1]?.payload as { ok?: boolean }
      assert.equal(recoveredPost?.ok, true)

      await worker.deactivate()
    } finally {
      cleanupRef.fn?.()
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('clamps statusBar tooltip to <=256 chars and only advances lastStatusBarSig after update succeeds', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'rsi-sb-test-'))
    const filterCachePath = join(tempDir, 'ui-filters.json')
    const snapshotCachePath = join(tempDir, 'snapshot-v1.json')
    let failFirstStatusBar = true
    const sbPayloads: Array<Record<string, unknown>> = []

    const host = mockHost({
      settings: {
        sshHost: 'gpu3_ali',
        apiUrl: 'http://127.0.0.1:8000/api/rsi-experiments',
        refreshIntervalSec: 90,
        defaultOwnOnly: true,
        webUrl: 'https://kaggle.egguo.com/',
        sshTimeoutSec: 12,
        limit: 150,
        statusBarMode: 'summary'
      }
    })

    const longDockerPayload = {
      ...SYNTHETIC_LIVE_API_PAYLOAD,
      live_docker_containers: [
        {
          ...SYNTHETIC_LIVE_API_PAYLOAD.live_docker_containers[0],
          container_name: 'rsi-very-long-container-name-one-0123456789-abcdefghij-001'
        },
        {
          ...SYNTHETIC_LIVE_API_PAYLOAD.live_docker_containers[0],
          container_name: 'rsi-very-long-container-name-two-0123456789-abcdefghij-002'
        },
        {
          ...SYNTHETIC_LIVE_API_PAYLOAD.live_docker_containers[0],
          container_name: 'rsi-very-long-container-name-three-0123456789-abcdefghij-003'
        },
        {
          ...SYNTHETIC_LIVE_API_PAYLOAD.live_docker_containers[0],
          container_name: 'rsi-very-long-container-name-four-0123456789-abcdefghij-004'
        }
      ]
    }

    const fakeRunner: CommandExecFn = async () => ({
      stdout: JSON.stringify({ ok: true, status: 200, payload: longDockerPayload }),
      stderr: ''
    })

    const cleanupRef: { fn: (() => void) | null } = { fn: null }
    try {
      const worker = await mountWorker(
        {
          default: (orca) => {
            const wrappedOrca = {
              ...orca,
              host: {
                ...orca.host,
                call: async (method: string, params?: unknown) => {
                  if (method === 'statusBar.update') {
                    sbPayloads.push(params as Record<string, unknown>)
                    if (failFirstStatusBar) {
                      failFirstStatusBar = false
                      throw new Error('simulated statusBar.update rejection')
                    }
                    return { ok: true }
                  }
                  return (orca.host.call as (m: string, p?: unknown) => Promise<unknown>)(method, params)
                }
              }
            } as Parameters<typeof activateWithDeps>[0]

            cleanupRef.fn = activateWithDeps(wrappedOrca, {
              runner: fakeRunner,
              disableBackgroundPolling: true,
              filterCachePath,
              snapshotCachePath
            })
          },
          deactivate: () => {
            cleanupRef.fn?.()
            cleanupRef.fn = null
          }
        },
        { host }
      )

      // First update fails -> lastStatusBarSig must NOT be locked
      await worker.request('rsi.snapshot', { force: true })
      assert.equal(sbPayloads.length, 1)
      const firstTooltip = String(sbPayloads[0].tooltip || '')
      assert.ok(firstTooltip.length <= 256)
      assert.ok(firstTooltip.endsWith('…'))

      // Second identical snapshot MUST retry statusBar.update because first attempt failed
      await worker.request('rsi.snapshot', { force: true })
      assert.equal(sbPayloads.length, 2)

      // Third identical snapshot IS deduplicated because second attempt succeeded
      await worker.request('rsi.snapshot', { force: true })
      assert.equal(sbPayloads.length, 2)

      await worker.deactivate()
    } finally {
      cleanupRef.fn?.()
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('staggers initial bootTimer to 2200ms by default', async () => {
    assert.equal(BOOT_DELAY_MS, 2200)
    const tempDir = mkdtempSync(join(tmpdir(), 'rsi-boot-test-'))
    const filterCachePath = join(tempDir, 'ui-filters.json')
    const snapshotCachePath = join(tempDir, 'snapshot-v1.json')
    const scheduledDelays: number[] = []
    const origSetTimeout = globalThis.setTimeout

    const host = mockHost({
      settings: {
        sshHost: 'gpu3_ali',
        apiUrl: 'http://127.0.0.1:8000/api/rsi-experiments',
        refreshIntervalSec: 90,
        defaultOwnOnly: true,
        webUrl: 'https://kaggle.egguo.com/',
        sshTimeoutSec: 12,
        limit: 150,
        statusBarMode: 'summary'
      },
      results: {
        'statusBar.update': { ok: true }
      }
    })

    const cleanupRef: { fn: (() => void) | null } = { fn: null }
    try {
      const worker = await mountWorker(
        {
          default: (orca) => {
            ;(globalThis as unknown as { setTimeout: typeof setTimeout }).setTimeout = ((
              fn: (...args: unknown[]) => void,
              delay?: number,
              ...args: unknown[]
            ) => {
              scheduledDelays.push(Number(delay ?? 0))
              return origSetTimeout(fn, delay, ...args)
            }) as typeof setTimeout
            try {
              cleanupRef.fn = activateWithDeps(orca, {
                runner: async () => ({
                  stdout: JSON.stringify({ ok: true, status: 200, payload: SYNTHETIC_API_PAYLOAD }),
                  stderr: ''
                }),
                disableBackgroundPolling: false,
                filterCachePath,
                snapshotCachePath
              })
            } finally {
              ;(globalThis as unknown as { setTimeout: typeof setTimeout }).setTimeout = origSetTimeout
            }
          },
          deactivate: () => {
            cleanupRef.fn?.()
            cleanupRef.fn = null
          }
        },
        { host }
      )

      assert.ok(scheduledDelays.includes(2200))
      await worker.deactivate()
    } finally {
      ;(globalThis as unknown as { setTimeout: typeof setTimeout }).setTimeout = origSetTimeout
      cleanupRef.fn?.()
      rmSync(tempDir, { recursive: true, force: true })
    }
  })

  test('declares v0.3.2 manifest with custom conical flask SVG panel icon, lightbulb status bar icon, and engines.orca >= 1.4.274', () => {
    const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
    const manifest = JSON.parse(readFileSync(join(rootDir, 'orca-plugin.json'), 'utf8')) as {
      manifestVersion: number
      version: string
      engines: { orca: string }
      capabilities: Array<{ kind: string }>
      contributes: {
        panels: Array<{ id: string; icon: unknown }>
        statusBarItems: Array<{ id: string; icon: unknown }>
      }
    }

    assert.equal(manifest.manifestVersion, 2)
    assert.equal(manifest.version, '0.3.2')
    assert.deepEqual(manifest.capabilities, [{ kind: 'settings:own' }])

    const engineMatch = /^>=(\d+)\.(\d+)\.(\d+)$/.exec(manifest.engines.orca)
    assert.ok(engineMatch, `Unexpected engines.orca: ${manifest.engines.orca}`)
    const [major, minor, patch] = engineMatch.slice(1).map(Number)
    assert.ok(
      major > 1 || (major === 1 && (minor > 4 || (minor === 4 && patch >= 274))),
      `Expected engines.orca >= 1.4.274, got ${manifest.engines.orca}`
    )

    assert.deepEqual(manifest.contributes.panels[0].icon, {
      path: 'M 14 2 V 8 A 2 2 0 0 0 14.245 8.96 L 19.755 19.04 A 2 2 0 0 1 18 22 H 6 A 2 2 0 0 1 4.245 19.04 L 9.755 8.96 A 2 2 0 0 0 10 8 V 2 M 6.45 15 H 17.55 M 8.5 2 H 15.5',
      viewBox: '0 0 24 24',
      mode: 'stroke'
    })
    assert.equal(manifest.contributes.statusBarItems[0].icon, 'lightbulb')
    assert.equal(STATUS_BAR_ICON, 'lightbulb')
  })

  test('normalizes v0.4.0 incremental expiry & Public/Private LB fields, stays backward-compatible with old API, and keeps payload < 200 KiB', () => {
    const v040 = normalizeRsiPayload(SYNTHETIC_V040_API_PAYLOAD)
    assert.equal(v040.ok, true)
    if (!v040.ok) return

    const activeComp = v040.competitions.find((c) => c.slug === 'demo-active-2026')!
    assert.equal(activeComp.is_expired, false)
    assert.equal(activeComp.competition_status, 'active')
    assert.equal(activeComp.deadline, '2026-12-20T18:00:00Z')
    assert.equal(activeComp.team_count, 820)
    assert.equal(activeComp.awards_medals, true)
    assert.equal(activeComp.has_private_lb, false)
    assert.equal(activeComp.main_best_public_rank, 9)

    const envedaComp = v040.competitions.find((c) => c.slug === 'demo-enveda-closed')!
    assert.equal(envedaComp.is_expired, true)
    assert.equal(envedaComp.has_private_lb, true)
    assert.equal(envedaComp.main_best_private_score, 0.4)
    assert.equal(envedaComp.main_best_private_rank, 42)
    assert.equal(envedaComp.all_own_best_private_score, 0.415)
    assert.equal(envedaComp.all_own_best_private_account, 'bob-test')
    assert.equal(envedaComp.all_own_best_private_rank, 35)
    assert.equal(envedaComp.account_bests?.[0]?.best_private_score, 0.4)
    assert.equal(envedaComp.account_bests?.[0]?.public_rank, 8)
    assert.equal(envedaComp.account_bests?.[0]?.private_rank, 42)

    const envedaExp = v040.experiments.find((e) => e.id === 'sub:enveda-dual-lb')!
    assert.equal(envedaExp.public_rank, 8)
    assert.equal(envedaExp.private_rank, 42)

    // Backward compatibility: old payload without any v0.4.0 fields normalizes cleanly without undefined bloat
    const legacy = normalizeRsiPayload(SYNTHETIC_API_PAYLOAD)
    assert.equal(legacy.ok, true)
    if (!legacy.ok) return
    assert.equal(legacy.competitions[0].is_expired, undefined)
    assert.equal(legacy.competitions[0].has_private_lb, undefined)
    assert.equal(legacy.experiments[0].private_rank, undefined)

    // Oversized snapshot enriched with v0.4.0 fields stays strictly < 200 KiB
    const oversized = buildOversizedSyntheticSnapshot(160, {
      withLiveDocker: true,
      withZhSummary: true
    })
    oversized.competitions = v040.competitions
    oversized.experiments = oversized.experiments.map((e, i) => ({
      ...e,
      public_rank: i + 1,
      private_rank: i % 3 === 0 ? i + 5 : null,
      private_score: i % 3 === 0 ? 0.51 : null
    }))
    const guarded = enforceSnapshotPayloadBudget(oversized, MAX_SNAPSHOT_BYTES)
    assert.ok(measureSnapshotBytes(guarded) <= MAX_SNAPSHOT_BYTES)
    assert.ok(guarded.budget.bytes <= 200 * 1024)
  })

  test('migrates legacy ui-filters.json (status="pure_rsi") on worker boot without crashing and exposes normalized rsi.filters', async () => {
    const tempDir = mkdtempSync(join(tmpdir(), 'rsi-legacy-filters-'))
    const filterCachePath = join(tempDir, 'ui-filters.json')
    const snapshotCachePath = join(tempDir, 'snapshot-v1.json')
    const cleanupRef: { fn: (() => void) | null } = { fn: null }

    try {
      // Simulate pre-v0.4.0 persisted ui-filters.json
      writeFileSync(
        filterCachePath,
        JSON.stringify({
          competition: 'all',
          account: 'alice-main',
          status: 'pure_rsi',
          search: '',
          viewMode: 'grouped'
        }),
        'utf8'
      )

      const loaded = loadPersistedUiFilters(filterCachePath)
      assert.deepEqual(loaded, {
        competition: 'all',
        account: 'alice-main',
        status: 'all',
        source: 'pure_rsi_container',
        lifecycle: 'all',
        search: '',
        viewMode: 'grouped'
      })

      const host = mockHost({
        settings: {
          sshHost: 'gpu3_ali',
          apiUrl: 'http://127.0.0.1:8000/api/rsi-experiments',
          refreshIntervalSec: 0,
          defaultOwnOnly: true,
          webUrl: 'https://kaggle.egguo.com/',
          sshTimeoutSec: 10,
          limit: 150,
          statusBarMode: 'summary'
        }
      })

      const worker = await mountWorker(
        {
          default: (orca) => {
            cleanupRef.fn = activateWithDeps(orca, {
              runner: async () => ({
                stdout: JSON.stringify({ ok: true, status: 200, payload: SYNTHETIC_V040_API_PAYLOAD }),
                stderr: ''
              }),
              disableBackgroundPolling: true,
              filterCachePath,
              snapshotCachePath
            })
          },
          deactivate: () => {
            cleanupRef.fn?.()
            cleanupRef.fn = null
          }
        },
        { host }
      )

      const hydrated = await worker.request('rsi.filters')
      assert.equal(hydrated.status, 'all')
      assert.equal(hydrated.source, 'pure_rsi_container')
      assert.equal(hydrated.lifecycle, 'all')
      assert.equal(hydrated.account, 'alice-main')
      await worker.deactivate()
    } finally {
      cleanupRef.fn?.()
      rmSync(tempDir, { recursive: true, force: true })
    }
  })
})
