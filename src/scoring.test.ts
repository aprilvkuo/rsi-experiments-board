import { assert, describe, test } from 'orca/testing'
import { SYNTHETIC_LIVE_SNAPSHOT, SYNTHETIC_SNAPSHOT, SYNTHETIC_ZH_SNAPSHOT } from './fixtures'
import {
  buildCompetitionGroups,
  buildStatusBarSummary,
  computeCompetitionAccountBests,
  computeKpiCounts,
  countActiveRunningDocker,
  DEFAULT_UI_FILTERS,
  filterExperiments,
  formatCompactScore,
  formatSignedDelta,
  getVerdictMeta,
  isCompetitionExpanded,
  MAX_STATUS_BAR_TOOLTIP_LENGTH,
  normalizeSotaVerdict,
  normalizeUiFilterState,
  resolveCompetitionAccountBests,
  truncateStatusBarTooltip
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

    // Filter normalization handles invalid values safely and defaults viewMode='grouped'
    assert.deepEqual(
      normalizeUiFilterState({ status: 'bogus', competition: '', search: '  hi  ' }),
      { competition: 'all', account: 'all', status: 'all', search: 'hi', viewMode: 'grouped' }
    )
    assert.equal(normalizeUiFilterState({ viewMode: 'timeline' }).viewMode, 'timeline')
    assert.equal(normalizeUiFilterState({ viewMode: 'invalid' }).viewMode, 'grouped')
  })

  test('computes per-competition account_bests fallback honoring maximize vs minimize direction', () => {
    const spectralComp = SYNTHETIC_SNAPSHOT.competitions[0]
    const tabComp = SYNTHETIC_SNAPSHOT.competitions[1]

    // Maximize competition: alice-main (main, 0.542) first, carol-test (0.525), bob-test (pending, CV 0.741)
    const spectralBests = computeCompetitionAccountBests(spectralComp, SYNTHETIC_SNAPSHOT.experiments)
    assert.deepEqual(
      spectralBests.map((a) => a.account),
      ['alice-main', 'carol-test', 'bob-test']
    )
    assert.equal(spectralBests[0].best_public_score, 0.542)
    assert.equal(spectralBests[0].submitted_count, 1)
    assert.equal(spectralBests[0].total_count, 2)
    assert.equal(spectralBests[2].best_public_score, null)
    assert.equal(spectralBests[2].best_cv_score, 0.741)

    // Minimize competition (RMSE): lower score is better; main account still pinned first, then bob-test (0.138)
    const tabWithExtra = [
      ...SYNTHETIC_SNAPSHOT.experiments,
      {
        ...SYNTHETIC_SNAPSHOT.experiments[2],
        id: 'sub:9000199',
        account: 'bob-test',
        public_score: 0.145,
        cv_score: 0.144
      }
    ]
    const tabBests = computeCompetitionAccountBests(tabComp, tabWithExtra)
    assert.deepEqual(
      tabBests.map((a) => a.account),
      ['alice-main', 'bob-test', 'dave-test']
    )
    assert.equal(tabBests[0].best_public_score, 0.142)
    // Minimize keeps 0.138 over 0.145 for bob-test
    assert.equal(tabBests[1].best_public_score, 0.138)
    assert.equal(tabBests[1].best_cv_score, 0.1365)
    assert.equal(tabBests[2].best_public_score, null)
    assert.equal(tabBests[2].best_cv_score, 0.1455)

    // resolveCompetitionAccountBests prefers API account_bests when present
    const resolvedFromApi = resolveCompetitionAccountBests(
      SYNTHETIC_ZH_SNAPSHOT.competitions[0],
      SYNTHETIC_ZH_SNAPSHOT.experiments
    )
    assert.equal(resolvedFromApi[0].account, 'alice-main')
    assert.equal(resolvedFromApi[0].best_public_score, 0.542)
  })

  test('sorts competition groups by running_docker_count > latest timestamp > total count and applies default expansion rules', () => {
    // Make tabular have a newer timestamp than spectral, while spectral has running_docker_count=2
    const customSnap: RsiBoardSnapshot = {
      ...SYNTHETIC_ZH_SNAPSHOT,
      experiments: SYNTHETIC_ZH_SNAPSHOT.experiments.map((e) =>
        e.id === 'sub:9000103' ? { ...e, timestamp: '2026-12-09T23:59:00Z' } : e
      )
    }
    const groups = buildCompetitionGroups(customSnap, customSnap.experiments, DEFAULT_UI_FILTERS)
    assert.deepEqual(
      groups.map((g) => g.slug),
      ['demo-spectral-2026', 'demo-tabular-2026']
    )
    assert.equal(groups[0].runningDockerCount, 2)
    assert.equal(groups[0].verdict, 'beat')
    assert.equal(groups[1].verdict, 'beat')

    // Without running dockers, newer timestamp ranks first
    const noDockerSnap: RsiBoardSnapshot = {
      ...customSnap,
      liveDockerAvailable: false,
      runningDockerCount: 0,
      liveDockerContainers: [],
      competitions: customSnap.competitions.map((c) => ({ ...c, running_docker_count: 0 }))
    }
    const noDockerGroups = buildCompetitionGroups(noDockerSnap, noDockerSnap.experiments, DEFAULT_UI_FILTERS)
    assert.deepEqual(
      noDockerGroups.map((g) => g.slug),
      ['demo-tabular-2026', 'demo-spectral-2026']
    )

    // Default expansion: #0 expanded, #1 collapsed when unfiltered
    assert.equal(isCompetitionExpanded('a', 0, 4, {}, DEFAULT_UI_FILTERS), true)
    assert.equal(isCompetitionExpanded('b', 1, 4, {}, DEFAULT_UI_FILTERS), false)
    // Manual override is respected
    assert.equal(isCompetitionExpanded('a', 0, 4, { a: false }, DEFAULT_UI_FILTERS), false)
    assert.equal(isCompetitionExpanded('b', 1, 4, { b: true }, DEFAULT_UI_FILTERS), true)
    // Narrowed active filter (<= 2 matching groups) auto-expands all visible groups
    const activeFilter = { ...DEFAULT_UI_FILTERS, status: 'beat' as const }
    assert.equal(isCompetitionExpanded('b', 1, 2, {}, activeFilter), true)
    assert.equal(isCompetitionExpanded('c', 2, 3, {}, activeFilter), false)
  })

  test('matches keyword search across experiment zh_summary and competition zh_summary fields', () => {
    const byExpZh = filterExperiments(
      SYNTHETIC_ZH_SNAPSHOT.experiments,
      { ...DEFAULT_UI_FILTERS, search: '排序校准 后处理' },
      undefined,
      SYNTHETIC_ZH_SNAPSHOT.competitions
    )
    assert.deepEqual(
      byExpZh.map((e) => e.id),
      ['sub:9000101']
    )

    // Matches competition zh_summary.next_focus / overview
    const byCompZh = filterExperiments(
      SYNTHETIC_ZH_SNAPSHOT.experiments,
      { ...DEFAULT_UI_FILTERS, search: '排查特征交互高阶项过拟合' },
      undefined,
      SYNTHETIC_ZH_SNAPSHOT.competitions
    )
    assert.equal(byCompZh.length, 3)
    assert.ok(byCompZh.every((e) => e.competition === 'demo-tabular-2026'))
  })

  test('truncates status bar tooltips strictly to <=256 chars with ellipsis across normal and degraded states', () => {
    assert.equal(MAX_STATUS_BAR_TOOLTIP_LENGTH, 256)
    const exact256 = 'a'.repeat(256)
    assert.equal(truncateStatusBarTooltip(exact256), exact256)
    assert.equal(truncateStatusBarTooltip(exact256).length, 256)

    const over256 = 'x'.repeat(320)
    const truncated = truncateStatusBarTooltip(over256)
    assert.equal(truncated.length, 256)
    assert.ok(truncated.endsWith('…'))
    assert.equal(truncated.slice(0, 255), 'x'.repeat(255))

    const longContainerSnap: RsiBoardSnapshot = {
      ...SYNTHETIC_LIVE_SNAPSHOT,
      stale: true,
      error: 'SSH 超时详情：' + '远端接口响应缓慢导致连接被中断；'.repeat(25),
      liveDockerContainers: [
        ...SYNTHETIC_LIVE_SNAPSHOT.liveDockerContainers,
        {
          ...SYNTHETIC_LIVE_SNAPSHOT.liveDockerContainers[0],
          container_name: 'rsi-extremely-long-container-name-alpha-0123456789-abcdef-001'
        },
        {
          ...SYNTHETIC_LIVE_SNAPSHOT.liveDockerContainers[0],
          container_name: 'rsi-extremely-long-container-name-beta-0123456789-abcdef-002'
        }
      ],
      health: {
        state: 'degraded',
        httpStatus: null,
        message: '降级原因：' + '连接超时 '.repeat(80)
      }
    }

    const summary = buildStatusBarSummary(longContainerSnap, 'summary', DEFAULT_UI_FILTERS)
    assert.ok(summary.tooltip.length <= 256)
    assert.ok(summary.tooltip.endsWith('…'))

    const errorsOnly = buildStatusBarSummary(longContainerSnap, 'errors-only', DEFAULT_UI_FILTERS)
    assert.ok(errorsOnly.tooltip.length <= 256)
    assert.ok(errorsOnly.tooltip.endsWith('…'))
  })
})
