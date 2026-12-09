import type {
  ExperimentStatusFilter,
  KpiCounts,
  LiveDockerContainer,
  LiveDockerFilterContext,
  RsiBoardSnapshot,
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
  search: ''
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
  return { competition, account, status, search }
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

export function matchesExperimentSearch(exp: RsiExperiment, query: string): boolean {
  const trimmed = query.trim().toLowerCase()
  if (!trimmed) return true
  const tokens = trimmed.split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return true

  const haystack = [
    exp.title,
    exp.method_summary,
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
  dockerCtx?: LiveDockerFilterContext
): RsiExperiment[] {
  const liveAvailable = Boolean(dockerCtx?.liveDockerAvailable)
  const liveContainers = dockerCtx?.liveDockerContainers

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
    if (filters.search && !matchesExperimentSearch(exp, filters.search)) {
      return false
    }
    return true
  })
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
      tooltip:
        snapshot.health.message ||
        'RSI 实验看板：/api/rsi-experiments 尚未部署或未开放只读接口，点击打开面板查看详情'
    }
  }

  if (!snapshot.ok && !snapshot.stale) {
    const label = snapshot.health.state === 'ssh_error' ? 'RSI SSH异常' : 'RSI 接口异常'
    return {
      visible: true,
      text: label,
      tone: 'warning',
      tooltip: `RSI 实验看板异常：${snapshot.error || snapshot.health.message || '请打开面板重试'}`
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
      tooltip: `RSI 实验看板降级（展示上次成功缓存）：${snapshot.error || snapshot.health.message || '刷新失败'}`
    }
  }

  const filteredActive = hasActiveFilters(filters)
  const dockerCtx: LiveDockerFilterContext = {
    liveDockerAvailable: snapshot.liveDockerAvailable,
    liveDockerContainers: snapshot.liveDockerContainers
  }
  const filteredRows = filteredActive
    ? filterExperiments(snapshot.experiments, filters, dockerCtx)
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
    tooltip: tooltipLines.join('\n')
  }
}
