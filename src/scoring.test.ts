import { assert, describe, test } from 'orca/testing'
import { SYNTHETIC_LIVE_SNAPSHOT, SYNTHETIC_SNAPSHOT } from './fixtures'
import {
  buildStatusBarSummary,
  computeKpiCounts,
  countActiveRunningDocker,
  DEFAULT_UI_FILTERS,
  filterExperiments,
  formatCompactScore,
  formatSignedDelta,
  getVerdictMeta,
  normalizeSotaVerdict,
  normalizeUiFilterState
} from './scoring'
import type { RsiBoardSnapshot } from './types'

describe('RSI scoring, filtering, verdict mapping & status bar summary', () => {
  test('maps sota_verdict directly to display metadata and CSS tones', () => {
    assert.equal(getVerdictMeta('beat').toneClass, 'is-beat')
    assert.equal(getVerdictMeta('tied').toneClass, 'is-tied')
    assert.equal(getVerdictMeta('behind').toneClass, 'is-behind')
    assert.equal(getVerdictMeta('pending').toneClass, 'is-pending')
    assert.equal(getVerdictMeta('local_only').toneClass, 'is-local')

    assert.equal(normalizeSotaVerdict('beat'), 'beat')
    assert.equal(normalizeSotaVerdict('TIED'), 'tied')
    assert.equal(normalizeSotaVerdict(null, 'pending', true), 'pending')
    assert.equal(normalizeSotaVerdict(undefined, 'complete', false), 'local_only')
  })

  test('formats compact scores and signed deltas cleanly without -0.000', () => {
    assert.equal(formatCompactScore(0.53), '0.530')
    assert.equal(formatCompactScore(0.72226), '0.7223')
    assert.equal(formatCompactScore(124913), '124913')
    assert.equal(formatCompactScore(124913.4), '124913.4')
    assert.equal(formatCompactScore(null), '—')
    assert.equal(formatSignedDelta(0.011), '+0.011')
    assert.equal(formatSignedDelta(-0.004), '-0.004')
    assert.equal(formatSignedDelta(-0.0), '0.000')
    assert.equal(formatSignedDelta(null), '—')
  })

  test('filters multi-dimensionally by competition, account, status, and keyword tokens', () => {
    const all = SYNTHETIC_SNAPSHOT.experiments

    // Competition filter
    const tabOnly = filterExperiments(all, { ...DEFAULT_UI_FILTERS, competition: 'demo-tabular-2026' })
    assert.equal(tabOnly.length, 3)

    // Account filter
    const aliceOnly = filterExperiments(all, { ...DEFAULT_UI_FILTERS, account: 'alice-main' })
    assert.equal(aliceOnly.length, 3)

    // Status: beat (includes minimize competition with negative delta!)
    const beats = filterExperiments(all, { ...DEFAULT_UI_FILTERS, status: 'beat' })
    assert.deepEqual(
      beats.map((e) => e.id),
      ['sub:9000101', 'sub:9000103']
    )

    // Status: pending
    const pending = filterExperiments(all, { ...DEFAULT_UI_FILTERS, status: 'pending' })
    assert.deepEqual(
      pending.map((e) => e.id),
      ['sub:9000102']
    )

    // Status: pure_rsi
    const pureRsi = filterExperiments(all, { ...DEFAULT_UI_FILTERS, status: 'pure_rsi' })
    assert.deepEqual(
      pureRsi.map((e) => e.id),
      ['sub:9000101', 'run:rsi-local-006']
    )

    // Status: submitted (includes pending cloud submissions, matching API summary.submitted)
    const submitted = filterExperiments(all, { ...DEFAULT_UI_FILTERS, status: 'submitted' })
    assert.equal(submitted.length, 5)

    // Keyword multi-token search across tags, families, title, and run_id
    const searched = filterExperiments(all, { ...DEFAULT_UI_FILTERS, search: 'gnn rank-cal' })
    assert.deepEqual(
      searched.map((e) => e.id),
      ['sub:9000101']
    )
  })

  test('computes KPI counts from summary when unfiltered and from filtered rows when active', () => {
    const unfiltered = computeKpiCounts(
      SYNTHETIC_SNAPSHOT.experiments,
      SYNTHETIC_SNAPSHOT.summary,
      DEFAULT_UI_FILTERS
    )
    assert.deepEqual(unfiltered, {
      total: 7,
      submitted: 5,
      pending: 1,
      beatsOpensota: 2,
      pureRsiRuns: 2,
      runningDocker: 0
    })

    const filters = { ...DEFAULT_UI_FILTERS, account: 'bob-test' }
    const bobRows = filterExperiments(SYNTHETIC_SNAPSHOT.experiments, filters)
    const bobKpi = computeKpiCounts(bobRows, SYNTHETIC_SNAPSHOT.summary, filters)
    assert.deepEqual(bobKpi, {
      total: 2,
      submitted: 2,
      pending: 1,
      beatsOpensota: 1,
      pureRsiRuns: 0,
      runningDocker: 0
    })

    const liveUnfiltered = computeKpiCounts(
      SYNTHETIC_LIVE_SNAPSHOT.experiments,
      SYNTHETIC_LIVE_SNAPSHOT.summary,
      DEFAULT_UI_FILTERS,
      SYNTHETIC_LIVE_SNAPSHOT.runningDockerCount
    )
    assert.equal(liveUnfiltered.runningDocker, 2)
  })

  test('filters running experiments using authoritative live_docker_containers when available and falls back safely when absent', () => {
    // Live Docker available: container 1 matches exact run_id, container 2 (no run_id) matches competition
    const liveMatched = filterExperiments(
      SYNTHETIC_LIVE_SNAPSHOT.experiments,
      { ...DEFAULT_UI_FILTERS, status: 'running' },
      {
        liveDockerAvailable: true,
        liveDockerContainers: SYNTHETIC_LIVE_SNAPSHOT.liveDockerContainers
      }
    )
    assert.deepEqual(
      liveMatched.map((e) => e.id),
      ['sub:9000101', 'sub:9000103', 'sub:9000104', 'run:local-tab-007']
    )

    // Stale log-mtime status='running' is suppressed when liveDockerAvailable=true and 0 containers running
    const staleRunningExps = SYNTHETIC_SNAPSHOT.experiments.map((e, idx) =>
      idx === 5 ? { ...e, status: 'running' } : e
    )
    const suppressed = filterExperiments(
      staleRunningExps,
      { ...DEFAULT_UI_FILTERS, status: 'running' },
      { liveDockerAvailable: true, liveDockerContainers: [] }
    )
    assert.equal(suppressed.length, 0)

    // Pre-Item-226 fallback (liveDockerAvailable=false): falls back cleanly to exp.status === 'running'
    const fallbackMatched = filterExperiments(
      staleRunningExps,
      { ...DEFAULT_UI_FILTERS, status: 'running' },
      { liveDockerAvailable: false, liveDockerContainers: [] }
    )
    assert.deepEqual(
      fallbackMatched.map((e) => e.id),
      ['run:rsi-local-006']
    )

    // Filter state normalization preserves status='running'
    assert.equal(normalizeUiFilterState({ status: 'running' }).status, 'running')
  })

  test('shows live running Docker count prominently in status bar and updates dynamically with filters', () => {
    const liveBar = buildStatusBarSummary(SYNTHETIC_LIVE_SNAPSHOT, 'summary', DEFAULT_UI_FILTERS)
    assert.equal(liveBar.visible, true)
    assert.equal(liveBar.tone, 'success')
    assert.equal(liveBar.text, 'RSI 7 · 2在跑 · 2超SOTA · 1计分')
    assert.match(liveBar.tooltip, /在跑 Docker 2/)
    assert.match(liveBar.tooltip, /rsi-spectral-gpu0/)

    // Filtered to one competition: running count narrows to 1
    const compFilter = { ...DEFAULT_UI_FILTERS, competition: 'demo-tabular-2026' }
    assert.equal(countActiveRunningDocker(SYNTHETIC_LIVE_SNAPSHOT, compFilter), 1)
    const compBar = buildStatusBarSummary(SYNTHETIC_LIVE_SNAPSHOT, 'summary', compFilter)
    assert.equal(compBar.text, 'RSI 3 · 1在跑 · 1超SOTA (筛)')
    assert.equal(compBar.tone, 'success')

    // Filtered by unmatched search: running count drops to 0 and reverts to submitted format
    const noDockerFilter = { ...DEFAULT_UI_FILTERS, search: 'tabnet' }
    assert.equal(countActiveRunningDocker(SYNTHETIC_LIVE_SNAPSHOT, noDockerFilter), 0)
    const noDockerBar = buildStatusBarSummary(SYNTHETIC_LIVE_SNAPSHOT, 'summary', noDockerFilter)
    assert.equal(noDockerBar.text, 'RSI 1 · 0提 · 0超SOTA (筛)')
  })

  test('builds status bar summary for healthy, filtered, degraded, api_not_ready, errors-only, and off modes', () => {
    // Off mode
    assert.equal(buildStatusBarSummary(SYNTHETIC_SNAPSHOT, 'off').visible, false)

    // Healthy summary mode
    const healthy = buildStatusBarSummary(SYNTHETIC_SNAPSHOT, 'summary', DEFAULT_UI_FILTERS)
    assert.equal(healthy.visible, true)
    assert.equal(healthy.tone, 'accent')
    assert.equal(healthy.text, 'RSI 7 · 5提 · 2超SOTA · 1计分')

    // Filtered summary mode
    const filtered = buildStatusBarSummary(SYNTHETIC_SNAPSHOT, 'summary', {
      ...DEFAULT_UI_FILTERS,
      competition: 'demo-tabular-2026'
    })
    assert.match(filtered.text, /^RSI 3 · 2提 · 1超SOTA \(筛\)$/)

    // Healthy errors-only mode hides status bar
    assert.equal(buildStatusBarSummary(SYNTHETIC_SNAPSHOT, 'errors-only').visible, false)

    // api_not_ready shows subtle RSI 待上线
    const notReadySnap: RsiBoardSnapshot = {
      ...SYNTHETIC_SNAPSHOT,
      ok: false,
      stale: false,
      health: { state: 'api_not_ready', httpStatus: 404, message: 'HTTP 404' },
      error: 'HTTP 404'
    }
    const notReadyBar = buildStatusBarSummary(notReadySnap, 'summary')
    assert.equal(notReadyBar.visible, true)
    assert.equal(notReadyBar.text, 'RSI 待上线')
    assert.equal(notReadyBar.tone, 'neutral')

    // Degraded stale fallback shows warning tone in both summary and errors-only
    const degradedSnap: RsiBoardSnapshot = {
      ...SYNTHETIC_SNAPSHOT,
      ok: false,
      stale: true,
      health: { state: 'degraded', httpStatus: 502, message: 'HTTP 502' },
      error: 'HTTP 502'
    }
    const degradedSummary = buildStatusBarSummary(degradedSnap, 'summary')
    assert.equal(degradedSummary.tone, 'warning')
    assert.match(degradedSummary.text, /⚠/)
    const degradedErrOnly = buildStatusBarSummary(degradedSnap, 'errors-only')
    assert.equal(degradedErrOnly.visible, true)
    assert.equal(degradedErrOnly.tone, 'warning')

    // Filter normalization handles invalid values safely
    assert.deepEqual(
      normalizeUiFilterState({ status: 'bogus', competition: '', search: '  hi  ' }),
      { competition: 'all', account: 'all', status: 'all', search: 'hi' }
    )
  })
})
