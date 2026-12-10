import type {
  BoardViewMode,
  CompetitionAccountBest,
  CompetitionGroup,
  CompetitionZhSummary,
  ExperimentStatusFilter,
  KpiCounts,
  LiveDockerContainer,
  LiveDockerFilterContext,
  MetricDirection,
  RsiBoardSnapshot,
  RsiCompetition,
  RsiExperiment,
  RsiSummary,
  SotaVerdict,
  StatusBarMode,
  StatusBarSummary,
  UiFilterState,
  VerdictDisplayMeta
} from './types'

export const DEFAULT_UI_FILTERS: UiFilterState = {
  competition: 'all',
  account: 'all',
  status: 'all',
  search: '',
  viewMode: 'grouped'
}

const VALID_STATUS_FILTERS = new Set<ExperimentStatusFilter>([
  'all',
  'running',
  'submitted',
  'pending',
  'beat',
  'pure_rsi'
])

const VALID_VERDICTS = new Set<SotaVerdict>([
  'beat',
  'tied',
  'behind',
  'pending',
  'local_only'
])

export function clampInteger(raw: unknown, fallback: number, min: number, max: number): number {
  const num = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN
  if (!Number.isFinite(num)) return fallback
  const rounded = Math.round(num)
  if (rounded < min) return min
  if (rounded > max) return max
  return rounded
}

export function normalizeSotaVerdict(raw: unknown, status?: string, hasSubmission?: boolean): SotaVerdict {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase()
    if (VALID_VERDICTS.has(lower as SotaVerdict)) {
      return lower as SotaVerdict
    }
    if (lower === 'beats' || lower === 'win' || lower === 'better') return 'beat'
    if (lower === 'tie' || lower === 'equal') return 'tied'
    if (lower === 'loss' || lower === 'worse') return 'behind'
    if (lower === 'local' || lower === 'unsubmitted') return 'local_only'
  }
  if (typeof status === 'string' && status.trim().toLowerCase() === 'pending') {
    return 'pending'
  }
  return hasSubmission ? 'behind' : 'local_only'
}

export function getVerdictMeta(verdict: SotaVerdict): VerdictDisplayMeta {
  switch (verdict) {
    case 'beat':
      return {
        verdict: 'beat',
        label: '超 OpenSOTA',
        shortLabel: '超 SOTA',
        toneClass: 'is-beat'
      }
    case 'tied':
      return {
        verdict: 'tied',
        label: '持平 OpenSOTA',
        shortLabel: '持平',
        toneClass: 'is-tied'
      }
    case 'behind':
      return {
        verdict: 'behind',
        label: '落后 OpenSOTA',
        shortLabel: '落后',
        toneClass: 'is-behind'
      }
    case 'pending':
      return {
        verdict: 'pending',
        label: '云端计分中',
        shortLabel: '计分中',
        toneClass: 'is-pending'
      }
    case 'local_only':
    default:
      return {
        verdict: 'local_only',
        label: '仅本地 CV',
        shortLabel: '本地',
        toneClass: 'is-local'
      }
  }
}

export function normalizeUiFilterState(raw: unknown): UiFilterState {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_UI_FILTERS }
  }
  const obj = raw as Record<string, unknown>
  const competition =
    typeof obj.competition === 'string' && obj.competition.trim()
      ? obj.competition.trim().slice(0, 128)
      : 'all'
  const account =
    typeof obj.account === 'string' && obj.account.trim()
      ? obj.account.trim().slice(0, 128)
      : 'all'
  const statusRaw = typeof obj.status === 'string' ? obj.status.trim() : 'all'
  const status: ExperimentStatusFilter = VALID_STATUS_FILTERS.has(
    statusRaw as ExperimentStatusFilter
  )
    ? (statusRaw as ExperimentStatusFilter)
    : 'all'
  const search = typeof obj.search === 'string' ? obj.search.trim().slice(0, 128) : ''
  const viewMode: BoardViewMode = obj.viewMode === 'timeline' ? 'timeline' : 'grouped'
  return { competition, account, status, search, viewMode }
}

