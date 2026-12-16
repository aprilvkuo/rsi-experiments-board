export type StatusBarMode = 'summary' | 'errors-only' | 'off'

export type StatusBarTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger'

export type MetricDirection = 'maximize' | 'minimize'

export type SotaVerdict = 'beat' | 'tied' | 'behind' | 'pending' | 'local_only'

export type ExperimentStatusFilter =
  | 'all'
  | 'running'
  | 'submitted'
  | 'pending'
  | 'beat_sota'

export type ExperimentSourceFilter =
  | 'all'
  | 'pure_rsi_container'
  | 'manifest_submission'
  | 'local_experiment'

export type CompetitionLifecycleFilter = 'all' | 'active' | 'expired'

export type BoardViewMode = 'grouped' | 'timeline'

export type SnapshotHealthState = 'ok' | 'degraded' | 'api_not_ready' | 'api_error' | 'ssh_error'

export interface PluginSettings {
  sshHost: string
  apiUrl: string
  refreshIntervalSec: number
  defaultOwnOnly: boolean
  webUrl: string
  sshTimeoutSec: number
  limit: number
  statusBarMode: StatusBarMode
}

export interface SshRoute {
  jumpHost?: string
  target: string
  display: string
}

export interface RsiSources {
  manifest_rows: number
  ledger_rows: number
  ledger_parse_warnings: number
  runs_scanned: number
  db_available: boolean
}

export interface RsiAccount {
  username: string
  role: string
  label: string
  count: number
}

export interface LiveDockerContainer {
  container_name: string
  image: string | null
  status_text: string | null
  uptime: string | null
  competition: string | null
  competition_title: string | null
  run_id: string | null
  gpu_slot: string | null
  brain_model: string | null
  worker_model: string | null
  harness_id: string | null
  current_stage: string | null
  current_round: number | string | null
}

export interface LiveDockerFilterContext {
  liveDockerAvailable?: boolean
  liveDockerContainers?: LiveDockerContainer[]
}

export interface CompetitionZhSummary {
  overview?: string | null
  key_routes?: string[] | null
  next_focus?: string | null
}

export interface CompetitionAccountBest {
  account: string
  account_role?: string | null
  account_label?: string | null
  best_public_score?: number | null
  best_private_score?: number | null
  best_cv_score?: number | null
  public_rank?: number | null
  private_rank?: number | null
  submitted_count?: number
  total_count?: number
}

export interface ExperimentZhSummary {
  headline?: string | null
  method?: string | null
  takeaway?: string | null
}

export interface RsiCompetition {
  slug: string
  title: string
  metric: string
  direction: MetricDirection
  open_sota_score: number | null
  main_best_score: number | null
  all_own_best_score: number | null
  all_own_best_account: string | null
  count: number
  submitted_count: number
  pending_count: number
  running_docker_count?: number
  running_docker_names?: string[]
  zh_summary?: CompetitionZhSummary | null
  account_bests?: CompetitionAccountBest[]
  deadline?: string | null
  competition_status?: 'active' | 'closed' | 'unknown' | string | null
  is_expired?: boolean | null
  team_count?: number | null
  awards_medals?: boolean | null
  has_private_lb?: boolean | null
  main_best_private_score?: number | null
  main_best_private_rank?: number | null
  main_best_public_rank?: number | null
  all_own_best_private_score?: number | null
  all_own_best_private_account?: string | null
  all_own_best_private_rank?: number | null
}

export interface RsiSummary {
  total: number
  submitted: number
  pending: number
  local_only: number
  beats_opensota: number
  pure_rsi_runs: number
  running_docker_count?: number
  by_account: Record<string, number>
  by_source: Record<string, number>
}

export interface RsiExperimentDetails {
  description?: string | null
  notes_excerpt?: string | null
  hypothesis?: string | null
  failure_reason?: string | null
  ensemble_weights?: Record<string, number>
  hardware?: string | null
  commit_id?: string | null
  synced_to_main?: boolean
}

export interface RsiExperiment {
  id: string
  timestamp: string | null
  competition: string
  competition_title: string
  metric: string | null
  direction: MetricDirection
  account: string | null
  account_role: string
  account_label: string
  source_type: string
  run_id: string | null
  submission_ref: string | null
  title: string
  method_summary: string | null
  model_families: string[]
  optimization_tags: string[]
  cv_score: number | null
  cv_scheme: string | null
  public_score: number | null
  private_score: number | null
  open_sota_score: number | null
  delta_open_sota: number | null
  sota_verdict: SotaVerdict
  rank: number | null
  public_rank?: number | null
  private_rank?: number | null
  total_teams: number | null
  status: string
  is_opensota_derived: boolean
  oof_exists: boolean
  pred_exists: boolean
  brain_model: string | null
  worker_model: string | null
  harness_id: string | null
  zh_summary?: ExperimentZhSummary | null
  details: RsiExperimentDetails
}

export interface RsiSnapshotHealth {
  state: SnapshotHealthState
  httpStatus: number | null
  message: string | null
}

export interface RsiPayloadBudget {
  bytes: number
  maxBytes: number
  truncated: boolean
  returnedCount: number
  totalCount: number
}

export interface RsiBoardSnapshot {
  ok: boolean
  stale: boolean
  schemaVersion: number
  generatedAt: string | null
  fetchedAt: string
  connectedVia: string | null
  apiUrl: string
  webUrl: string
  ownOnly: boolean
  limit: number
  refreshIntervalSec: number
  health: RsiSnapshotHealth
  error: string | null
  sources: RsiSources
  accounts: RsiAccount[]
  competitions: RsiCompetition[]
  summary: RsiSummary
  liveDockerAvailable: boolean
  runningDockerCount: number
  liveDockerContainers: LiveDockerContainer[]
  experiments: RsiExperiment[]
  budget: RsiPayloadBudget
}

export interface UiFilterState {
  competition: string
  account: string
  status: ExperimentStatusFilter
  source: ExperimentSourceFilter
  lifecycle: CompetitionLifecycleFilter
  search: string
  viewMode: BoardViewMode
}

export interface CompetitionGroup {
  slug: string
  competition: RsiCompetition
  experiments: RsiExperiment[]
  allExperimentsCount: number
  runningDockerCount: number
  dockerContainers: LiveDockerContainer[]
  accountBests: CompetitionAccountBest[]
  latestTimestampMs: number
  bestOwnScore: number | null
  bestOwnPrivateScore: number | null
  bestOwnPrivateAccount: string | null
  bestOwnPrivateRank: number | null
  bestOwnPublicRank: number | null
  hasPrivateLb: boolean
  isExpired: boolean
  deltaOpenSota: number | null
  verdict: SotaVerdict
}

export interface CompetitionGroupPartition {
  active: CompetitionGroup[]
  expired: CompetitionGroup[]
}

export interface KpiCounts {
  total: number
  submitted: number
  pending: number
  beatsOpensota: number
  pureRsiRuns: number
  runningDocker: number
}

export interface VerdictDisplayMeta {
  verdict: SotaVerdict
  label: string
  shortLabel: string
  toneClass: 'is-beat' | 'is-tied' | 'is-behind' | 'is-pending' | 'is-local'
}

export interface StatusBarSummary {
  visible: boolean
  text: string
  tone: StatusBarTone
  tooltip: string
}
