;(function () {
  'use strict'

  const REQUEST_TIMEOUT_MS = 20000
  const FILTER_SYNC_DEBOUNCE_MS = 200
  const PREFS_STORAGE_KEY = 'rsi_board_ui_prefs_v1'
  const PAGE_STEP = 40

  const STATUS_FILTERS = [
    { value: 'all', label: '全部' },
    { value: 'running', label: '仅看在跑' },
    { value: 'submitted', label: '已提交' },
    { value: 'pending', label: '计分中' },
    { value: 'beat', label: '超 SOTA' },
    { value: 'pure_rsi', label: '纯 RSI' }
  ]

  const VALID_STATUS = new Set(STATUS_FILTERS.map((s) => s.value))

  const DEFAULT_FILTERS = {
    competition: 'all',
    account: 'all',
    status: 'all',
    search: ''
  }

  function escapeHtml(val) {
    return String(val == null ? '' : val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  function safeHttpUrl(raw) {
    if (typeof raw !== 'string') return null
    const trimmed = raw.trim()
    if (!/^https?:\/\/[^\s<>"']+$/i.test(trimmed)) return null
    return trimmed
  }

  function loadPrefs(storage) {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null)
    if (!store) return { ...DEFAULT_FILTERS }
    try {
      const raw = store.getItem(PREFS_STORAGE_KEY)
      if (!raw) return { ...DEFAULT_FILTERS }
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_FILTERS }
      return {
        competition: typeof parsed.competition === 'string' && parsed.competition ? parsed.competition : 'all',
        account: typeof parsed.account === 'string' && parsed.account ? parsed.account : 'all',
        status: VALID_STATUS.has(parsed.status) ? parsed.status : 'all',
        search: ''
      }
    } catch {
      return { ...DEFAULT_FILTERS }
    }
  }

  function savePrefs(prefs, storage) {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null)
    if (!store) return
    try {
      store.setItem(
        PREFS_STORAGE_KEY,
        JSON.stringify({
          competition: prefs.competition || 'all',
          account: prefs.account || 'all',
          status: VALID_STATUS.has(prefs.status) ? prefs.status : 'all'
        })
      )
    } catch {
      // ignore storage errors
    }
  }

  function trimFractionalZeros(text, minDecimals) {
    const dot = text.indexOf('.')
    if (dot < 0) return text
    let end = text.length
    while (end - dot - 1 > minDecimals && text[end - 1] === '0') {
      end -= 1
    }
    return text.slice(0, end)
  }

  function formatCompactScore(value) {
    if (value === null || value === undefined || typeof value !== 'number' || !Number.isFinite(value)) {
      return '—'
    }
    const abs = Math.abs(value)
    if (abs === 0) return '0.000'
    if (abs >= 1000) return Number.isInteger(value) ? String(value) : value.toFixed(1).replace(/\.0$/, '')
    if (abs >= 100) return value.toFixed(2)
    if (abs >= 10) return trimFractionalZeros(value.toFixed(3), 2)
    if (abs >= 0.001) return trimFractionalZeros(value.toFixed(4), 3)
    return trimFractionalZeros(value.toFixed(6), 4)
  }

  function formatSignedDelta(value) {
    if (value === null || value === undefined || typeof value !== 'number' || !Number.isFinite(value)) {
      return '—'
    }
    if (Math.abs(value) < 1e-9) return '0.000'
    const sign = value > 0 ? '+' : '-'
    return `${sign}${formatCompactScore(Math.abs(value))}`
  }

  function getVerdictMeta(verdict) {
    switch (verdict) {
      case 'beat':
        return { verdict: 'beat', label: '超 OpenSOTA', shortLabel: '超 SOTA', toneClass: 'is-beat' }
      case 'tied':
        return { verdict: 'tied', label: '持平 OpenSOTA', shortLabel: '持平', toneClass: 'is-tied' }
      case 'behind':
        return { verdict: 'behind', label: '落后 OpenSOTA', shortLabel: '落后', toneClass: 'is-behind' }
      case 'pending':
        return { verdict: 'pending', label: '云端计分中', shortLabel: '计分中', toneClass: 'is-pending' }
      case 'local_only':
      default:
        return { verdict: 'local_only', label: '仅本地 CV', shortLabel: '本地', toneClass: 'is-local' }
    }
  }

  function isPendingExperiment(exp) {
    return String(exp.status || '').toLowerCase() === 'pending' || exp.sota_verdict === 'pending'
  }

  function isPureRsiExperiment(exp) {
    return (
      exp.source_type === 'pure_rsi_container' ||
      Boolean(exp.harness_id) ||
      Boolean(exp.brain_model)
    )
  }

  function isSubmittedExperiment(exp) {
    if (isPendingExperiment(exp)) return true
    if (exp.public_score !== null && exp.public_score !== undefined) return true
    if (exp.private_score !== null && exp.private_score !== undefined) return true
    if (exp.source_type === 'manifest_submission' || Boolean(exp.submission_ref)) return true
    return exp.sota_verdict === 'beat' || exp.sota_verdict === 'tied' || exp.sota_verdict === 'behind'
  }

  function isLiveRunningExperiment(exp, liveDockerContainers, liveDockerAvailable) {
    if (liveDockerAvailable) {
      if (!Array.isArray(liveDockerContainers) || liveDockerContainers.length === 0) {
        return false
      }
      for (let i = 0; i < liveDockerContainers.length; i += 1) {
        const container = liveDockerContainers[i]
        if (!container) continue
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
    return String(exp.status || '').toLowerCase() === 'running'
  }

  function matchesDockerContainerSearch(container, query) {
    const trimmed = String(query || '').trim().toLowerCase()
    if (!trimmed) return true
    const tokens = trimmed.split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return true
    const parts = [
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
    const haystack = parts.filter(Boolean).join(' ').toLowerCase()
    return tokens.every((tok) => haystack.includes(tok))
  }

  function countActiveRunningDocker(snap, filters) {
    if (!snap || !snap.liveDockerAvailable) return 0
    if (!hasActiveFilters(filters)) {
      return Number(snap.runningDockerCount || 0)
    }
    const containers = Array.isArray(snap.liveDockerContainers) ? snap.liveDockerContainers : []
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
    if (filters.competition !== 'all' && Array.isArray(snap.competitions)) {
      const comp = snap.competitions.find((c) => c.slug === filters.competition)
      return comp && typeof comp.running_docker_count === 'number' ? comp.running_docker_count : 0
    }
    return Number(snap.runningDockerCount || 0)
  }

  function hasActiveFilters(filters) {
    return (
      (filters.competition && filters.competition !== 'all') ||
      (filters.account && filters.account !== 'all') ||
      (filters.status && filters.status !== 'all') ||
      Boolean(filters.search && filters.search.trim())
    )
  }

  function matchesSearch(exp, query) {
    const trimmed = String(query || '').trim().toLowerCase()
    if (!trimmed) return true
    const tokens = trimmed.split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return true
    const parts = [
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
      ...(Array.isArray(exp.model_families) ? exp.model_families : []),
      ...(Array.isArray(exp.optimization_tags) ? exp.optimization_tags : [])
    ]
    const haystack = parts.filter(Boolean).join(' ').toLowerCase()
    return tokens.every((tok) => haystack.includes(tok))
  }

  function filterExperiments(experiments, filters, dockerCtx) {
    const list = Array.isArray(experiments) ? experiments : []
    const liveAvailable = Boolean(dockerCtx && dockerCtx.liveDockerAvailable)
    const liveContainers = dockerCtx && dockerCtx.liveDockerContainers
    return list.filter((exp) => {
      if (filters.competition !== 'all' && exp.competition !== filters.competition) return false
      if (filters.account !== 'all' && (exp.account || '') !== filters.account) return false
      if (
        filters.status === 'running' &&
        !isLiveRunningExperiment(exp, liveContainers, liveAvailable)
      ) {
        return false
      }
      if (filters.status === 'submitted' && !isSubmittedExperiment(exp)) return false
      if (filters.status === 'pending' && !isPendingExperiment(exp)) return false
      if (filters.status === 'beat' && exp.sota_verdict !== 'beat') return false
      if (filters.status === 'pure_rsi' && !isPureRsiExperiment(exp)) return false
      if (filters.search && !matchesSearch(exp, filters.search)) return false
      return true
    })
  }

  function computeKpiCounts(filtered, summary, filters, runningDockerCount) {
    if (!hasActiveFilters(filters) && summary) {
      return {
        total: Number(summary.total || 0),
        submitted: Number(summary.submitted || 0),
        pending: Number(summary.pending || 0),
        beatsOpensota: Number(summary.beats_opensota || 0),
        pureRsiRuns: Number(summary.pure_rsi_runs || 0),
        runningDocker:
          typeof runningDockerCount === 'number'
            ? runningDockerCount
            : Number(summary.running_docker_count || 0)
      }
    }
    let submitted = 0
    let pending = 0
    let beatsOpensota = 0
    let pureRsiRuns = 0
    for (let i = 0; i < filtered.length; i += 1) {
      const exp = filtered[i]
      if (isPendingExperiment(exp)) {
        pending += 1
      }
      if (isSubmittedExperiment(exp)) {
        submitted += 1
      }
      if (exp.sota_verdict === 'beat') beatsOpensota += 1
      if (isPureRsiExperiment(exp)) pureRsiRuns += 1
    }
    return {
      total: filtered.length,
      submitted,
      pending,
      beatsOpensota,
      pureRsiRuns,
      runningDocker: typeof runningDockerCount === 'number' ? runningDockerCount : 0
    }
  }

  function formatCompactTime(iso, nowMs) {
    if (!iso) return '—'
    const ts = Date.parse(iso)
    if (!Number.isFinite(ts)) return String(iso).slice(0, 16)
    const diffSec = Math.round((nowMs - ts) / 1000)
    if (diffSec >= -30 && diffSec < 60) return '刚刚'
    if (diffSec >= 60 && diffSec < 3600) return `${Math.floor(diffSec / 60)}m前`
    if (diffSec >= 3600 && diffSec < 86400) return `${Math.floor(diffSec / 3600)}h前`
    const d = new Date(ts)
    const mm = String(d.getMonth() + 1).padStart(2, '0')
    const dd = String(d.getDate()).padStart(2, '0')
    const hh = String(d.getHours()).padStart(2, '0')
    const mi = String(d.getMinutes()).padStart(2, '0')
    return `${mm}-${dd} ${hh}:${mi}`
  }

  function formatFreshness(iso, nowMs) {
    if (!iso) return '未刷新'
    const ts = Date.parse(iso)
    if (!Number.isFinite(ts)) return '已更新'
    const diffSec = Math.max(0, Math.round((nowMs - ts) / 1000))
    if (diffSec < 15) return '刚刚'
    if (diffSec < 60) return `${diffSec}s前`
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m前`
    return `${Math.floor(diffSec / 3600)}h前`
  }

  function shortCompetitionName(exp) {
    const title = exp.competition_title || exp.competition || '未知赛题'
    if (title.length <= 22) return title
    return `${title.slice(0, 21)}…`
  }

  function formatCompetitionOptionLabel(comp) {
    const title = comp.title || comp.slug
    const parts = [`${title} (${comp.count})`]
    const ownBest =
      comp.all_own_best_score !== null && comp.all_own_best_score !== undefined
        ? comp.all_own_best_score
        : comp.main_best_score
    if (ownBest !== null && ownBest !== undefined && comp.open_sota_score !== null && comp.open_sota_score !== undefined) {
      parts.push(`${formatCompactScore(ownBest)} vs OS ${formatCompactScore(comp.open_sota_score)}`)
    } else if (ownBest !== null && ownBest !== undefined) {
      parts.push(`最优 ${formatCompactScore(ownBest)}`)
    } else if (comp.open_sota_score !== null && comp.open_sota_score !== undefined) {
      parts.push(`OS ${formatCompactScore(comp.open_sota_score)}`)
    }
    const runningCount = Number(comp.running_docker_count || 0)
    if (Number.isFinite(runningCount) && runningCount > 0) {
      parts.push(`${runningCount}在跑`)
    }
    return parts.join(' · ')
  }

  function getSourceBadge(exp, liveDockerContainers, liveDockerAvailable) {
    const statusLower = String(exp.status || '').toLowerCase()
    const isPure = isPureRsiExperiment(exp)
    if (isPendingExperiment(exp)) {
      return { text: '计分中', cls: 'is-pending', pulse: true }
    }
    if (isLiveRunningExperiment(exp, liveDockerContainers, liveDockerAvailable)) {
      return { text: isPure ? 'RSI 运行中' : '运行中', cls: 'is-running', pulse: true }
    }
    if (statusLower === 'failed') {
      return { text: isPure ? 'RSI 失败' : '失败', cls: 'is-failed', pulse: false }
    }
    if (isPure) {
      return { text: '纯 RSI', cls: 'is-pure', pulse: false }
    }
    if (
      isSubmittedExperiment(exp) &&
      !(statusLower === 'local' && exp.public_score === null && exp.private_score === null)
    ) {
      return { text: '已提', cls: 'is-submitted', pulse: false }
    }
    return { text: '本地', cls: '', pulse: false }
  }

  function formatDockerStageBadge(container) {
    const stage = container.current_stage ? String(container.current_stage).trim() : ''
    const round =
      container.current_round !== null && container.current_round !== undefined && String(container.current_round).trim()
        ? String(container.current_round).trim()
        : ''
    if (round && stage) {
      const rLabel = /^\d+$/.test(round) ? `R${round}` : round
      return `${rLabel} · ${stage}`
    }
    if (round) {
      return /^\d+$/.test(round) ? `R${round}` : round
    }
    return stage
  }

  function formatDockerModels(container) {
    const brain = container.brain_model ? String(container.brain_model).trim() : ''
    const worker = container.worker_model ? String(container.worker_model).trim() : ''
    if (brain && worker && brain !== worker) return `${brain} / ${worker}`
    return brain || worker || ''
  }

  function isDockerRowSelected(container, filters, activeDockerContainer) {
    if (activeDockerContainer && activeDockerContainer === container.container_name) {
      return true
    }
    const targetComp = container.competition || 'all'
    const targetSearch = container.run_id || ''
    if (targetComp === 'all' && !targetSearch) return false
    return filters.competition === targetComp && filters.search.trim() === targetSearch
  }

  function renderLiveDockerPanel(snap, filters, uiState) {
    const liveAvailable = Boolean(snap.liveDockerAvailable)
    const containers = Array.isArray(snap.liveDockerContainers) ? snap.liveDockerContainers : []
    const runningCount = liveAvailable
      ? Number(
          typeof snap.runningDockerCount === 'number'
            ? snap.runningDockerCount
            : containers.length
        )
      : 0
    const isLive = runningCount > 0
    const collapsed = Boolean(uiState.dockerCollapsed)
    const activeDockerContainer = uiState.activeDockerContainer || null

    const rowsHtml =
      containers.length > 0 && !collapsed
        ? `
          <div class="rsi-docker-list" data-morph-key="live-docker-list">
            ${containers
              .map((c) => {
                const compLabel = c.competition_title || c.competition || '未关联赛题'
                const stageBadge = formatDockerStageBadge(c)
                const modelsText = formatDockerModels(c)
                const uptimeText = c.uptime || c.status_text || ''
                const isSelected = isDockerRowSelected(c, filters, activeDockerContainer)
                const rowTitleParts = [c.container_name]
                if (c.competition_title || c.competition) rowTitleParts.push(c.competition_title || c.competition)
                if (c.run_id) rowTitleParts.push(`run_id: ${c.run_id}`)
                if (c.gpu_slot) rowTitleParts.push(`GPU: ${c.gpu_slot}`)
                if (modelsText) rowTitleParts.push(`模型: ${modelsText}`)
                const rowTitle = `${rowTitleParts.join(' · ')}（点击按该容器筛选）`
                return `
                  <button
                    type="button"
                    class="rsi-docker-row${isSelected ? ' is-active' : ''}"
                    data-action="filter-docker"
                    data-docker-name="${escapeHtml(c.container_name)}"
                    data-docker-comp="${escapeHtml(c.competition || '')}"
                    data-docker-run="${escapeHtml(c.run_id || '')}"
                    data-morph-key="docker:${escapeHtml(c.container_name)}"
                    title="${escapeHtml(rowTitle)}"
                  >
                    <div class="rsi-docker-row-top">
                      <div class="rsi-docker-name-wrap">
                        <span class="rsi-pulse-dot" aria-hidden="true"></span>
                        <span class="rsi-docker-name">${escapeHtml(c.container_name)}</span>
                        ${c.gpu_slot ? `<span class="rsi-docker-gpu">${escapeHtml(c.gpu_slot)}</span>` : ''}
                      </div>
                      ${uptimeText ? `<span class="rsi-docker-uptime">${escapeHtml(uptimeText)}</span>` : ''}
                    </div>
                    <div class="rsi-docker-row-meta">
                      <span class="rsi-docker-comp" title="${escapeHtml(compLabel)}">${escapeHtml(compLabel)}</span>
                      ${stageBadge ? `<span class="rsi-docker-stage" title="${escapeHtml(stageBadge)}">${escapeHtml(stageBadge)}</span>` : ''}
                      ${modelsText ? `<span class="rsi-docker-models" title="${escapeHtml(modelsText)}">${escapeHtml(modelsText)}</span>` : ''}
                    </div>
                  </button>
                `
              })
              .join('')}
          </div>
        `
        : ''

    const rightControlsHtml = isLive
      ? `
        <button
          type="button"
          class="rsi-docker-mini-btn${filters.status === 'running' ? ' is-active' : ''}"
          data-action="set-status"
          data-status="running"
          title="仅查看在跑 Docker 关联实验"
        >仅看在跑</button>
        ${
          containers.length > 0
            ? `<button type="button" class="rsi-docker-mini-btn" data-action="toggle-docker-strip" aria-expanded="${collapsed ? 'false' : 'true'}">${collapsed ? `展开 ${containers.length} ▸` : '收起 ▾'}</button>`
            : ''
        }
      `
      : `<span class="rsi-docker-hint">${liveAvailable ? '当前无运行容器' : '待后端启用容器遥测'}</span>`

    return `
      <section class="rsi-docker-panel${isLive ? ' is-live' : ''}" data-morph-key="live-docker-panel">
        <div class="rsi-docker-bar">
          <div class="rsi-docker-bar-left">
            <span class="rsi-docker-dot${isLive ? ' is-live' : ''}" aria-hidden="true"></span>
            <span class="rsi-docker-label">在跑 Docker: <span class="rsi-docker-count">${runningCount}</span>${containers.length > 0 ? ' · 在跑 RSI Docker 容器' : ''}</span>
          </div>
          <div class="rsi-docker-bar-right">
            ${rightControlsHtml}
          </div>
        </div>
        ${rowsHtml}
      </section>
    `
  }

  function isSyncedToMain(details) {
    if (!details || typeof details !== 'object') return false
    if (details.synced_to_main) return true
    const keys = Object.keys(details)
    for (let i = 0; i < keys.length; i += 1) {
      if (keys[i].startsWith('synced_to_') && Boolean(details[keys[i]])) {
        return true
      }
    }
    return false
  }

  function buildFilterSyncPayload(uiState) {
    return {
      competition: uiState.competition || 'all',
      account: uiState.account || 'all',
      status: VALID_STATUS.has(uiState.status) ? uiState.status : 'all',
      search: String(uiState.search || '').trim()
    }
  }

  function renderDetailDrawer(exp) {
    const details = exp.details || {}
    const flags = []
    if (exp.oof_exists) flags.push('<span class="rsi-flag-chip is-ok">OOF 就绪</span>')
    if (exp.pred_exists) flags.push('<span class="rsi-flag-chip is-ok">Pred 就绪</span>')
    if (exp.is_opensota_derived) flags.push('<span class="rsi-flag-chip is-info">OpenSOTA 衍生</span>')
    if (isSyncedToMain(details)) flags.push('<span class="rsi-flag-chip is-info">已同步主号</span>')
    if (details.failure_reason) flags.push('<span class="rsi-flag-chip is-err">含异常记录</span>')

    const textBlocks = []
    if (exp.method_summary) {
      textBlocks.push(`
        <div class="rsi-detail-block">
          <div class="rsi-detail-label">方法摘要</div>
          <div class="rsi-detail-text">${escapeHtml(exp.method_summary)}</div>
        </div>
      `)
    }
    if (details.description) {
      textBlocks.push(`
        <div class="rsi-detail-block">
          <div class="rsi-detail-label">实验说明</div>
          <div class="rsi-detail-text">${escapeHtml(details.description)}</div>
        </div>
      `)
    }
    if (details.hypothesis) {
      textBlocks.push(`
        <div class="rsi-detail-block">
          <div class="rsi-detail-label">核心假设</div>
          <div class="rsi-detail-text">${escapeHtml(details.hypothesis)}</div>
        </div>
      `)
    }
    if (details.notes_excerpt) {
      textBlocks.push(`
        <div class="rsi-detail-block">
          <div class="rsi-detail-label">备注摘录</div>
          <div class="rsi-detail-text">${escapeHtml(details.notes_excerpt)}</div>
        </div>
      `)
    }

    const failHtml = details.failure_reason
      ? `<div class="rsi-fail-box"><strong>失败/异常原因：</strong>${escapeHtml(details.failure_reason)}</div>`
      : ''

    let weightsHtml = ''
    const weightsObj = details.ensemble_weights && typeof details.ensemble_weights === 'object'
      ? details.ensemble_weights
      : {}
    const weightEntries = Object.entries(weightsObj)
      .filter((entry) => typeof entry[1] === 'number' && Number.isFinite(entry[1]))
      .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]))

    if (weightEntries.length > 0) {
      const maxAbs = Math.max(0.0001, ...weightEntries.map((e) => Math.abs(e[1])))
      const rows = weightEntries
        .map(([k, v]) => {
          const pct = Math.max(4, Math.min(100, Math.round((Math.abs(v) / maxAbs) * 100)))
          return `
            <div class="rsi-weight-row">
              <span class="rsi-weight-key" title="${escapeHtml(k)}">${escapeHtml(k)}</span>
              <div class="rsi-weight-bar-bg"><div class="rsi-weight-bar-fill" style="width:${pct}%"></div></div>
              <span class="rsi-weight-val">${escapeHtml(formatCompactScore(v))}</span>
            </div>
          `
        })
        .join('')
      weightsHtml = `
        <div class="rsi-detail-block">
          <div class="rsi-detail-label">集成权重</div>
          <div class="rsi-weights-list">${rows}</div>
        </div>
      `
    }

    const lineagePairs = []
    if (exp.run_id) lineagePairs.push(['Run ID', exp.run_id])
    if (exp.submission_ref) lineagePairs.push(['Submission Ref', `#${exp.submission_ref}`])
    if (exp.open_sota_score !== null && exp.open_sota_score !== undefined) {
      lineagePairs.push(['OpenSOTA 基准', formatCompactScore(exp.open_sota_score)])
    }
    if (exp.private_score !== null && exp.private_score !== undefined) {
      lineagePairs.push(['Private LB', formatCompactScore(exp.private_score)])
    }
    if (exp.rank !== null && exp.rank !== undefined) {
      const rankText = exp.total_teams ? `#${exp.rank} / ${exp.total_teams}` : `#${exp.rank}`
      lineagePairs.push(['榜单排名', rankText])
    }
    if (exp.metric) {
      lineagePairs.push(['指标方向', `${exp.metric} (${exp.direction === 'minimize' ? '↓越小越优' : '↑越大越优'})`])
    }
    if (exp.cv_scheme) lineagePairs.push(['CV 方案', exp.cv_scheme])
    if (exp.brain_model) lineagePairs.push(['Brain 模型', exp.brain_model])
    if (exp.worker_model) lineagePairs.push(['Worker 模型', exp.worker_model])
    if (exp.harness_id) lineagePairs.push(['Harness ID', exp.harness_id])
    if (details.hardware) lineagePairs.push(['硬件算力', details.hardware])
    if (details.commit_id) lineagePairs.push(['Commit', details.commit_id])

    const lineageHtml = lineagePairs.length
      ? `
        <div class="rsi-lineage-grid">
          ${lineagePairs
            .map(
              ([k, v]) => `
                <div class="rsi-lineage-item">
                  <span class="rsi-lineage-k">${escapeHtml(k)}</span>
                  <span class="rsi-lineage-v" title="${escapeHtml(v)}">${escapeHtml(v)}</span>
                </div>
              `
            )
            .join('')}
        </div>
      `
      : ''

    return `
      <div class="rsi-drawer" data-morph-key="drawer:${escapeHtml(exp.id)}">
        ${flags.length ? `<div class="rsi-flags-row">${flags.join('')}</div>` : ''}
        ${failHtml}
        ${textBlocks.join('')}
        ${weightsHtml}
        ${lineageHtml}
      </div>
    `
  }

  function renderExperimentCard(exp, isOpen, nowMs, dockerCtx) {
    const verdict = getVerdictMeta(exp.sota_verdict)
    const sourceBadge = getSourceBadge(
      exp,
      dockerCtx && dockerCtx.liveDockerContainers,
      Boolean(dockerCtx && dockerCtx.liveDockerAvailable)
    )
    const isMainAcct = exp.account_role === 'main'
    const roleShort = isMainAcct ? '主' : exp.account_role === 'test' ? '测' : '外'
    const acctDisplay = exp.account
      ? `${exp.account} · ${roleShort}`
      : exp.account_label && exp.account_label !== '其他' && exp.account_role !== 'unknown'
        ? exp.account_label
        : '本地'

    const modelList = Array.isArray(exp.model_families) ? exp.model_families : []
    const tagList = Array.isArray(exp.optimization_tags) ? exp.optimization_tags : []
    const combinedTags = [
      ...modelList.map((m) => ({ text: m, kind: 'is-model' })),
      ...tagList.map((t) => ({ text: t, kind: '' }))
    ]
    const shownTags = combinedTags.slice(0, 4)
    const overflowCount = Math.max(0, combinedTags.length - shownTags.length)

    const hasPrivate = exp.private_score !== null && exp.private_score !== undefined
    const hasPublic = exp.public_score !== null && exp.public_score !== undefined
    let lbLabel = 'LB'
    let lbHint = ''
    let lbValue = '未提'
    if (hasPrivate) {
      lbHint = 'Priv'
      lbValue = formatCompactScore(exp.private_score)
    } else if (hasPublic) {
      lbHint = 'Pub'
      lbValue = formatCompactScore(exp.public_score)
    } else if (isPendingExperiment(exp)) {
      lbHint = '云端'
      lbValue = '计分中'
    }

    const deltaDisplay =
      exp.delta_open_sota !== null && exp.delta_open_sota !== undefined
        ? formatSignedDelta(exp.delta_open_sota)
        : verdict.verdict === 'pending'
          ? '计分中'
          : '—'

    return `
      <article class="rsi-card ${verdict.toneClass}" data-morph-key="exp:${escapeHtml(exp.id)}">
        <div class="rsi-card-main">
          <div class="rsi-card-head">
            <div class="rsi-card-head-left">
              <span class="rsi-comp-chip" title="${escapeHtml(exp.competition_title || exp.competition)}">${escapeHtml(shortCompetitionName(exp))}</span>
              <span class="rsi-acct-chip${isMainAcct ? ' is-main' : ''}" title="${escapeHtml(acctDisplay)}">${escapeHtml(acctDisplay)}</span>
            </div>
            <div class="rsi-card-head-right">
              <span class="rsi-time" title="${escapeHtml(exp.timestamp || '')}">${escapeHtml(formatCompactTime(exp.timestamp, nowMs))}</span>
              <span class="rsi-source-pill ${sourceBadge.cls}">
                ${sourceBadge.pulse ? '<span class="rsi-pulse-dot"></span>' : ''}${escapeHtml(sourceBadge.text)}
              </span>
            </div>
          </div>

          <button type="button" class="rsi-card-toggle" data-action="toggle-detail" data-exp-id="${escapeHtml(exp.id)}" aria-expanded="${isOpen ? 'true' : 'false'}">
            <div class="rsi-card-title-wrap">
              <div class="rsi-card-title">${escapeHtml(exp.title || exp.run_id || exp.id)}</div>
              ${exp.method_summary ? `<div class="rsi-card-method" title="${escapeHtml(exp.method_summary)}">${escapeHtml(exp.method_summary)}</div>` : ''}
            </div>
            <span class="rsi-chevron${isOpen ? ' is-open' : ''}" aria-hidden="true">▸</span>
          </button>

          ${
            shownTags.length > 0
              ? `
                <div class="rsi-tags-row">
                  ${shownTags
                    .map(
                      (t) =>
                        `<span class="rsi-tag ${t.kind}" title="${escapeHtml(t.text)}">${escapeHtml(t.text)}</span>`
                    )
                    .join('')}
                  ${overflowCount > 0 ? `<span class="rsi-tag is-more">+${overflowCount}</span>` : ''}
                </div>
              `
              : ''
          }

          <div class="rsi-metrics">
            <div class="rsi-metric-cell">
              <div class="rsi-metric-head">
                <span>CV</span>
                ${exp.cv_scheme ? `<span class="rsi-metric-hint" title="${escapeHtml(exp.cv_scheme)}">${escapeHtml(exp.cv_scheme)}</span>` : ''}
              </div>
              <div class="rsi-metric-val">${escapeHtml(formatCompactScore(exp.cv_score))}</div>
            </div>
            <div class="rsi-metric-cell">
              <div class="rsi-metric-head">
                <span>${lbLabel}</span>
                ${lbHint ? `<span class="rsi-metric-hint">${escapeHtml(lbHint)}</span>` : ''}
              </div>
              <div class="rsi-metric-val">${escapeHtml(lbValue)}</div>
            </div>
            <div class="rsi-metric-cell ${verdict.toneClass}" title="${escapeHtml(verdict.label)}">
              <div class="rsi-metric-head">
                <span>Δ OS</span>
                <span class="rsi-verdict-tag">${escapeHtml(verdict.shortLabel)}</span>
              </div>
              <div class="rsi-metric-val">${escapeHtml(deltaDisplay)}</div>
            </div>
          </div>
        </div>
        ${isOpen ? renderDetailDrawer(exp) : ''}
      </article>
    `
  }

  function renderBoardHtml(snap, uiState, nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now()
    const filters = {
      competition: uiState.competition || 'all',
      account: uiState.account || 'all',
      status: VALID_STATUS.has(uiState.status) ? uiState.status : 'all',
      search: String(uiState.search || '')
    }
    const openDetails = uiState.openDetails || {}
    const visibleLimit = Math.max(PAGE_STEP, Number(uiState.visibleLimit || PAGE_STEP))

    const healthState = (snap.health && snap.health.state) || (snap.ok ? 'ok' : 'api_error')
    const dotClass =
      healthState === 'ok'
        ? ''
        : healthState === 'degraded'
          ? ' is-degraded'
          : healthState === 'api_not_ready'
            ? ' is-not-ready'
            : ' is-error'

    const freshText = snap.connectedVia
      ? `${snap.connectedVia} · ${formatFreshness(snap.fetchedAt, now)}`
      : formatFreshness(snap.fetchedAt, now)

    const safeWeb = safeHttpUrl(snap.webUrl)

    const headerHtml = `
      <header class="rsi-topbar" data-morph-key="topbar">
        <div class="rsi-brand">
          <span class="rsi-dot${dotClass}" aria-hidden="true"></span>
          <h1 class="rsi-title">RSI 实验看板</h1>
          <span class="rsi-fresh-pill" title="${escapeHtml(snap.fetchedAt || '')}">${escapeHtml(freshText)}</span>
        </div>
        <div class="rsi-actions">
          <button type="button" class="rsi-icon-btn" data-action="refresh" title="立即刷新实验快照">
            <svg class="rsi-refresh-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6" />
              <path d="M13.5 2.5v2.7h-2.7" />
            </svg>
            <span>刷新</span>
          </button>
          ${
            safeWeb
              ? `
                <button type="button" class="rsi-icon-btn" data-action="open-web" data-url="${escapeHtml(safeWeb)}" title="在浏览器打开 Web 看板">
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                    <path d="M6.5 3.5H3.5v9h9v-3" />
                    <path d="M9.5 2.5h4v4" />
                    <path d="M13.5 2.5 7.5 8.5" />
                  </svg>
                </button>
              `
              : ''
          }
        </div>
      </header>
    `

    // No cached data & api_not_ready or error
    if (!snap.ok && !snap.stale) {
      const isNotReady = healthState === 'api_not_ready'
      const titleText = isNotReady
        ? '/api/rsi-experiments 尚未上线'
        : healthState === 'ssh_error'
          ? 'SSH 远端连接失败'
          : 'RSI 实验接口暂不可用'
      const descText =
        snap.error ||
        (snap.health && snap.health.message) ||
        (isNotReady
          ? '等待 kaggle_dashboard 部署只读端点后点击重试即可自动接入。'
          : '请检查远端服务状态或 SSH 连通性。')

      return `
        ${headerHtml}
        <section class="rsi-boot" data-morph-key="boot-state">
          <div class="rsi-boot-title">${escapeHtml(titleText)}</div>
          <div class="rsi-boot-sub">${escapeHtml(descText)}</div>
          <div class="rsi-boot-meta" title="${escapeHtml(snap.apiUrl || '')}">${escapeHtml(snap.apiUrl || '')}</div>
          <button type="button" class="rsi-icon-btn is-primary" data-action="refresh">重试连接</button>
        </section>
      `
    }

    const bannerHtml =
      snap.stale || healthState === 'degraded'
        ? `
          <div class="rsi-banner" data-morph-key="status-banner">
            <span class="rsi-banner-text">当前展示上次成功缓存 · ${escapeHtml(snap.error || (snap.health && snap.health.message) || '远端刷新失败')}</span>
            <button type="button" class="rsi-icon-btn" data-action="refresh">重试</button>
          </div>
        `
        : ''

    const dockerCtx = {
      liveDockerAvailable: Boolean(snap.liveDockerAvailable),
      liveDockerContainers: Array.isArray(snap.liveDockerContainers) ? snap.liveDockerContainers : []
    }
    const filtered = filterExperiments(snap.experiments, filters, dockerCtx)
    const activeRunningDocker = countActiveRunningDocker(snap, filters)
    const kpi = computeKpiCounts(filtered, snap.summary, filters, activeRunningDocker)
    const filteredActive = hasActiveFilters(filters)
    const totalRunningDocker = dockerCtx.liveDockerAvailable
      ? Number(
          typeof snap.runningDockerCount === 'number'
            ? snap.runningDockerCount
            : dockerCtx.liveDockerContainers.length
        )
      : 0

    const kpiHtml = `
      <section class="rsi-kpi-grid" data-morph-key="kpi-grid">
        <button type="button" class="rsi-kpi-tile${filters.status === 'all' ? ' is-active' : ''}" data-action="set-status" data-status="all" title="查看全部实验">
          <span class="rsi-kpi-val">${kpi.total}</span>
          <span class="rsi-kpi-lbl">总实验</span>
        </button>
        <button type="button" class="rsi-kpi-tile${filters.status === 'submitted' ? ' is-active' : ''}" data-action="set-status" data-status="submitted" title="筛选已提交实验">
          <span class="rsi-kpi-val is-sub">${kpi.submitted}</span>
          <span class="rsi-kpi-lbl">已提交</span>
        </button>
        <button type="button" class="rsi-kpi-tile${filters.status === 'pending' ? ' is-active' : ''}" data-action="set-status" data-status="pending" title="筛选云端计分中实验">
          <span class="rsi-kpi-val${kpi.pending > 0 ? ' is-pending' : ''}">${kpi.pending}</span>
          <span class="rsi-kpi-lbl">计分中</span>
        </button>
        <button type="button" class="rsi-kpi-tile${filters.status === 'beat' ? ' is-active' : ''}" data-action="set-status" data-status="beat" title="筛选超越 OpenSOTA 实验">
          <span class="rsi-kpi-val${kpi.beatsOpensota > 0 ? ' is-beat' : ''}">${kpi.beatsOpensota}</span>
          <span class="rsi-kpi-lbl">超SOTA</span>
        </button>
        <button type="button" class="rsi-kpi-tile${filters.status === 'pure_rsi' ? ' is-active' : ''}" data-action="set-status" data-status="pure_rsi" title="筛选纯 RSI 容器实验">
          <span class="rsi-kpi-val${kpi.pureRsiRuns > 0 ? ' is-pure' : ''}">${kpi.pureRsiRuns}</span>
          <span class="rsi-kpi-lbl">纯RSI</span>
        </button>
      </section>
    `

    const liveDockerHtml = renderLiveDockerPanel(snap, filters, uiState)

    const competitions = Array.isArray(snap.competitions) ? snap.competitions : []
    const allCompSuffix = totalRunningDocker > 0 ? ` · ${totalRunningDocker}在跑` : ''
    const compOptionsHtml = [
      `<option value="all"${filters.competition === 'all' ? ' selected' : ''}>全部赛题 (${competitions.length} 场 · ${snap.summary ? snap.summary.total : snap.experiments.length} 条${allCompSuffix})</option>`,
      ...competitions.map((comp) => {
        const selected = filters.competition === comp.slug ? ' selected' : ''
        return `<option value="${escapeHtml(comp.slug)}"${selected}>${escapeHtml(formatCompetitionOptionLabel(comp))}</option>`
      })
    ].join('')

    const accounts = Array.isArray(snap.accounts) ? snap.accounts : []
    const accountPillsHtml = [
      `<button type="button" class="rsi-pill${filters.account === 'all' ? ' is-active' : ''}" data-action="set-account" data-account="all" data-morph-key="acct:all">全部账号</button>`,
      ...accounts.map((acc) => {
        const isMain = acc.role === 'main'
        const active = filters.account === acc.username ? ' is-active' : ''
        const mainCls = isMain ? ' is-main' : ''
        const roleShort = isMain ? '主' : '测'
        return `
          <button type="button" class="rsi-pill${mainCls}${active}" data-action="set-account" data-account="${escapeHtml(acc.username)}" data-morph-key="acct:${escapeHtml(acc.username)}" title="${escapeHtml(`${acc.username} (${acc.label}) · ${acc.count} 条`)}">
            <span class="rsi-pill-role${mainCls}">${roleShort}</span>
            <span>${escapeHtml(acc.username)}</span>
            <span class="rsi-pill-count">${acc.count}</span>
          </button>
        `
      })
    ].join('')

    const statusPillsHtml = STATUS_FILTERS.map((s) => {
      const active = filters.status === s.value ? ' is-active' : ''
      const isLiveRunningPill = s.value === 'running' && totalRunningDocker > 0
      const extraCls = isLiveRunningPill ? ' is-live-running' : ''
      const content = isLiveRunningPill
        ? `<span class="rsi-pulse-dot" aria-hidden="true"></span><span>${s.label}</span><span class="rsi-pill-count">${totalRunningDocker}</span>`
        : s.label
      return `<button type="button" class="rsi-pill${extraCls}${active}" data-action="set-status" data-status="${s.value}" data-morph-key="st:${s.value}">${content}</button>`
    }).join('')

    const filtersHtml = `
      <section class="rsi-filters" data-morph-key="filters-bar">
        <select class="rsi-select" data-filter="competition" aria-label="按赛题筛选">
          ${compOptionsHtml}
        </select>
        ${accounts.length > 0 ? `<div class="rsi-pill-row" data-morph-key="account-pills">${accountPillsHtml}</div>` : ''}
        <div class="rsi-pill-row" data-morph-key="status-pills">${statusPillsHtml}</div>
        <div class="rsi-search-row">
          <div class="rsi-search-wrap">
            <input
              type="text"
              class="rsi-search-input"
              data-role="search"
              value="${escapeHtml(filters.search)}"
              placeholder="搜标题 / 方法 / run_id / 模型 / 标签…"
              aria-label="关键词搜索"
            />
            ${filters.search ? '<button type="button" class="rsi-search-clear" data-action="clear-search" title="清空关键词">×</button>' : ''}
          </div>
          <div class="rsi-match-meta tabular">
            <span>命中 ${filtered.length} / ${snap.experiments.length}</span>
            ${filteredActive ? '<button type="button" class="rsi-reset-btn" data-action="reset-filters">重置</button>' : ''}
          </div>
        </div>
      </section>
    `

    const slice = filtered.slice(0, visibleLimit)
    const remaining = Math.max(0, filtered.length - slice.length)
    const listHtml =
      slice.length > 0
        ? `
          <main class="rsi-list" data-morph-key="exp-list">
            ${slice.map((exp) => renderExperimentCard(exp, Boolean(openDetails[exp.id]), now, dockerCtx)).join('')}
          </main>
        `
        : `
          <div class="rsi-empty" data-morph-key="empty-state">
            <div>当前筛选条件下暂无匹配实验</div>
            ${filteredActive ? '<button type="button" class="rsi-icon-btn is-primary" data-action="reset-filters">清空筛选条件</button>' : ''}
          </div>
        `

    const moreHtml =
      remaining > 0 || visibleLimit > PAGE_STEP
        ? `
          <div class="rsi-more-row" data-morph-key="pagination">
            ${remaining > 0 ? `<button type="button" class="rsi-icon-btn is-primary" data-action="load-more">显示更多（剩余 ${remaining} 条）</button>` : ''}
            ${visibleLimit > PAGE_STEP ? '<button type="button" class="rsi-icon-btn" data-action="collapse-list">收起列表</button>' : ''}
          </div>
        `
        : ''

    const budgetInfo = snap.budget || { bytes: 0, maxBytes: 196 * 1024, truncated: false, returnedCount: snap.experiments.length, totalCount: snap.experiments.length }
    const kibText = `${(Number(budgetInfo.bytes || 0) / 1024).toFixed(1)} KiB`
    const src = snap.sources || {}
    const footerHtml = `
      <footer class="rsi-footer tabular" data-morph-key="footer">
        <span>快照 ${kibText}${budgetInfo.truncated ? `（裁剪 ${budgetInfo.returnedCount}/${budgetInfo.totalCount}）` : ''}</span>
        <span>Manifest ${src.manifest_rows || 0} · Ledger ${src.ledger_rows || 0} · Runs ${src.runs_scanned || 0}</span>
      </footer>
    `

    return `${headerHtml}${bannerHtml}${kpiHtml}${liveDockerHtml}${filtersHtml}${listHtml}${moreHtml}${footerHtml}`
  }

  // ===== Keyed DOM Morphing (focus-safe & scroll-safe) =====

  function getNodeKey(node) {
    if (!node || node.nodeType !== 1) return null
    return node.getAttribute('data-morph-key') || null
  }

  function isFocusedFormControl(el) {
    if (typeof document === 'undefined') return false
    return (
      document.activeElement === el &&
      (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')
    )
  }

  function syncAttributes(existing, next) {
    const keepFocused = isFocusedFormControl(existing)
    const nextAttrs = next.attributes
    const existingAttrs = existing.attributes

    for (let i = existingAttrs.length - 1; i >= 0; i -= 1) {
      const name = existingAttrs[i].name
      if (keepFocused && name === 'value') continue
      if (!next.hasAttribute(name)) {
        existing.removeAttribute(name)
      }
    }

    for (let i = 0; i < nextAttrs.length; i += 1) {
      const attr = nextAttrs[i]
      if (keepFocused && attr.name === 'value') continue
      if (existing.getAttribute(attr.name) !== attr.value) {
        existing.setAttribute(attr.name, attr.value)
      }
    }

    if (!keepFocused) {
      if (existing.tagName === 'INPUT' || existing.tagName === 'TEXTAREA') {
        const nextVal = next.getAttribute('value') || ''
        if (existing.value !== nextVal) existing.value = nextVal
      } else if (existing.tagName === 'SELECT') {
        const selectedOpt = next.querySelector('option[selected]')
        if (selectedOpt && existing.value !== selectedOpt.value) {
          existing.value = selectedOpt.value
        }
      }
    }
  }

  function morphElement(existing, next) {
    if (existing.tagName === 'SVG' || existing.namespaceURI === 'http://www.w3.org/2000/svg') {
      if (existing.outerHTML !== next.outerHTML) {
        existing.replaceWith(next.cloneNode(true))
      }
      return
    }
    syncAttributes(existing, next)
    if (existing.tagName === 'SELECT' && isFocusedFormControl(existing)) {
      return
    }
    morphChildren(existing, next)
  }

  function morphChildren(parent, nextParent) {
    const nextNodes = Array.from(nextParent.childNodes)
    const keyedExisting = new Map()
    for (let i = 0; i < parent.childNodes.length; i += 1) {
      const child = parent.childNodes[i]
      const key = getNodeKey(child)
      if (key) keyedExisting.set(key, child)
    }

    let cursor = parent.firstChild
    for (let i = 0; i < nextNodes.length; i += 1) {
      const nextNode = nextNodes[i]
      const nextKey = getNodeKey(nextNode)
      let matched = null

      if (nextKey && keyedExisting.has(nextKey)) {
        matched = keyedExisting.get(nextKey)
      } else if (
        cursor &&
        !getNodeKey(cursor) &&
        cursor.nodeType === nextNode.nodeType &&
        (cursor.nodeType !== 1 || cursor.tagName === nextNode.tagName)
      ) {
        matched = cursor
      }

      if (matched) {
        if (matched !== cursor) {
          parent.insertBefore(matched, cursor)
        } else {
          cursor = cursor.nextSibling
        }
        if (matched.nodeType === 1) {
          morphElement(matched, nextNode)
        } else if (matched.textContent !== nextNode.textContent) {
          matched.textContent = nextNode.textContent
        }
      } else {
        const clone = nextNode.cloneNode(true)
        parent.insertBefore(clone, cursor)
      }
    }

    while (cursor) {
      const toRemove = cursor
      cursor = cursor.nextSibling
      parent.removeChild(toRemove)
    }
  }

  function morphHtml(root, html) {
    const tpl = document.createElement('template')
    tpl.innerHTML = html
    morphChildren(root, tpl.content)
  }

  // ===== Browser Runtime Controller =====

  function startBrowserApp() {
    const root = document.getElementById('app')
    if (!root) return

    const initialPrefs = loadPrefs()
    const state = {
      snapshot: null,
      loading: false,
      error: null,
      competition: initialPrefs.competition,
      account: initialPrefs.account,
      status: initialPrefs.status,
      search: '',
      visibleLimit: PAGE_STEP,
      openDetails: Object.create(null),
      dockerCollapsed: false,
      activeDockerContainer: null,
      filterSyncTimer: null,
      hasSyncedInitialFilters: false,
      lastSyncedFilterJson: '',
      watchdogTimer: null
    }

    function persistPrefs() {
      savePrefs({
        competition: state.competition,
        account: state.account,
        status: state.status
      })
    }

    function pushFiltersNow(force) {
      if (!window.orca || !window.orca.plugin || typeof window.orca.plugin.request !== 'function') {
        return
      }
      const payload = buildFilterSyncPayload(state)
      const json = JSON.stringify(payload)
      if (!force && json === state.lastSyncedFilterJson) return
      state.lastSyncedFilterJson = json
      void window.orca.plugin
        .request('rsi.setFilters', payload, { timeoutMs: 5000 })
        .catch(() => {})
    }

    function syncFiltersToWorker(immediate, force) {
      if (state.filterSyncTimer) {
        clearTimeout(state.filterSyncTimer)
        state.filterSyncTimer = null
      }
      if (immediate) {
        pushFiltersNow(Boolean(force))
        return
      }
      state.filterSyncTimer = setTimeout(() => {
        state.filterSyncTimer = null
        pushFiltersNow(false)
      }, FILTER_SYNC_DEBOUNCE_MS)
    }

    function syncLoadingUi() {
      const btn = root.querySelector('button[data-action="refresh"]')
      if (!btn) return
      btn.disabled = Boolean(state.loading)
      const icon = btn.querySelector('.rsi-refresh-icon')
      if (icon) icon.classList.toggle('icon-spin', Boolean(state.loading))
    }

    function render() {
      if (!state.snapshot) {
        if (state.error) {
          morphHtml(
            root,
            `
            <div class="rsi-boot" data-morph-key="boot-error">
              <div class="rsi-boot-title">RSI 实验看板连接失败</div>
              <div class="rsi-boot-sub">${escapeHtml(state.error)}</div>
              <button type="button" class="rsi-icon-btn is-primary" data-action="refresh">重试连接</button>
            </div>
            `
          )
        }
        syncLoadingUi()
        return
      }
      morphHtml(root, renderBoardHtml(state.snapshot, state, Date.now()))
      syncLoadingUi()
    }

    function openExternalUrl(rawUrl) {
      const url = safeHttpUrl(rawUrl)
      if (!url) return
      if (window.orca && window.orca.shell && typeof window.orca.shell.openExternal === 'function') {
        void window.orca.shell.openExternal(url).catch(() => {})
      } else {
        window.open(url, '_blank', 'noopener,noreferrer')
      }
    }

    function clearWatchdog() {
      if (state.watchdogTimer) {
        clearTimeout(state.watchdogTimer)
        state.watchdogTimer = null
      }
    }

    function scheduleWatchdog(intervalSec) {
      clearWatchdog()
      const sec = Number(intervalSec)
      if (!Number.isFinite(sec) || sec <= 0) return
      const ms = Math.max(20000, Math.round(sec * 1000) + 10000)
      state.watchdogTimer = setTimeout(() => {
        if (document.visibilityState !== 'hidden') {
          void fetchSnapshot(false)
        }
      }, ms)
    }

    async function fetchSnapshot(force) {
      if (!window.orca || !window.orca.plugin || typeof window.orca.plugin.request !== 'function') {
        state.error = '未检测到 Orca 插件运行环境'
        render()
        return
      }
      state.loading = true
      syncLoadingUi()
      try {
        const snap = await window.orca.plugin.request(
          'rsi.snapshot',
          { force: Boolean(force) },
          { timeoutMs: REQUEST_TIMEOUT_MS }
        )
        if (snap && typeof snap === 'object') {
          state.snapshot = snap
          state.error = snap.ok ? null : snap.error || (snap.health && snap.health.message) || null
          if (document.visibilityState !== 'hidden') {
            scheduleWatchdog(snap.refreshIntervalSec)
          }
          if (!state.hasSyncedInitialFilters) {
            state.hasSyncedInitialFilters = true
            syncFiltersToWorker(true, true)
          }
        }
      } catch (err) {
        state.error = err instanceof Error ? err.message : String(err)
      } finally {
        state.loading = false
        render()
      }
    }

    root.addEventListener('click', (ev) => {
      const target = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null
      if (!target) return
      const action = target.getAttribute('data-action')
      if (action === 'refresh') {
        void fetchSnapshot(true)
        return
      }
      if (action === 'open-web') {
        openExternalUrl(target.getAttribute('data-url'))
        return
      }
      if (action === 'set-status') {
        const nextStatus = target.getAttribute('data-status') || 'all'
        if (VALID_STATUS.has(nextStatus)) {
          state.status = state.status === nextStatus && nextStatus !== 'all' ? 'all' : nextStatus
          state.activeDockerContainer = null
          state.visibleLimit = PAGE_STEP
          persistPrefs()
          render()
          syncFiltersToWorker(true)
        }
        return
      }
      if (action === 'toggle-docker-strip') {
        state.dockerCollapsed = !state.dockerCollapsed
        render()
        return
      }
      if (action === 'filter-docker') {
        const dockerName = target.getAttribute('data-docker-name') || ''
        const dockerComp = target.getAttribute('data-docker-comp') || ''
        const dockerRun = target.getAttribute('data-docker-run') || ''
        const targetComp = dockerComp || 'all'
        const targetSearch = dockerRun || (targetComp === 'all' ? dockerName : '')
        const isAlreadySelected =
          (state.activeDockerContainer && state.activeDockerContainer === dockerName) ||
          ((targetComp !== 'all' || targetSearch !== '') &&
            state.competition === targetComp &&
            state.search.trim() === targetSearch)

        if (isAlreadySelected) {
          state.competition = 'all'
          state.search = ''
          state.activeDockerContainer = null
        } else {
          state.competition = targetComp
          state.search = targetSearch
          state.account = 'all'
          state.status = 'all'
          state.activeDockerContainer = dockerName || null
        }
        state.visibleLimit = PAGE_STEP
        persistPrefs()
        render()
        syncFiltersToWorker(true)
        return
      }
      if (action === 'set-account') {
        const nextAcct = target.getAttribute('data-account') || 'all'
        state.account = state.account === nextAcct && nextAcct !== 'all' ? 'all' : nextAcct
        state.activeDockerContainer = null
        state.visibleLimit = PAGE_STEP
        persistPrefs()
        render()
        syncFiltersToWorker(true)
        return
      }
      if (action === 'clear-search') {
        state.search = ''
        state.activeDockerContainer = null
        state.visibleLimit = PAGE_STEP
        render()
        syncFiltersToWorker(true)
        return
      }
      if (action === 'reset-filters') {
        state.competition = 'all'
        state.account = 'all'
        state.status = 'all'
        state.search = ''
        state.activeDockerContainer = null
        state.visibleLimit = PAGE_STEP
        persistPrefs()
        render()
        syncFiltersToWorker(true)
        return
      }
      if (action === 'toggle-detail') {
        const id = target.getAttribute('data-exp-id')
        if (id) {
          state.openDetails[id] = !state.openDetails[id]
          render()
        }
        return
      }
      if (action === 'load-more') {
        state.visibleLimit += PAGE_STEP
        render()
        return
      }
      if (action === 'collapse-list') {
        state.visibleLimit = PAGE_STEP
        render()
      }
    })

    root.addEventListener('change', (ev) => {
      const el = ev.target
      if (!el || !el.getAttribute) return
      if (el.getAttribute('data-filter') === 'competition') {
        state.competition = el.value || 'all'
        state.activeDockerContainer = null
        state.visibleLimit = PAGE_STEP
        persistPrefs()
        render()
        syncFiltersToWorker(true)
      }
    })

    root.addEventListener('input', (ev) => {
      const el = ev.target
      if (!el || !el.getAttribute) return
      if (el.getAttribute('data-role') === 'search') {
        state.search = el.value || ''
        state.activeDockerContainer = null
        state.visibleLimit = PAGE_STEP
        render()
        syncFiltersToWorker(false)
      }
    })

    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        clearWatchdog()
      } else {
        void fetchSnapshot(false)
      }
    })

    if (window.orca && window.orca.plugin && typeof window.orca.plugin.on === 'function') {
      window.orca.plugin.on('rsi.updated', (snap) => {
        if (!snap || typeof snap !== 'object') return
        state.snapshot = snap
        state.error = snap.ok ? null : snap.error || (snap.health && snap.health.message) || null
        if (document.visibilityState !== 'hidden') {
          scheduleWatchdog(snap.refreshIntervalSec)
        }
        if (!state.hasSyncedInitialFilters) {
          state.hasSyncedInitialFilters = true
          syncFiltersToWorker(true, true)
        }
        render()
      })
    }

    if (window.orca && typeof window.orca.on === 'function') {
      window.orca.on('theme', () => {
        // Orca CSS variables & html.dark update automatically
      })
    }

    void fetchSnapshot(false)
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      PREFS_STORAGE_KEY,
      DEFAULT_FILTERS,
      PAGE_STEP,
      escapeHtml,
      safeHttpUrl,
      loadPrefs,
      savePrefs,
      formatCompactScore,
      formatSignedDelta,
      getVerdictMeta,
      isLiveRunningExperiment,
      countActiveRunningDocker,
      filterExperiments,
      computeKpiCounts,
      buildFilterSyncPayload,
      renderBoardHtml
    }
  } else if (typeof document !== 'undefined') {
    startBrowserApp()
  }
})()