export function hasActiveFilters(filters: UiFilterState): boolean {
  return (
    filters.competition !== 'all' ||
    filters.account !== 'all' ||
    filters.status !== 'all' ||
    filters.search.trim().length > 0
  )
}

export function isPendingExperiment(exp: RsiExperiment): boolean {
  return exp.status.toLowerCase() === 'pending' || exp.sota_verdict === 'pending'
}

export function isPureRsiExperiment(exp: RsiExperiment): boolean {
  return (
    exp.source_type === 'pure_rsi_container' ||
    Boolean(exp.harness_id) ||
    Boolean(exp.brain_model)
  )
}

export function isSubmittedExperiment(exp: RsiExperiment): boolean {
  if (isPendingExperiment(exp)) return true
  if (exp.public_score !== null || exp.private_score !== null) return true
  if (exp.source_type === 'manifest_submission' || Boolean(exp.submission_ref)) return true
  return exp.sota_verdict === 'beat' || exp.sota_verdict === 'tied' || exp.sota_verdict === 'behind'
}

export function isLiveRunningExperiment(
  exp: RsiExperiment,
  liveDockerContainers?: LiveDockerContainer[],
  liveDockerAvailable = false
): boolean {
  if (liveDockerAvailable) {
    if (!Array.isArray(liveDockerContainers) || liveDockerContainers.length === 0) {
      return false
    }
    for (const container of liveDockerContainers) {
      if (container.run_id) {
        if (exp.run_id && exp.run_id === container.run_id) {
          return true
        }
      } else if (container.competition && exp.competition === container.competition) {
        return true
      }
    }
    return false
  }
  return exp.status.toLowerCase() === 'running'
}

export function matchesDockerContainerSearch(
  container: LiveDockerContainer,
  query: string
): boolean {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return true
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true

  const haystack = [
    container.container_name,
    container.image,
    container.status_text,
    container.uptime,
    container.competition,
    container.competition_title,
    container.run_id,
    container.gpu_slot,
    container.brain_model,
    container.worker_model,
    container.harness_id,
    container.current_stage,
    container.current_round !== null && container.current_round !== undefined
      ? String(container.current_round)
      : null
  ]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .join(' ')
    .toLowerCase()

  return tokens.every((tok) => haystack.includes(tok))
}

export function countActiveRunningDocker(
  snapshot: RsiBoardSnapshot | null,
  filters: UiFilterState = DEFAULT_UI_FILTERS
): number {
  if (!snapshot || !snapshot.liveDockerAvailable) return 0
  if (!hasActiveFilters(filters)) {
    return snapshot.runningDockerCount
  }

  const containers = Array.isArray(snapshot.liveDockerContainers)
    ? snapshot.liveDockerContainers
    : []
  if (containers.length > 0) {
    return containers.filter((container) => {
      if (filters.competition !== 'all' && container.competition !== filters.competition) {
        return false
      }
      if (filters.search && !matchesDockerContainerSearch(container, filters.search)) {
        return false
      }
      return true
    }).length
  }

  if (filters.competition !== 'all') {
    const comp = snapshot.competitions.find((c) => c.slug === filters.competition)
    return typeof comp?.running_docker_count === 'number' ? comp.running_docker_count : 0
  }
  return snapshot.runningDockerCount
}

