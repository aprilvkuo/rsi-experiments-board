import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import {
  buildOversizedSyntheticSnapshot,
  SYNTHETIC_API_PAYLOAD,
  SYNTHETIC_LIVE_API_PAYLOAD,
  SYNTHETIC_ZH_API_PAYLOAD
} from './fixtures'
import {
  buildApiRequestUrl,
  buildRemotePythonProbeScript,
  buildSshArgs,
  collectRsiSnapshot,
  defaultExecRunner,
  enforceSnapshotPayloadBudget,
  isValidLoopbackHttpUrl,
  isValidSshTarget,
  MAX_SNAPSHOT_BYTES,
  measureSnapshotBytes,
  normalizeRsiPayload,
  parseSshRoutes,
  sanitizeErrorText,
  sanitizeLoopbackHttpUrl,
  type CommandExecFn
} from './probe'
import {
  activateWithDeps,
  DEFAULT_SETTINGS,
  loadPersistedUiFilters,
  REFRESH_COMMAND_ID,
  savePersistedUiFilters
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

    const directArgs = buildSshArgs(routes[0], 12)
    assert.ok(directArgs.includes('BatchMode=yes'))
    assert.ok(directArgs.includes('ConnectTimeout=12'))
    assert.equal(directArgs[directArgs.length - 3], 'gpu3_ali')
    assert.equal(directArgs[directArgs.length - 2], 'python3')
    assert.equal(directArgs[directArgs.length - 1], '-')

    const jumpArgs = buildSshArgs(routes[2], 12)
    assert.ok(jumpArgs.includes('bastion'))
    assert.ok(jumpArgs.includes('worker@10.0.0.2'))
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
              filterCachePath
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

      // 3. rsi.setFilters RPC persists atomically and updates status bar immediately
      const filterRes = await worker.request('rsi.setFilters', {
        competition: 'demo-tabular-2026',
        account: 'bob-test',
        status: 'beat',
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
})