export function matchesExperimentSearch(
  exp: RsiExperiment,
  query: string,
  compZhSummary?: CompetitionZhSummary | null
): boolean {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return true
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true

  const expZh = exp.zh_summary
  const haystack = [
    exp.title,
    exp.method_summary,
    expZh?.headline,
    expZh?.method,
    expZh?.takeaway,
    compZhSummary?.overview,
    ...(Array.isArray(compZhSummary?.key_routes) ? compZhSummary.key_routes : []),
    compZhSummary?.next_focus,
    exp.run_id,
    exp.submission_ref,
    exp.competition,
    exp.competition_title,
    exp.account,
    exp.account_label,
    exp.cv_scheme,
    exp.source_type,
    exp.brain_model,
    exp.worker_model,
    exp.harness_id,
    ...exp.model_families,
    ...exp.optimization_tags
  ]
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
    .join(' ')
    .toLowerCase()

  return tokens.every((tok) => haystack.includes(tok))
}

export function filterExperiments(
  experiments: RsiExperiment[],
  filters: UiFilterState,
  dockerCtx?: LiveDockerFilterContext,
  competitions?: RsiCompetition[]
): RsiExperiment[] {
  const liveAvailable = Boolean(dockerCtx?.liveDockerAvailable)
  const liveContainers = dockerCtx?.liveDockerContainers
  const compZhMap = new Map<string, CompetitionZhSummary | null>()
  if (Array.isArray(competitions)) {
    for (const comp of competitions) {
      if (comp && comp.slug && comp.zh_summary) {
        compZhMap.set(comp.slug, comp.zh_summary)
      }
    }
  }

  return experiments.filter((exp) => {
    if (filters.competition !== 'all' && exp.competition !== filters.competition) {
      return false
    }
    if (filters.account !== 'all' && (exp.account || '') !== filters.account) {
      return false
    }
    if (
      filters.status === 'running' &&
      !isLiveRunningExperiment(exp, liveContainers, liveAvailable)
    ) {
      return false
    }
    if (filters.status === 'submitted' && !isSubmittedExperiment(exp)) {
      return false
    }
    if (filters.status === 'pending' && !isPendingExperiment(exp)) {
      return false
    }
    if (filters.status === 'beat' && exp.sota_verdict !== 'beat') {
      return false
    }
    if (filters.status === 'pure_rsi' && !isPureRsiExperiment(exp)) {
      return false
    }
    if (filters.search && !matchesExperimentSearch(exp, filters.search, compZhMap.get(exp.competition))) {
      return false
    }
    return true
  })
}

export function isBetterScore(
  candidate: number,
  current: number | null | undefined,
  direction: MetricDirection
): boolean {
  if (!Number.isFinite(candidate)) return false
  if (current === null || current === undefined || !Number.isFinite(current)) return true
  return direction === 'minimize' ? candidate < current : candidate > current
}

export function compareScoreBetter(
  a: number | null | undefined,
  b: number | null | undefined,
  direction: MetricDirection
): number {
  const aValid = typeof a === 'number' && Number.isFinite(a)
  const bValid = typeof b === 'number' && Number.isFinite(b)
  if (aValid && !bValid) return -1
  if (!aValid && bValid) return 1
  if (!aValid && !bValid) return 0
  if (a === b) return 0
  return direction === 'minimize' ? (a as number) - (b as number) : (b as number) - (a as number)
}

export function sortAccountBests(
  items: CompetitionAccountBest[],
  direction: MetricDirection
): CompetitionAccountBest[] {
  return [...items].sort((a, b) => {
    const aMain = a.account_role === 'main' ? 1 : 0
    const bMain = b.account_role === 'main' ? 1 : 0
    if (aMain !== bMain) return bMain - aMain

    const pubCmp = compareScoreBetter(a.best_public_score, b.best_public_score, direction)
    if (pubCmp !== 0) return pubCmp

    const cvCmp = compareScoreBetter(a.best_cv_score, b.best_cv_score, direction)
    if (cvCmp !== 0) return cvCmp

    const subDiff = (b.submitted_count ?? 0) - (a.submitted_count ?? 0)
    if (subDiff !== 0) return subDiff

    const totDiff = (b.total_count ?? 0) - (a.total_count ?? 0)
    if (totDiff !== 0) return totDiff

    return a.account.localeCompare(b.account)
  })
}

export function computeCompetitionAccountBests(
  competition: Pick<RsiCompetition, 'slug' | 'direction'>,
  experiments: RsiExperiment[]
): CompetitionAccountBest[] {
  const byAccount = new Map<string, CompetitionAccountBest>()
  for (const exp of experiments) {
    if (exp.competition !== competition.slug) continue
    const account = exp.account?.trim()
    if (!account) continue

    let entry = byAccount.get(account)
    if (!entry) {
      entry = {
        account,
        account_role: exp.account_role || 'test',
        account_label: exp.account_label || (exp.account_role === 'main' ? '主号' : '测试号'),
        best_public_score: null,
        best_cv_score: null,
        submitted_count: 0,
        total_count: 0
      }
      byAccount.set(account, entry)
    }

    if (exp.account_role === 'main') {
      entry.account_role = 'main'
      entry.account_label = exp.account_label || '主号'
    }
    entry.total_count = (entry.total_count ?? 0) + 1
    if (isSubmittedExperiment(exp)) {
      entry.submitted_count = (entry.submitted_count ?? 0) + 1
    }
    if (
      typeof exp.public_score === 'number' &&
      isBetterScore(exp.public_score, entry.best_public_score, competition.direction)
    ) {
      entry.best_public_score = exp.public_score
    }
    if (
      typeof exp.cv_score === 'number' &&
      isBetterScore(exp.cv_score, entry.best_cv_score, competition.direction)
    ) {
      entry.best_cv_score = exp.cv_score
    }
  }

  return sortAccountBests(Array.from(byAccount.values()), competition.direction)
}

export function resolveCompetitionAccountBests(
  competition: RsiCompetition,
  allExperiments: RsiExperiment[]
): CompetitionAccountBest[] {
  if (Array.isArray(competition.account_bests) && competition.account_bests.length > 0) {
    return sortAccountBests(competition.account_bests, competition.direction)
  }
  return computeCompetitionAccountBests(competition, allExperiments)
}

export function computeCompetitionVerdict(
  bestOwnScore: number | null,
  openSotaScore: number | null,
  direction: MetricDirection,
  pendingCount = 0
): { deltaOpenSota: number | null; verdict: SotaVerdict } {
  if (
    bestOwnScore !== null &&
    Number.isFinite(bestOwnScore) &&
    openSotaScore !== null &&
    Number.isFinite(openSotaScore)
  ) {
    const delta = bestOwnScore - openSotaScore
    if (Math.abs(delta) <= 1e-9) {
      return { deltaOpenSota: 0, verdict: 'tied' }
    }
    const beats = direction === 'minimize' ? delta < 0 : delta > 0
    return { deltaOpenSota: delta, verdict: beats ? 'beat' : 'behind' }
  }
  if (pendingCount > 0) {
    return { deltaOpenSota: null, verdict: 'pending' }
  }
  return { deltaOpenSota: null, verdict: 'local_only' }
}

export function buildCompetitionGroups(
  snapshot: RsiBoardSnapshot,
  filteredExperiments: RsiExperiment[],
  filters: UiFilterState = DEFAULT_UI_FILTERS
): CompetitionGroup[] {
  const allExpsByComp = new Map<string, RsiExperiment[]>()
  for (const exp of snapshot.experiments) {
    const list = allExpsByComp.get(exp.competition)
    if (list) list.push(exp)
    else allExpsByComp.set(exp.competition, [exp])
  }

  const filteredByComp = new Map<string, RsiExperiment[]>()
  for (const exp of filteredExperiments) {
    const list = filteredByComp.get(exp.competition)
    if (list) list.push(exp)
    else filteredByComp.set(exp.competition, [exp])
  }

  const dockerByComp = new Map<string, LiveDockerContainer[]>()
  if (snapshot.liveDockerAvailable && Array.isArray(snapshot.liveDockerContainers)) {
    for (const c of snapshot.liveDockerContainers) {
      if (!c.competition) continue
      const list = dockerByComp.get(c.competition)
      if (list) list.push(c)
      else dockerByComp.set(c.competition, [c])
    }
  }

  const compMap = new Map<string, RsiCompetition>()
  for (const comp of snapshot.competitions) {
    compMap.set(comp.slug, comp)
  }

  // Synthesize missing competitions if experiments reference a slug not listed in competitions[]
  for (const exp of snapshot.experiments) {
    if (!compMap.has(exp.competition)) {
      const compExps = allExpsByComp.get(exp.competition) || []
      compMap.set(exp.competition, {
        slug: exp.competition,
        title: exp.competition_title || exp.competition,
        metric: exp.metric || '',
        direction: exp.direction,
        open_sota_score: exp.open_sota_score,
        main_best_score: null,
        all_own_best_score: null,
        all_own_best_account: null,
        count: compExps.length,
        submitted_count: compExps.filter(isSubmittedExperiment).length,
        pending_count: compExps.filter(isPendingExperiment).length,
        running_docker_count: (dockerByComp.get(exp.competition) || []).length,
        running_docker_names: (dockerByComp.get(exp.competition) || []).map((c) => c.container_name)
      })
    }
  }

  const activeFilters = hasActiveFilters(filters)
  const groups: CompetitionGroup[] = []

  for (const [slug, comp] of compMap.entries()) {
    const matched = filteredByComp.get(slug) || []
    const allForComp = allExpsByComp.get(slug) || []
    const dockers = dockerByComp.get(slug) || []
    const runningDockerCount = snapshot.liveDockerAvailable
      ? Math.max(comp.running_docker_count ?? 0, dockers.length)
      : 0

    if (activeFilters) {
      if (matched.length === 0) continue
    } else if (allForComp.length === 0 && runningDockerCount === 0 && comp.count === 0) {
      continue
    }

    let latestTs = 0
    const tsSource = matched.length > 0 ? matched : allForComp
    for (const exp of tsSource) {
      if (!exp.timestamp) continue
      const parsed = Date.parse(exp.timestamp)
      if (Number.isFinite(parsed) && parsed > latestTs) {
        latestTs = parsed
      }
    }

    let bestOwnScore: number | null =
      comp.all_own_best_score !== null && comp.all_own_best_score !== undefined
        ? comp.all_own_best_score
        : comp.main_best_score !== null && comp.main_best_score !== undefined
          ? comp.main_best_score
          : null

    if (bestOwnScore === null) {
      for (const exp of allForComp) {
        if (
          typeof exp.public_score === 'number' &&
          isBetterScore(exp.public_score, bestOwnScore, comp.direction)
        ) {
          bestOwnScore = exp.public_score
        }
      }
    }

    const { deltaOpenSota, verdict } = computeCompetitionVerdict(
      bestOwnScore,
      comp.open_sota_score,
      comp.direction,
      comp.pending_count
    )

    groups.push({
      slug,
      competition: comp,
      experiments: matched,
      allExperimentsCount: Math.max(comp.count, allForComp.length),
      runningDockerCount,
      dockerContainers: dockers,
      accountBests: resolveCompetitionAccountBests(comp, allForComp),
      latestTimestampMs: latestTs,
      bestOwnScore,
      deltaOpenSota,
      verdict
    })
  }

  groups.sort((a, b) => {
    // 1. running_docker_count descending (active dockers first)
    if (a.runningDockerCount !== b.runningDockerCount) {
      return b.runningDockerCount - a.runningDockerCount
    }
    // 2. Latest experiment timestamp descending
    if (a.latestTimestampMs !== b.latestTimestampMs) {
      return b.latestTimestampMs - a.latestTimestampMs
    }
    // 3. Total experiment count descending
    if (a.allExperimentsCount !== b.allExperimentsCount) {
      return b.allExperimentsCount - a.allExperimentsCount
    }
    return a.slug.localeCompare(b.slug)
  })

  return groups
}

export function isCompetitionExpanded(
  slug: string,
  index: number,
  totalGroups: number,
  openCompetitions: Record<string, boolean> | undefined,
  filters: UiFilterState = DEFAULT_UI_FILTERS
): boolean {
  if (openCompetitions && Object.prototype.hasOwnProperty.call(openCompetitions, slug)) {
    return Boolean(openCompetitions[slug])
  }
  if (hasActiveFilters(filters) && totalGroups <= 2) {
    return true
  }
  return index === 0
}

export function computeKpiCounts(
  experiments: RsiExperiment[],
  summary: RsiSummary,
  filters: UiFilterState,
  runningDockerCount?: number
): KpiCounts {
  if (!hasActiveFilters(filters)) {
    return {
      total: summary.total,
      submitted: summary.submitted,
      pending: summary.pending,
      beatsOpensota: summary.beats_opensota,
      pureRsiRuns: summary.pure_rsi_runs,
      runningDocker:
        typeof runningDockerCount === 'number'
          ? runningDockerCount
          : typeof summary.running_docker_count === 'number'
            ? summary.running_docker_count
            : 0
    }
  }

  let submitted = 0
  let pending = 0
  let beatsOpensota = 0
  let pureRsiRuns = 0

  for (const exp of experiments) {
    if (isPendingExperiment(exp)) {
      pending += 1
    }
    if (isSubmittedExperiment(exp)) {
      submitted += 1
    }
    if (exp.sota_verdict === 'beat') {
      beatsOpensota += 1
    }
    if (isPureRsiExperiment(exp)) {
      pureRsiRuns += 1
    }
  }

  return {
    total: experiments.length,
    submitted,
    pending,
    beatsOpensota,
    pureRsiRuns,
    runningDocker: typeof runningDockerCount === 'number' ? runningDockerCount : 0
  }
}

export function formatCompactScore(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs === 0) return '0.000'
  if (abs >= 1000) return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '')
  if (abs >= 100) return value.toFixed(2)
  if (abs >= 10) return trimFractionalZeros(value.toFixed(3), 2)
  if (abs >= 0.001) return trimFractionalZeros(value.toFixed(4), 3)
  return trimFractionalZeros(value.toFixed(6), 4)
}

export function formatSignedDelta(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  if (Math.abs(value) < 1e-9) return '0.000'
  const sign = value > 0 ? '+' : '-'
  return `${sign}${formatCompactScore(Math.abs(value))}`
}

function trimFractionalZeros(text: string, minDecimals: number): string {
  const dot = text.indexOf('.')
  if (dot < 0) return text
  let end = text.length
  while (end - dot - 1 > minDecimals && text[end - 1] === '0') {
    end -= 1
  }
  return text.slice(0, end)
}

export const MAX_STATUS_BAR_TOOLTIP_LENGTH = 256

export function truncateStatusBarTooltip(
  raw: string,
  maxLen: number = MAX_STATUS_BAR_TOOLTIP_LENGTH
): string {
  if (raw.length <= maxLen) return raw
  if (maxLen <= 1) return raw.slice(0, Math.max(0, maxLen))
  return `${raw.slice(0, maxLen - 1)}…`
}

export function buildStatusBarSummary(
  snapshot: RsiBoardSnapshot | null,
  mode: StatusBarMode,
  filters: UiFilterState = DEFAULT_UI_FILTERS
): StatusBarSummary {
  if (mode === 'off') {
    return {
      visible: false,
      text: '',
      tone: 'neutral',
      tooltip: ''
    }
  }

  if (!snapshot) {
    if (mode === 'errors-only') {
      return {
        visible: false,
        text: '',
        tone: 'neutral',
        tooltip: ''
      }
    }
    return {
      visible: true,
      text: 'RSI…',
      tone: 'neutral',
      tooltip: 'RSI 实验看板：正在加载只读实验快照…'
    }
  }

  if (snapshot.health.state === 'api_not_ready' && !snapshot.stale) {
    return {
      visible: true,
      text: 'RSI 待上线',
      tone: 'neutral',
      tooltip: truncateStatusBarTooltip(
        snapshot.health.message ||
          'RSI 实验看板：/api/rsi-experiments 尚未部署或未开放只读接口，点击打开面板查看详情'
      )
    }
  }

  if (!snapshot.ok && !snapshot.stale) {
    const label = snapshot.health.state === 'ssh_error' ? 'RSI SSH异常' : 'RSI 接口异常'
    return {
      visible: true,
      text: label,
      tone: 'warning',
      tooltip: truncateStatusBarTooltip(
        `RSI 实验看板异常：${snapshot.error || snapshot.health.message || '请打开面板重试'}`
      )
    }
  }

  const isDegraded = snapshot.stale || snapshot.health.state === 'degraded'
  if (mode === 'errors-only') {
    if (!isDegraded) {
      return {
        visible: false,
        text: '',
        tone: 'neutral',
        tooltip: ''
      }
    }
    return {
      visible: true,
      text: 'RSI 缓存降级',
      tone: 'warning',
      tooltip: truncateStatusBarTooltip(
        `RSI 实验看板降级（展示上次成功缓存）：${snapshot.error || snapshot.health.message || '刷新失败'}`
      )
    }
  }

  const filteredActive = hasActiveFilters(filters)
  const dockerCtx: LiveDockerFilterContext = {
    liveDockerAvailable: snapshot.liveDockerAvailable,
    liveDockerContainers: snapshot.liveDockerContainers
  }
  const filteredRows = filteredActive
    ? filterExperiments(snapshot.experiments, filters, dockerCtx, snapshot.competitions)
    : snapshot.experiments
  const activeRunningDocker = countActiveRunningDocker(snapshot, filters)
  const counts = computeKpiCounts(filteredRows, snapshot.summary, filters, activeRunningDocker)

  const parts =
    counts.runningDocker > 0
      ? [`RSI ${counts.total}`, `${counts.runningDocker}在跑`, `${counts.beatsOpensota}超SOTA`]
      : [`RSI ${counts.total}`, `${counts.submitted}提`, `${counts.beatsOpensota}超SOTA`]
  if (counts.pending > 0) {
    parts.push(`${counts.pending}计分`)
  }
  let text = parts.join(' · ')
  if (filteredActive) {
    text = `${text} (筛)`
  }
  if (isDegraded) {
    text = `${text} ⚠`
  }

  const tooltipLines = [
    `RSI 实验看板${filteredActive ? '（已按当前筛选统计）' : ''}`,
    `总实验 ${counts.total} · 在跑 Docker ${counts.runningDocker} · 已提交 ${counts.submitted} · 计分中 ${counts.pending} · 超 OpenSOTA ${counts.beatsOpensota} · 纯 RSI ${counts.pureRsiRuns}`
  ]
  if (snapshot.liveDockerAvailable && snapshot.liveDockerContainers.length > 0) {
    const names = snapshot.liveDockerContainers
      .slice(0, 4)
      .map((c) => c.container_name)
      .join(', ')
    const suffix = snapshot.liveDockerContainers.length > 4 ? ' …' : ''
    tooltipLines.push(`在跑容器：${names}${suffix}`)
  }
  if (snapshot.connectedVia) {
    tooltipLines.push(`连接路由：${snapshot.connectedVia}`)
  }
  if (isDegraded && (snapshot.error || snapshot.health.message)) {
    tooltipLines.push(`降级提示：${snapshot.error || snapshot.health.message}`)
  }

  return {
    visible: true,
    text,
    tone: isDegraded
      ? 'warning'
      : counts.runningDocker > 0
        ? 'success'
        : counts.beatsOpensota > 0
          ? 'accent'
          : 'neutral',
    tooltip: truncateStatusBarTooltip(tooltipLines.join('\n'))
  }
}
