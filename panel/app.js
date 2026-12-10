;(function () {
  'use strict'

  const REQUEST_TIMEOUT_MS = 45000
  const FILTER_SYNC_DEBOUNCE_MS = 200
  const PREFS_STORAGE_KEY = 'rsi_board_ui_prefs_v1'
  const SNAPSHOT_STORAGE_KEY = 'rsi_board_snapshot_cache_v1'
  const SNAPSHOT_STORAGE_VERSION = 1
  const MAX_CACHED_SNAPSHOT_CHARS = 260000
  const PAGE_STEP = 40
  const COMP_PAGE_STEP = 12

  const STATUS_FILTERS = [
    { value: 'all', label: '全部' },
    { value: 'running', label: '仅在跑' },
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
    search: '',
    viewMode: 'grouped'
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

  function normalizeViewMode(raw) {
    return raw === 'timeline' ? 'timeline' : 'grouped'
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
        search: '',
        viewMode: normalizeViewMode(parsed.viewMode)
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
          status: VALID_STATUS.has(prefs.status) ? prefs.status : 'all',
          viewMode: normalizeViewMode(prefs.viewMode)
        })
      )
    } catch {
      // ignore storage errors
    }
  }

  function loadCachedSnapshot(storage) {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null)
    if (!store) return null
    try {
      const raw = store.getItem(SNAPSHOT_STORAGE_KEY)
      if (!raw || raw.length > MAX_CACHED_SNAPSHOT_CHARS) return null
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || parsed.version !== SNAPSHOT_STORAGE_VERSION) {
        return null
      }
      const snap = parsed.snapshot
      if (
        !snap ||
        typeof snap !== 'object' ||
        !Array.isArray(snap.experiments) ||
        !snap.summary ||
        typeof snap.summary !== 'object' ||
        !snap.health ||
        typeof snap.health !== 'object'
      ) {
        return null
      }
      return snap
    } catch {
      return null
    }
  }

  function saveCachedSnapshot(snapshot, storage) {
    const store = storage || (typeof localStorage !== 'undefined' ? localStorage : null)
    if (!store || !snapshot || typeof snapshot !== 'object') return false
    if (!snapshot.ok || !Array.isArray(snapshot.experiments)) return false
    try {
      const serialized = JSON.stringify({
        version: SNAPSHOT_STORAGE_VERSION,
        savedAt: Date.now(),
        snapshot
      })
      if (serialized.length > MAX_CACHED_SNAPSHOT_CHARS) return false
      store.setItem(SNAPSHOT_STORAGE_KEY, serialized)
      return true
    } catch {
      // ignore storage quota / serialization errors
      return false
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

  function countActiveFilterDimensions(filters) {
    let n = 0
    if (filters.competition && filters.competition !== 'all') n += 1
    if (filters.account && filters.account !== 'all') n += 1
    if (filters.status && filters.status !== 'all') n += 1
    if (filters.search && filters.search.trim()) n += 1
    return n
  }

  function matchesSearch(exp, query, compZhSummary) {
    const trimmed = String(query || '').trim().toLowerCase()
    if (!trimmed) return true
    const tokens = trimmed.split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return true
    const expZh = exp.zh_summary || null
    const compZh = compZhSummary || null
    const parts = [
      exp.title,
      exp.method_summary,
      expZh && expZh.headline,
      expZh && expZh.method,
      expZh && expZh.takeaway,
      compZh && compZh.overview,
      ...(compZh && Array.isArray(compZh.key_routes) ? compZh.key_routes : []),
      compZh && compZh.next_focus,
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

  function filterExperiments(experiments, filters, dockerCtx, competitions) {
    const list = Array.isArray(experiments) ? experiments : []
    const liveAvailable = Boolean(dockerCtx && dockerCtx.liveDockerAvailable)
    const liveContainers = dockerCtx && dockerCtx.liveDockerContainers
    const compZhMap = new Map()
    if (Array.isArray(competitions)) {
      for (let i = 0; i < competitions.length; i += 1) {
        const comp = competitions[i]
        if (comp && comp.slug && comp.zh_summary) {
          compZhMap.set(comp.slug, comp.zh_summary)
        }
      }
    }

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
      if (filters.search && !matchesSearch(exp, filters.search, compZhMap.get(exp.competition))) {
        return false
      }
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

  function isBetterScore(candidate, current, direction) {
    if (typeof candidate !== 'number' || !Number.isFinite(candidate)) return false
    if (current === null || current === undefined || typeof current !== 'number' || !Number.isFinite(current)) {
      return true
    }
    return direction === 'minimize' ? candidate < current : candidate > current
  }

  function compareScoreBetter(a, b, direction) {
    const aValid = typeof a === 'number' && Number.isFinite(a)
    const bValid = typeof b === 'number' && Number.isFinite(b)
    if (aValid && !bValid) return -1
    if (!aValid && bValid) return 1
    if (!aValid && !bValid) return 0
    if (a === b) return 0
    return direction === 'minimize' ? a - b : b - a
  }

  function sortAccountBests(items, direction) {
    return [...items].sort((a, b) => {
      const aMain = a.account_role === 'main' ? 1 : 0
      const bMain = b.account_role === 'main' ? 1 : 0
      if (aMain !== bMain) return bMain - aMain

      const pubCmp = compareScoreBetter(a.best_public_score, b.best_public_score, direction)
      if (pubCmp !== 0) return pubCmp

      const cvCmp = compareScoreBetter(a.best_cv_score, b.best_cv_score, direction)
      if (cvCmp !== 0) return cvCmp

      const subDiff = Number(b.submitted_count || 0) - Number(a.submitted_count || 0)
      if (subDiff !== 0) return subDiff

      const totDiff = Number(b.total_count || 0) - Number(a.total_count || 0)
      if (totDiff !== 0) return totDiff

      return String(a.account || '').localeCompare(String(b.account || ''))
    })
  }

  function computeCompetitionAccountBests(competition, experiments) {
    const byAccount = new Map()
    const direction = competition.direction === 'minimize' ? 'minimize' : 'maximize'
    for (let i = 0; i < experiments.length; i += 1) {
      const exp = experiments[i]
      if (!exp || exp.competition !== competition.slug) continue
      const account = typeof exp.account === 'string' ? exp.account.trim() : ''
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
      entry.total_count += 1
      if (isSubmittedExperiment(exp)) {
        entry.submitted_count += 1
      }
      if (typeof exp.public_score === 'number' && isBetterScore(exp.public_score, entry.best_public_score, direction)) {
        entry.best_public_score = exp.public_score
      }
      if (typeof exp.cv_score === 'number' && isBetterScore(exp.cv_score, entry.best_cv_score, direction)) {
        entry.best_cv_score = exp.cv_score
      }
    }
    return sortAccountBests(Array.from(byAccount.values()), direction)
  }

  function resolveCompetitionAccountBests(competition, allExperiments) {
    const direction = competition.direction === 'minimize' ? 'minimize' : 'maximize'
    if (Array.isArray(competition.account_bests) && competition.account_bests.length > 0) {
      return sortAccountBests(competition.account_bests, direction)
    }
    return computeCompetitionAccountBests(competition, allExperiments)
  }

  function computeCompetitionVerdict(bestOwnScore, openSotaScore, direction, pendingCount) {
    if (
      typeof bestOwnScore === 'number' &&
      Number.isFinite(bestOwnScore) &&
      typeof openSotaScore === 'number' &&
      Number.isFinite(openSotaScore)
    ) {
      const delta = bestOwnScore - openSotaScore
      if (Math.abs(delta) <= 1e-9) {
        return { deltaOpenSota: 0, verdict: 'tied' }
      }
      const beats = direction === 'minimize' ? delta < 0 : delta > 0
      return { deltaOpenSota: delta, verdict: beats ? 'beat' : 'behind' }
    }
    if (Number(pendingCount || 0) > 0) {
      return { deltaOpenSota: null, verdict: 'pending' }
    }
    return { deltaOpenSota: null, verdict: 'local_only' }
  }

  function buildCompetitionGroups(snap, filteredExperiments, filters) {
    const allExperiments = Array.isArray(snap.experiments) ? snap.experiments : []
    const allExpsByComp = new Map()
    for (let i = 0; i < allExperiments.length; i += 1) {
      const exp = allExperiments[i]
      const list = allExpsByComp.get(exp.competition)
      if (list) list.push(exp)
      else allExpsByComp.set(exp.competition, [exp])
    }

    const filteredByComp = new Map()
    for (let i = 0; i < filteredExperiments.length; i += 1) {
      const exp = filteredExperiments[i]
      const list = filteredByComp.get(exp.competition)
      if (list) list.push(exp)
      else filteredByComp.set(exp.competition, [exp])
    }

    const dockerByComp = new Map()
    if (snap.liveDockerAvailable && Array.isArray(snap.liveDockerContainers)) {
      for (let i = 0; i < snap.liveDockerContainers.length; i += 1) {
        const c = snap.liveDockerContainers[i]
        if (!c || !c.competition) continue
        const list = dockerByComp.get(c.competition)
        if (list) list.push(c)
        else dockerByComp.set(c.competition, [c])
      }
    }

    const compMap = new Map()
    const competitions = Array.isArray(snap.competitions) ? snap.competitions : []
    for (let i = 0; i < competitions.length; i += 1) {
      const comp = competitions[i]
      if (comp && comp.slug) compMap.set(comp.slug, comp)
    }

    for (let i = 0; i < allExperiments.length; i += 1) {
      const exp = allExperiments[i]
      if (!compMap.has(exp.competition)) {
        const compExps = allExpsByComp.get(exp.competition) || []
        const dockers = dockerByComp.get(exp.competition) || []
        compMap.set(exp.competition, {
          slug: exp.competition,
          title: exp.competition_title || exp.competition,
          metric: exp.metric || '',
          direction: exp.direction || 'maximize',
          open_sota_score: exp.open_sota_score ?? null,
          main_best_score: null,
          all_own_best_score: null,
          all_own_best_account: null,
          count: compExps.length,
          submitted_count: compExps.filter(isSubmittedExperiment).length,
          pending_count: compExps.filter(isPendingExperiment).length,
          running_docker_count: dockers.length,
          running_docker_names: dockers.map((d) => d.container_name)
        })
      }
    }

    const activeFilters = hasActiveFilters(filters)
    const groups = []

    compMap.forEach((comp, slug) => {
      const matched = filteredByComp.get(slug) || []
      const allForComp = allExpsByComp.get(slug) || []
      const dockers = dockerByComp.get(slug) || []
      const runningDockerCount = snap.liveDockerAvailable
        ? Math.max(Number(comp.running_docker_count || 0), dockers.length)
        : 0

      if (activeFilters) {
        if (matched.length === 0) return
      } else if (allForComp.length === 0 && runningDockerCount === 0 && Number(comp.count || 0) === 0) {
        return
      }

      let latestTs = 0
      const tsSource = matched.length > 0 ? matched : allForComp
      for (let i = 0; i < tsSource.length; i += 1) {
        const exp = tsSource[i]
        if (!exp.timestamp) continue
        const parsed = Date.parse(exp.timestamp)
        if (Number.isFinite(parsed) && parsed > latestTs) {
          latestTs = parsed
        }
      }

      let bestOwnScore =
        comp.all_own_best_score !== null && comp.all_own_best_score !== undefined
          ? comp.all_own_best_score
          : comp.main_best_score !== null && comp.main_best_score !== undefined
            ? comp.main_best_score
            : null

      const direction = comp.direction === 'minimize' ? 'minimize' : 'maximize'
      if (bestOwnScore === null) {
        for (let i = 0; i < allForComp.length; i += 1) {
          const exp = allForComp[i]
          if (typeof exp.public_score === 'number' && isBetterScore(exp.public_score, bestOwnScore, direction)) {
            bestOwnScore = exp.public_score
          }
        }
      }

      const verdictRes = computeCompetitionVerdict(
        bestOwnScore,
        comp.open_sota_score,
        direction,
        comp.pending_count
      )

      groups.push({
        slug,
        competition: comp,
        experiments: matched,
        allExperimentsCount: Math.max(Number(comp.count || 0), allForComp.length),
        runningDockerCount,
        dockerContainers: dockers,
        accountBests: resolveCompetitionAccountBests(comp, allForComp),
        latestTimestampMs: latestTs,
        bestOwnScore,
        deltaOpenSota: verdictRes.deltaOpenSota,
        verdict: verdictRes.verdict
      })
    })

    groups.sort((a, b) => {
      if (a.runningDockerCount !== b.runningDockerCount) {
        return b.runningDockerCount - a.runningDockerCount
      }
      if (a.latestTimestampMs !== b.latestTimestampMs) {
        return b.latestTimestampMs - a.latestTimestampMs
      }
      if (a.allExperimentsCount !== b.allExperimentsCount) {
        return b.allExperimentsCount - a.allExperimentsCount
      }
      return a.slug.localeCompare(b.slug)
    })

    return groups
  }

  function isCompetitionExpanded(slug, index, totalGroups, openCompetitions, filters) {
    if (openCompetitions && Object.prototype.hasOwnProperty.call(openCompetitions, slug)) {
      return Boolean(openCompetitions[slug])
    }
    if (hasActiveFilters(filters) && totalGroups <= 2) {
      return true
    }
    return index === 0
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
    if (title.length <= 18) return title
    return `${title.slice(0, 17)}…`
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
      parts.push(`${runningCount}容器`)
    }
    return parts.join(' · ')
  }

  function getRowStatusMeta(exp, liveDockerContainers, liveDockerAvailable) {
    const statusLower = String(exp.status || '').toLowerCase()
    const isPure = isPureRsiExperiment(exp)
    if (isPendingExperiment(exp)) {
      return { text: '计分', cls: 'is-pending', sqCls: 'is-pending is-pulse' }
    }
    if (isLiveRunningExperiment(exp, liveDockerContainers, liveDockerAvailable)) {
      return { text: '在跑', cls: 'is-running', sqCls: 'is-running is-pulse' }
    }
    if (statusLower === 'failed') {
      return { text: '失败', cls: 'is-failed', sqCls: 'is-failed' }
    }
    if (isPure) {
      return { text: '纯RSI', cls: 'is-pure', sqCls: 'is-info' }
    }
    if (
      isSubmittedExperiment(exp) &&
      !(statusLower === 'local' && exp.public_score === null && exp.private_score === null)
    ) {
      return { text: '完成', cls: 'is-done', sqCls: 'is-mute' }
    }
    return { text: '本地', cls: 'is-local', sqCls: 'is-mute' }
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

  function renderDockerModelChips(container) {
    const brain = container.brain_model ? String(container.brain_model).trim() : ''
    const worker = container.worker_model ? String(container.worker_model).trim() : ''
    if (!brain && !worker) return ''
    if (brain && worker && brain !== worker) {
      return `
        <div class="rsi-docker-models-row mono" title="${escapeHtml(`${brain} / ${worker}`)}">
          <span class="rsi-docker-model-chip">Brain: ${escapeHtml(brain)}</span>
          <span class="rsi-docker-model-chip">Worker: ${escapeHtml(worker)}</span>
        </div>
      `
    }
    const single = brain || worker
    return `
      <div class="rsi-docker-models-row mono" title="${escapeHtml(single)}">
        <span class="rsi-docker-model-chip">${escapeHtml(single)}</span>
      </div>
    `
  }

  function renderDockerRow(c, filters, activeDockerContainer, opts) {
    const scoped = Boolean(opts && opts.scoped)
    const morphKey = opts && opts.morphKey ? opts.morphKey : `docker:${c.container_name}`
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
        data-morph-key="${escapeHtml(morphKey)}"
        title="${escapeHtml(rowTitle)}"
      >
        <div class="rsi-docker-row-top">
          <div class="rsi-docker-name-wrap">
            <span class="rsi-sq is-ok is-pulse" aria-hidden="true"></span>
            <span class="rsi-docker-name mono">${escapeHtml(c.container_name)}</span>
            ${c.gpu_slot ? `<span class="rsi-docker-gpu mono">${escapeHtml(c.gpu_slot)}</span>` : ''}
          </div>
          ${uptimeText ? `<span class="rsi-docker-uptime mono">${escapeHtml(uptimeText)}</span>` : ''}
        </div>
        <div class="rsi-docker-row-meta">
          ${!scoped ? `<span class="rsi-docker-comp" title="${escapeHtml(compLabel)}">${escapeHtml(compLabel)}</span>` : ''}
          ${stageBadge ? `<span class="rsi-docker-stage mono" title="${escapeHtml(stageBadge)}">${escapeHtml(stageBadge)}</span>` : ''}
          ${!scoped && modelsText ? `<span class="rsi-docker-model-chip mono" title="${escapeHtml(modelsText)}">${escapeHtml(modelsText)}</span>` : ''}
        </div>
        ${scoped ? renderDockerModelChips(c) : ''}
      </button>
    `
  }

  function renderGlobalDockerDrawer(snap, filters, uiState) {
    const collapsed = typeof uiState.dockerCollapsed === 'boolean' ? uiState.dockerCollapsed : true
    if (collapsed) return ''
    const liveAvailable = Boolean(snap.liveDockerAvailable)
    const containers = Array.isArray(snap.liveDockerContainers) ? snap.liveDockerContainers : []
    const activeDockerContainer = uiState.activeDockerContainer || null

    const bodyHtml =
      containers.length > 0
        ? `
          <div class="rsi-docker-list" data-morph-key="live-docker-list">
            ${containers
              .map((c) => renderDockerRow(c, filters, activeDockerContainer, { scoped: false }))
              .join('')}
          </div>
        `
        : `<div class="rsi-docker-empty">${liveAvailable ? '当前无运行中的 RSI Docker 容器' : '待后端启用实时容器遥测'}</div>`

    return `
      <section class="rsi-docker-drawer" data-morph-key="live-docker-drawer">
        <div class="rsi-docker-drawer-head">
          <span class="rsi-docker-drawer-title">
            <span class="rsi-sq ${containers.length > 0 ? 'is-ok' : 'is-mute'}" aria-hidden="true"></span>
            <span>在跑 RSI Docker 容器 (${containers.length})</span>
          </span>
          <button type="button" class="rsi-link-btn" data-action="toggle-docker-strip">收起</button>
        </div>
        ${bodyHtml}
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
      search: String(uiState.search || '').trim(),
      viewMode: normalizeViewMode(uiState.viewMode)
    }
  }

  function renderAccountBestsRow(prefixKey, accountBests, filters) {
    if (!Array.isArray(accountBests) || accountBests.length === 0) return ''
    const pillsHtml = accountBests
      .map((item) => {
        const isMain = item.account_role === 'main'
        const isActive = filters.account === item.account
        const roleShort = isMain ? '主' : '测'
        const hasPub = item.best_public_score !== null && item.best_public_score !== undefined
        const hasCv = item.best_cv_score !== null && item.best_cv_score !== undefined
        const scoreText = hasPub
          ? `LB ${formatCompactScore(item.best_public_score)}`
          : hasCv
            ? `CV ${formatCompactScore(item.best_cv_score)}`
            : '—'
        const subCnt = Number(item.submitted_count || 0)
        const totCnt = Number(item.total_count || 0)
        const cntText = `${subCnt}/${totCnt}`
        const tipParts = [`${item.account} (${item.account_label || (isMain ? '主号' : '测试号')})`]
        if (hasPub) tipParts.push(`最优 LB ${formatCompactScore(item.best_public_score)}`)
        if (hasCv) tipParts.push(`最优 CV ${formatCompactScore(item.best_cv_score)}`)
        tipParts.push(`已提交 ${subCnt} / 共 ${totCnt}（点击筛选该账号）`)

        return `
          <button
            type="button"
            class="rsi-acct-best-pill${isActive ? ' is-active' : ''}"
            data-action="set-account"
            data-account="${escapeHtml(item.account)}"
            data-morph-key="${escapeHtml(`${prefixKey}:${item.account}`)}"
            title="${escapeHtml(tipParts.join(' · '))}"
          >
            <span class="rsi-role-muted">${roleShort}</span>
            <span class="rsi-acct-best-name">${escapeHtml(item.account)}</span>
            <span class="rsi-acct-best-score mono">${escapeHtml(scoreText)}</span>
            <span class="rsi-acct-best-cnt mono">${escapeHtml(cntText)}</span>
          </button>
        `
      })
      .join('')

    return `
      <div class="rsi-acct-bests-row" data-morph-key="${escapeHtml(`${prefixKey}-row`)}">
        ${pillsHtml}
      </div>
    `
  }

  function renderDetailDrawer(exp, accountBests, filters) {
    const details = exp.details || {}
    const zh = exp.zh_summary || null
    const flags = []
    if (exp.oof_exists) flags.push('<span class="rsi-flag-chip is-ok">OOF 就绪</span>')
    if (exp.pred_exists) flags.push('<span class="rsi-flag-chip is-ok">Pred 就绪</span>')
    if (exp.is_opensota_derived) flags.push('<span class="rsi-flag-chip is-info">OpenSOTA 衍生</span>')
    if (isSyncedToMain(details)) flags.push('<span class="rsi-flag-chip is-info">已同步主号</span>')
    if (details.failure_reason) flags.push('<span class="rsi-flag-chip is-err">含异常记录</span>')

    const modelList = Array.isArray(exp.model_families) ? exp.model_families : []
    const tagList = Array.isArray(exp.optimization_tags) ? exp.optimization_tags : []
    const combinedTags = [...modelList, ...tagList]

    const zhHtml =
      zh && (zh.headline || zh.method || zh.takeaway)
        ? `
          <div class="rsi-drawer-zh">
            ${zh.headline ? `<div class="rsi-drawer-headline">${escapeHtml(zh.headline)}</div>` : ''}
            ${zh.method ? `<div class="rsi-detail-text">${escapeHtml(zh.method)}</div>` : ''}
            ${zh.takeaway ? `<div class="rsi-drawer-takeaway">${escapeHtml(zh.takeaway)}</div>` : ''}
          </div>
        `
        : ''

    const textBlocks = []
    if (zh && zh.headline && exp.title && zh.headline !== exp.title) {
      textBlocks.push(`
        <div class="rsi-detail-block">
          <div class="rsi-detail-label">原始标题</div>
          <div class="rsi-detail-text">${escapeHtml(exp.title)}</div>
        </div>
      `)
    } else if (!zh && exp.title) {
      textBlocks.push(`
        <div class="rsi-detail-block">
          <div class="rsi-detail-label">完整标题</div>
          <div class="rsi-detail-text">${escapeHtml(exp.title)}</div>
        </div>
      `)
    }
    if (exp.method_summary) {
      textBlocks.push(`
        <div class="rsi-detail-block">
          <div class="rsi-detail-label">${zh && zh.method ? '原始方法摘要' : '方法摘要'}</div>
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
    const weightsObj =
      details.ensemble_weights && typeof details.ensemble_weights === 'object'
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
              <span class="rsi-weight-key mono" title="${escapeHtml(k)}">${escapeHtml(k)}</span>
              <progress class="rsi-weight-progress" max="100" value="${pct}"></progress>
              <span class="rsi-weight-val mono">${escapeHtml(formatCompactScore(v))}</span>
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

    const acctCompareHtml =
      Array.isArray(accountBests) && accountBests.length > 0
        ? `
          <div class="rsi-detail-block">
            <div class="rsi-detail-label">同赛题账号最优对比</div>
            ${renderAccountBestsRow(`drawer-acct:${exp.id}`, accountBests, filters)}
          </div>
        `
        : ''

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
      lineagePairs.push([
        '指标方向',
        `${exp.metric} (${exp.direction === 'minimize' ? '↓越小越优' : '↑越大越优'})`
      ])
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
                  <span class="rsi-lineage-v mono" title="${escapeHtml(v)}">${escapeHtml(v)}</span>
                </div>
              `
            )
            .join('')}
        </div>
      `
      : ''

    return `
      <div class="rsi-drawer" data-morph-key="drawer:${escapeHtml(exp.id)}">
        ${zhHtml}
        ${flags.length ? `<div class="rsi-flags-row">${flags.join('')}</div>` : ''}
        ${
          combinedTags.length > 0
            ? `<div class="rsi-tags-row">${combinedTags
                .map((t) => `<span class="rsi-tag mono">${escapeHtml(t)}</span>`)
                .join('')}</div>`
            : ''
        }
        ${failHtml}
        ${textBlocks.join('')}
        ${weightsHtml}
        ${acctCompareHtml}
        ${lineageHtml}
      </div>
    `
  }

  function renderExperimentRow(exp, isOpen, nowMs, dockerCtx, filters, opts) {
    const hideCompChip = Boolean(opts && opts.hideCompChip)
    const accountBests = (opts && opts.accountBests) || []
    const verdict = getVerdictMeta(exp.sota_verdict)
    const statusMeta = getRowStatusMeta(
      exp,
      dockerCtx && dockerCtx.liveDockerContainers,
      Boolean(dockerCtx && dockerCtx.liveDockerAvailable)
    )

    const isMainAcct = exp.account_role === 'main'
    const hasAcct = Boolean(exp.account)
    const roleShort = isMainAcct ? '主' : exp.account_role === 'test' ? '测' : '本'
    const acctTitle = hasAcct
      ? `${exp.account} · ${roleShort}`
      : exp.account_label && exp.account_label !== '其他' && exp.account_role !== 'unknown'
        ? exp.account_label
        : '本地'

    const acctHtml = hasAcct
      ? `<span class="rsi-exp-acct" title="${escapeHtml(acctTitle)}"><span class="rsi-role-muted">${roleShort}</span><span>${escapeHtml(exp.account)}</span></span>`
      : `<span class="rsi-exp-acct" title="${escapeHtml(acctTitle)}">${escapeHtml(acctTitle)}</span>`

    const zh = exp.zh_summary || null
    const displayHeadline = (zh && zh.headline) || exp.title || exp.run_id || exp.id
    const snippet = (zh && (zh.takeaway || zh.method)) || exp.method_summary || ''

    const hasPrivate = exp.private_score !== null && exp.private_score !== undefined
    const hasPublic = exp.public_score !== null && exp.public_score !== undefined
    let lbValue = '—'
    let lbCls = ' is-muted'
    if (hasPrivate) {
      lbValue = formatCompactScore(exp.private_score)
      lbCls = ''
    } else if (hasPublic) {
      lbValue = formatCompactScore(exp.public_score)
      lbCls = ''
    } else if (isPendingExperiment(exp)) {
      lbValue = '计分'
      lbCls = ' is-pending'
    }

    const cvValue = formatCompactScore(exp.cv_score)
    const deltaDisplay =
      exp.delta_open_sota !== null && exp.delta_open_sota !== undefined
        ? formatSignedDelta(exp.delta_open_sota)
        : '—'

    const scoreTip = `CV ${cvValue} | LB ${lbValue} | Δ OS ${deltaDisplay} (${verdict.label})`

    return `
      <article class="rsi-exp-item${isOpen ? ' is-open' : ''}" data-morph-key="exp:${escapeHtml(exp.id)}">
        <button
          type="button"
          class="rsi-exp-toggle"
          data-action="toggle-detail"
          data-exp-id="${escapeHtml(exp.id)}"
          aria-expanded="${isOpen ? 'true' : 'false'}"
        >
          <div class="rsi-exp-line1">
            <span class="rsi-exp-title" title="${escapeHtml(displayHeadline)}">${escapeHtml(displayHeadline)}</span>
            <span class="rsi-exp-scores mono" title="${escapeHtml(scoreTip)}">
              <span class="rsi-m-cv">${escapeHtml(cvValue)}</span>
              <span class="rsi-m-sep">|</span>
              <span class="rsi-m-lb${lbCls}">${escapeHtml(lbValue)}</span>
              <span class="rsi-m-sep">|</span>
              <span class="rsi-m-delta ${verdict.toneClass}">${escapeHtml(deltaDisplay)}</span>
            </span>
          </div>
          <div class="rsi-exp-line2">
            ${
              !hideCompChip
                ? `<span class="rsi-exp-comp" title="${escapeHtml(exp.competition_title || exp.competition)}">${escapeHtml(shortCompetitionName(exp))}</span>`
                : ''
            }
            ${acctHtml}
            <span class="rsi-exp-time mono" title="${escapeHtml(exp.timestamp || '')}">${escapeHtml(formatCompactTime(exp.timestamp, nowMs))}</span>
            <span class="rsi-st ${statusMeta.cls}"><span class="rsi-sq ${statusMeta.sqCls}" aria-hidden="true"></span>${escapeHtml(statusMeta.text)}</span>
            ${snippet ? `<span class="rsi-exp-snip" title="${escapeHtml(snippet)}">${escapeHtml(snippet)}</span>` : ''}
          </div>
        </button>
        ${isOpen ? renderDetailDrawer(exp, accountBests, filters) : ''}
      </article>
    `
  }

  function renderCompetitionZhBox(slug, zhSummary) {
    if (!zhSummary || typeof zhSummary !== 'object') return ''
    const overview =
      typeof zhSummary.overview === 'string' && zhSummary.overview.trim()
        ? zhSummary.overview.trim()
        : null
    const routes = Array.isArray(zhSummary.key_routes)
      ? zhSummary.key_routes.filter((r) => typeof r === 'string' && r.trim())
      : []
    const nextFocus =
      typeof zhSummary.next_focus === 'string' && zhSummary.next_focus.trim()
        ? zhSummary.next_focus.trim()
        : null
    if (!overview && routes.length === 0 && !nextFocus) return ''

    return `
      <div class="rsi-comp-zh-box" data-morph-key="comp-zh:${escapeHtml(slug)}">
        ${overview ? `<div class="rsi-comp-zh-overview">${escapeHtml(overview)}</div>` : ''}
        ${
          routes.length > 0
            ? `
              <div class="rsi-zh-routes">
                ${routes.map((r) => `<span class="rsi-zh-route">${escapeHtml(r)}</span>`).join('')}
              </div>
            `
            : ''
        }
        ${
          nextFocus
            ? `
              <div class="rsi-zh-next">
                <span class="rsi-zh-next-label"><span class="rsi-sq is-warn" aria-hidden="true"></span>下一步</span>
                <span>${escapeHtml(nextFocus)}</span>
              </div>
            `
            : ''
        }
      </div>
    `
  }

  function renderColHead(leftLabel, key) {
    return `
      <div class="rsi-col-head" data-morph-key="${escapeHtml(key)}">
        <span>${escapeHtml(leftLabel)}</span>
        <span class="rsi-col-metrics mono">
          <span>CV</span>
          <span class="rsi-col-sep">|</span>
          <span>LB</span>
          <span class="rsi-col-sep">|</span>
          <span>Δ OS</span>
        </span>
      </div>
    `
  }

  function renderCompetitionGroup(group, isExpanded, uiState, filters, nowMs, dockerCtx) {
    const comp = group.competition
    const slug = group.slug
    const verdict = getVerdictMeta(group.verdict)
    const hasLive = group.runningDockerCount > 0
    const openDetails = uiState.openDetails || {}
    const compLimits = uiState.compVisibleLimits || {}
    const limit = Math.max(COMP_PAGE_STEP, Number(compLimits[slug] || COMP_PAGE_STEP))
    const activeDockerContainer = uiState.activeDockerContainer || null

    const hasOwnBest = group.bestOwnScore !== null && group.bestOwnScore !== undefined
    const hasOpenSota = comp.open_sota_score !== null && comp.open_sota_score !== undefined

    let rightMetricsHtml = ''
    if (hasOwnBest && hasOpenSota) {
      const ownText = formatCompactScore(group.bestOwnScore)
      const osText = formatCompactScore(comp.open_sota_score)
      const deltaText = formatSignedDelta(group.deltaOpenSota)
      const scoreTip = `我方最优 ${ownText} vs OpenSOTA ${osText} (Δ ${deltaText} · ${verdict.label})`
      rightMetricsHtml = `
        <span class="rsi-comp-lb mono" title="${escapeHtml(scoreTip)}">${escapeHtml(ownText)}</span>
        <span class="rsi-comp-delta mono ${verdict.toneClass}" title="${escapeHtml(scoreTip)}">${escapeHtml(deltaText)}</span>
      `
    } else if (hasOwnBest) {
      const ownText = formatCompactScore(group.bestOwnScore)
      rightMetricsHtml = `<span class="rsi-comp-lb mono" title="我方最优 ${escapeHtml(ownText)}">${escapeHtml(ownText)}</span>`
    } else if (hasOpenSota) {
      const osText = formatCompactScore(comp.open_sota_score)
      rightMetricsHtml = `<span class="rsi-comp-delta mono" title="OpenSOTA ${escapeHtml(osText)}">OS ${escapeHtml(osText)}</span>`
    }

    const filteredActive = hasActiveFilters(filters)
    const totalShownCount = filteredActive ? group.experiments.length : group.allExperimentsCount
    const shownSubmittedCount = filteredActive
      ? group.experiments.filter(isSubmittedExperiment).length
      : Number(comp.submitted_count || 0)
    const countLabel = `${totalShownCount} 项`
    const countTip = `${totalShownCount} 条实验 · ${shownSubmittedCount} 条已提交${!filteredActive && Number(comp.pending_count || 0) > 0 ? ` · ${comp.pending_count} 条计分中` : ''}`

    const zhOneLine =
      (comp.zh_summary && typeof comp.zh_summary.overview === 'string' && comp.zh_summary.overview.trim()) ||
      [
        comp.metric ? `${comp.metric} (${comp.direction === 'minimize' ? '↓' : '↑'})` : '',
        hasOpenSota ? `OS ${formatCompactScore(comp.open_sota_score)}` : '',
        `${shownSubmittedCount} 已提`
      ]
        .filter(Boolean)
        .join(' · ')

    let bodyHtml = ''
    if (isExpanded) {
      const dirArrow = comp.direction === 'minimize' ? '↓越小越优' : '↑越大越优'
      const metaParts = []
      if (comp.metric) metaParts.push(`${comp.metric} (${dirArrow})`)
      if (hasOpenSota) metaParts.push(`OS ${formatCompactScore(comp.open_sota_score)}`)
      metaParts.push(`${shownSubmittedCount} 已提`)
      if (Number(comp.pending_count || 0) > 0) metaParts.push(`${comp.pending_count} 计分中`)

      const zhBoxHtml = renderCompetitionZhBox(slug, comp.zh_summary)
      const acctBestsHtml = renderAccountBestsRow(`comp-acct:${slug}`, group.accountBests, filters)
      const compDockerHtml =
        group.dockerContainers.length > 0
          ? `
            <div class="rsi-comp-docker-list" data-morph-key="comp-dockers:${escapeHtml(slug)}">
              ${group.dockerContainers
                .map((c) =>
                  renderDockerRow(c, filters, activeDockerContainer, {
                    scoped: true,
                    morphKey: `comp-docker:${slug}:${c.container_name}`
                  })
                )
                .join('')}
            </div>
          `
          : ''

      const visibleExps = group.experiments.slice(0, limit)
      const remaining = Math.max(0, group.experiments.length - visibleExps.length)

      const expsHtml =
        visibleExps.length > 0
          ? `
            <div class="rsi-exp-section" data-morph-key="comp-exp-sec:${escapeHtml(slug)}">
              ${renderColHead(`实验 (${group.experiments.length})`, `comp-colhead:${slug}`)}
              <div class="rsi-exp-list" data-morph-key="comp-exps:${escapeHtml(slug)}">
                ${visibleExps
                  .map((exp) =>
                    renderExperimentRow(exp, Boolean(openDetails[exp.id]), nowMs, dockerCtx, filters, {
                      hideCompChip: true,
                      accountBests: group.accountBests
                    })
                  )
                  .join('')}
              </div>
            </div>
          `
          : `<div class="rsi-empty" data-morph-key="comp-empty:${escapeHtml(slug)}">该赛题暂无匹配实验</div>`

      const moreHtml =
        remaining > 0 || limit > COMP_PAGE_STEP
          ? `
            <div class="rsi-comp-more-row" data-morph-key="comp-more:${escapeHtml(slug)}">
              ${
                remaining > 0
                  ? `<button type="button" class="rsi-icon-btn" data-action="comp-load-more" data-comp-slug="${escapeHtml(slug)}">展开其余 ${remaining} 条</button>`
                  : ''
              }
              ${
                limit > COMP_PAGE_STEP
                  ? `<button type="button" class="rsi-icon-btn" data-action="comp-collapse" data-comp-slug="${escapeHtml(slug)}">收起</button>`
                  : ''
              }
            </div>
          `
          : ''

      bodyHtml = `
        <div class="rsi-comp-body" data-morph-key="comp-body:${escapeHtml(slug)}">
          ${metaParts.length > 0 ? `<div class="rsi-comp-meta-bar mono" title="${escapeHtml(metaParts.join(' · '))}">${escapeHtml(metaParts.join(' · '))}</div>` : ''}
          ${zhBoxHtml}
          ${acctBestsHtml}
          ${compDockerHtml}
          ${expsHtml}
          ${moreHtml}
        </div>
      `
    }

    return `
      <section class="rsi-comp-group${isExpanded ? ' is-expanded' : ''}${hasLive ? ' is-live' : ''}" data-morph-key="comp-group:${escapeHtml(slug)}">
        <button
          type="button"
          class="rsi-comp-header"
          data-action="toggle-comp-group"
          data-comp-slug="${escapeHtml(slug)}"
          aria-expanded="${isExpanded ? 'true' : 'false'}"
          title="${escapeHtml(comp.title || slug)}"
        >
          <div class="rsi-comp-line1">
            <div class="rsi-comp-title-wrap">
              <span class="rsi-comp-chevron${isExpanded ? ' is-open' : ''}" aria-hidden="true">
                <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M4.5 2.5 8 6l-3.5 3.5" />
                </svg>
              </span>
              <span class="rsi-comp-name">${escapeHtml(comp.title || slug)}</span>
            </div>
            <div class="rsi-comp-right">
              ${rightMetricsHtml}
              ${
                hasLive
                  ? `<span class="rsi-comp-docker-tag mono"><span class="rsi-sq is-ok is-pulse" aria-hidden="true"></span>${group.runningDockerCount}容器</span>`
                  : ''
              }
            </div>
          </div>
          <div class="rsi-comp-line2">
            <span class="rsi-comp-zh-one" title="${escapeHtml(zhOneLine)}">${escapeHtml(zhOneLine)}</span>
            <span class="rsi-comp-count mono" title="${escapeHtml(countTip)}">${escapeHtml(countLabel)}</span>
          </div>
        </button>
        ${bodyHtml}
      </section>
    `
  }

  function renderBoardHtml(snap, uiState, nowMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now()
    const viewMode = normalizeViewMode(uiState.viewMode)
    const filters = {
      competition: uiState.competition || 'all',
      account: uiState.account || 'all',
      status: VALID_STATUS.has(uiState.status) ? uiState.status : 'all',
      search: String(uiState.search || ''),
      viewMode
    }
    const filtersOpen = Boolean(uiState.filtersOpen)
    const openDetails = uiState.openDetails || {}
    const openCompetitions = uiState.openCompetitions || {}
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
    const dotTooltip = `数据源: ${freshText}${snap.fetchedAt ? ` (${snap.fetchedAt})` : ''}`

    const safeWeb = safeHttpUrl(snap.webUrl)
    const activeFilterCount = countActiveFilterDimensions(filters)
    const filteredActive = activeFilterCount > 0

    // Layer 1: Single-line Header
    const headerHtml = `
      <header class="rsi-topbar" data-morph-key="topbar">
        <div class="rsi-brand">
          <h1 class="rsi-title">RSI 实验看板</h1>
          <span class="rsi-dot${dotClass}" title="${escapeHtml(dotTooltip)}" aria-label="${escapeHtml(dotTooltip)}"></span>
        </div>
        <div class="rsi-actions">
          <button
            type="button"
            class="rsi-tool-btn${filtersOpen ? ' is-open' : ''}${filteredActive ? ' has-filters' : ''}"
            data-action="toggle-filters"
            aria-expanded="${filtersOpen ? 'true' : 'false'}"
            title="展开或收起筛选条件"
          >
            <span>筛选</span>
            ${filteredActive && !filtersOpen ? `<span class="rsi-filter-dot" aria-hidden="true"></span>` : ''}
          </button>
          <button
            type="button"
            class="rsi-tool-btn rsi-refresh-btn"
            data-action="refresh"
            title="${escapeHtml(`立即刷新实验快照（${freshText}）`)}"
            aria-label="刷新"
          >
            <svg class="rsi-refresh-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <path d="M13.5 8a5.5 5.5 0 1 1-1.35-3.6" />
              <path d="M13.5 2.5v2.7h-2.7" />
            </svg>
          </button>
        </div>
      </header>
    `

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

    const competitions = Array.isArray(snap.competitions) ? snap.competitions : []
    const dockerCtx = {
      liveDockerAvailable: Boolean(snap.liveDockerAvailable),
      liveDockerContainers: Array.isArray(snap.liveDockerContainers) ? snap.liveDockerContainers : []
    }
    const filtered = filterExperiments(snap.experiments, filters, dockerCtx, competitions)
    const activeRunningDocker = countActiveRunningDocker(snap, filters)
    const kpi = computeKpiCounts(filtered, snap.summary, filters, activeRunningDocker)
    const totalRunningDocker = dockerCtx.liveDockerAvailable
      ? Number(
          typeof snap.runningDockerCount === 'number'
            ? snap.runningDockerCount
            : dockerCtx.liveDockerContainers.length
        )
      : 0

    // Precompute competition account bests map so timeline detail drawers also have account_bests
    const allGroupsForLookup = buildCompetitionGroups(snap, filtered, filters)
    const acctBestsByComp = new Map()
    for (let i = 0; i < allGroupsForLookup.length; i += 1) {
      acctBestsByComp.set(allGroupsForLookup[i].slug, allGroupsForLookup[i].accountBests)
    }

    // Hidden Collapsible Filter Drawer (shown only when filtersOpen === true)
    let filterDrawerHtml = ''
    if (filtersOpen) {
      const allCompSuffix = totalRunningDocker > 0 ? ` · ${totalRunningDocker}容器` : ''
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
          const roleShort = isMain ? '主' : '测'
          return `
            <button type="button" class="rsi-pill${active}" data-action="set-account" data-account="${escapeHtml(acc.username)}" data-morph-key="acct:${escapeHtml(acc.username)}" title="${escapeHtml(`${acc.username} (${acc.label}) · ${acc.count} 条`)}">
              <span class="rsi-pill-role">${roleShort}</span>
              <span>${escapeHtml(acc.username)}</span>
              <span class="rsi-pill-count">${acc.count}</span>
            </button>
          `
        })
      ].join('')

      const statusPillsHtml = STATUS_FILTERS.map((s) => {
        const active = filters.status === s.value ? ' is-active' : ''
        const showCount = s.value === 'running' && totalRunningDocker > 0
        const content = showCount
          ? `<span class="rsi-sq is-ok" aria-hidden="true"></span><span>${s.label}</span><span class="rsi-pill-count">${totalRunningDocker}</span>`
          : s.label
        return `<button type="button" class="rsi-pill${active}" data-action="set-status" data-status="${s.value}" data-morph-key="st:${s.value}">${content}</button>`
      }).join('')

      const matchSummary =
        viewMode === 'grouped'
          ? `命中 ${allGroupsForLookup.length} 赛题 · ${filtered.length}/${snap.experiments.length} 条`
          : `命中 ${filtered.length} / ${snap.experiments.length} 条`

      filterDrawerHtml = `
        <section class="rsi-filter-drawer" data-morph-key="filter-drawer">
          <div class="rsi-search-wrap">
            <input
              type="text"
              class="rsi-search-input"
              data-role="search"
              value="${escapeHtml(filters.search)}"
              placeholder="搜中文摘要 / 标题 / 方法 / run_id / 模型…"
              aria-label="关键词搜索"
            />
            ${filters.search ? '<button type="button" class="rsi-search-clear" data-action="clear-search" title="清空关键词">×</button>' : ''}
          </div>
          <select class="rsi-select" data-filter="competition" aria-label="按赛题筛选">
            ${compOptionsHtml}
          </select>
          ${
            accounts.length > 0
              ? `
                <div class="rsi-filter-group">
                  <div class="rsi-filter-label">账号</div>
                  <div class="rsi-pill-row" data-morph-key="account-pills">${accountPillsHtml}</div>
                </div>
              `
              : ''
          }
          <div class="rsi-filter-group">
            <div class="rsi-filter-label">状态</div>
            <div class="rsi-pill-row" data-morph-key="status-pills">${statusPillsHtml}</div>
          </div>
          <div class="rsi-filter-foot mono">
            <span>${escapeHtml(matchSummary)}</span>
            ${filteredActive ? '<button type="button" class="rsi-link-btn" data-action="reset-filters">重置筛选</button>' : ''}
          </div>
        </section>
      `
    }

    // Layer 2a: Borderless 3-Cell Hairline KPI Strip
    const dockerOpen = typeof uiState.dockerCollapsed === 'boolean' ? !uiState.dockerCollapsed : false
    const kpiHtml = `
      <section class="rsi-kpi-strip" data-morph-key="kpi-strip">
        <button
          type="button"
          class="rsi-kpi-cell${filters.status === 'submitted' ? ' is-active' : ''}"
          data-action="set-status"
          data-status="submitted"
          title="点击切换仅看已提交实验"
        >
          <span class="rsi-kpi-lbl">实验 / 提交</span>
          <span class="rsi-kpi-val mono">${kpi.total}</span>
          <span class="rsi-kpi-sub mono">已提 ${kpi.submitted}</span>
        </button>
        <button
          type="button"
          class="rsi-kpi-cell${filters.status === 'beat' ? ' is-active' : ''}"
          data-action="set-status"
          data-status="beat"
          title="点击切换仅看超 OpenSOTA 实验"
        >
          <span class="rsi-kpi-lbl">超 SOTA</span>
          <span class="rsi-kpi-val mono${kpi.beatsOpensota > 0 ? ' is-ok' : ''}">${kpi.beatsOpensota}</span>
          <span class="rsi-kpi-sub mono">纯RSI ${kpi.pureRsiRuns}</span>
        </button>
        <button
          type="button"
          class="rsi-kpi-cell${dockerOpen ? ' is-active' : ''}"
          data-action="toggle-docker-strip"
          aria-expanded="${dockerOpen ? 'true' : 'false'}"
          title="点击展开或收起实时 RSI Docker 容器明细"
        >
          <span class="rsi-kpi-lbl">
            <span>在跑 Docker</span>
            <span class="rsi-kpi-caret" aria-hidden="true">${dockerOpen ? '▾' : '▸'}</span>
          </span>
          <span class="rsi-kpi-val mono">
            ${kpi.runningDocker > 0 ? '<span class="rsi-sq is-ok is-pulse" aria-hidden="true"></span>' : ''}
            <span class="rsi-docker-count">${kpi.runningDocker}</span>
            <span class="rsi-kpi-unit">容器</span>
          </span>
          <span class="rsi-kpi-sub mono${kpi.pending > 0 ? ' is-warn' : ''}">${kpi.pending} 计分</span>
        </button>
      </section>
    `

    const dockerDrawerHtml = renderGlobalDockerDrawer(snap, filters, uiState)

    // Layer 2b: Lightweight View Control Bar
    const viewBarHtml = `
      <div class="rsi-view-bar" data-morph-key="view-bar">
        <div class="rsi-view-seg" role="tablist" aria-label="视图模式">
          <button
            type="button"
            role="tab"
            aria-selected="${viewMode === 'grouped' ? 'true' : 'false'}"
            class="rsi-view-seg-btn${viewMode === 'grouped' ? ' is-active' : ''}"
            data-action="set-view-mode"
            data-view-mode="grouped"
          >按赛题</button>
          <button
            type="button"
            role="tab"
            aria-selected="${viewMode === 'timeline' ? 'true' : 'false'}"
            class="rsi-view-seg-btn${viewMode === 'timeline' ? ' is-active' : ''}"
            data-action="set-view-mode"
            data-view-mode="timeline"
          >时间线</button>
        </div>
        <div class="rsi-view-right">
          ${filteredActive ? '<button type="button" class="rsi-link-btn" data-action="reset-filters">重置</button>' : ''}
          <button
            type="button"
            class="rsi-running-toggle${filters.status === 'running' ? ' is-active' : ''}"
            data-action="set-status"
            data-status="running"
            title="仅查看当前在跑 Docker 关联实验"
          >
            ${totalRunningDocker > 0 ? '<span class="rsi-sq is-ok" aria-hidden="true"></span>' : ''}
            <span>仅在跑</span>
            ${totalRunningDocker > 0 ? `<span class="mono">${totalRunningDocker}</span>` : ''}
          </button>
        </div>
      </div>
    `

    let contentHtml = ''
    let moreHtml = ''

    if (viewMode === 'grouped') {
      const groups = allGroupsForLookup
      contentHtml =
        groups.length > 0
          ? `
            <main class="rsi-comp-groups" data-morph-key="comp-groups">
              ${groups
                .map((group, idx) => {
                  const expanded = isCompetitionExpanded(
                    group.slug,
                    idx,
                    groups.length,
                    openCompetitions,
                    filters
                  )
                  return renderCompetitionGroup(group, expanded, uiState, filters, now, dockerCtx)
                })
                .join('')}
            </main>
          `
          : `
            <div class="rsi-empty" data-morph-key="empty-state">
              <div>当前筛选条件下暂无匹配实验</div>
              ${filteredActive ? '<button type="button" class="rsi-icon-btn is-primary" data-action="reset-filters">清空筛选条件</button>' : ''}
            </div>
          `
    } else {
      const slice = filtered.slice(0, visibleLimit)
      const remaining = Math.max(0, filtered.length - slice.length)
      contentHtml =
        slice.length > 0
          ? `
            <main class="rsi-exp-section" data-morph-key="exp-list-sec">
              ${renderColHead(`实验 (${filtered.length})`, 'timeline-colhead')}
              <div class="rsi-exp-list" data-morph-key="exp-list">
                ${slice
                  .map((exp) =>
                    renderExperimentRow(exp, Boolean(openDetails[exp.id]), now, dockerCtx, filters, {
                      hideCompChip: false,
                      accountBests: acctBestsByComp.get(exp.competition) || []
                    })
                  )
                  .join('')}
              </div>
            </main>
          `
          : `
            <div class="rsi-empty" data-morph-key="empty-state">
              <div>当前筛选条件下暂无匹配实验</div>
              ${filteredActive ? '<button type="button" class="rsi-icon-btn is-primary" data-action="reset-filters">清空筛选条件</button>' : ''}
            </div>
          `

      moreHtml =
        remaining > 0 || visibleLimit > PAGE_STEP
          ? `
            <div class="rsi-more-row" data-morph-key="pagination">
              ${remaining > 0 ? `<button type="button" class="rsi-icon-btn" data-action="load-more">显示更多（剩余 ${remaining} 条）</button>` : ''}
              ${visibleLimit > PAGE_STEP ? '<button type="button" class="rsi-icon-btn" data-action="collapse-list">收起列表</button>' : ''}
            </div>
          `
          : ''
    }

    const budgetInfo = snap.budget || {
      bytes: 0,
      maxBytes: 196 * 1024,
      truncated: false,
      returnedCount: snap.experiments.length,
      totalCount: snap.experiments.length
    }
    const kibText = `${(Number(budgetInfo.bytes || 0) / 1024).toFixed(1)} KiB`
    const src = snap.sources || {}
    const footerHtml = `
      <footer class="rsi-footer mono" data-morph-key="footer">
        <span>快照 ${kibText}${budgetInfo.truncated ? ` (${budgetInfo.returnedCount}/${budgetInfo.totalCount})` : ''}</span>
        <span class="rsi-footer-right">
          <span>M ${src.manifest_rows || 0} · L ${src.ledger_rows || 0} · R ${src.runs_scanned || 0}</span>
          ${
            safeWeb
              ? `<button type="button" class="rsi-link-btn" data-action="open-web" data-url="${escapeHtml(safeWeb)}" title="在浏览器打开 Web 看板">Web ↗</button>`
              : ''
          }
        </span>
      </footer>
    `

    return `${headerHtml}${bannerHtml}${filterDrawerHtml}${kpiHtml}${dockerDrawerHtml}${viewBarHtml}${contentHtml}${moreHtml}${footerHtml}`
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
    const initialSnapshot = loadCachedSnapshot()
    const state = {
      snapshot: initialSnapshot,
      loading: false,
      error: null,
      competition: initialPrefs.competition,
      account: initialPrefs.account,
      status: initialPrefs.status,
      search: '',
      viewMode: initialPrefs.viewMode,
      filtersOpen: false,
      visibleLimit: PAGE_STEP,
      openDetails: Object.create(null),
      openCompetitions: Object.create(null),
      compVisibleLimits: Object.create(null),
      dockerCollapsed: true,
      activeDockerContainer: null,
      filterSyncTimer: null,
      filtersHydrated: false,
      hasSyncedInitialFilters: false,
      lastSyncedFilterJson: '',
      watchdogTimer: null
    }

    function persistPrefs() {
      savePrefs({
        competition: state.competition,
        account: state.account,
        status: state.status,
        viewMode: state.viewMode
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
          if (snap.ok) {
            saveCachedSnapshot(snap)
          }
          state.error = snap.ok ? null : snap.error || (snap.health && snap.health.message) || null
          if (document.visibilityState !== 'hidden') {
            scheduleWatchdog(snap.refreshIntervalSec)
          }
          if (state.filtersHydrated && !state.hasSyncedInitialFilters) {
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
      if (action === 'toggle-filters') {
        state.filtersOpen = !state.filtersOpen
        render()
        return
      }
      if (action === 'set-view-mode') {
        const nextMode = normalizeViewMode(target.getAttribute('data-view-mode'))
        if (state.viewMode !== nextMode) {
          state.viewMode = nextMode
          persistPrefs()
          render()
          syncFiltersToWorker(true)
        }
        return
      }
      if (action === 'toggle-comp-group') {
        const slug = target.getAttribute('data-comp-slug')
        if (slug) {
          const currentlyExpanded = target.getAttribute('aria-expanded') === 'true'
          state.openCompetitions[slug] = !currentlyExpanded
          render()
        }
        return
      }
      if (action === 'comp-load-more') {
        const slug = target.getAttribute('data-comp-slug')
        if (slug) {
          const cur = Math.max(COMP_PAGE_STEP, Number(state.compVisibleLimits[slug] || COMP_PAGE_STEP))
          state.compVisibleLimits[slug] = cur + COMP_PAGE_STEP
          render()
        }
        return
      }
      if (action === 'comp-collapse') {
        const slug = target.getAttribute('data-comp-slug')
        if (slug) {
          state.compVisibleLimits[slug] = COMP_PAGE_STEP
          render()
        }
        return
      }
      if (action === 'set-status') {
        const nextStatus = target.getAttribute('data-status') || 'all'
        if (VALID_STATUS.has(nextStatus)) {
          state.status = state.status === nextStatus && nextStatus !== 'all' ? 'all' : nextStatus
          state.activeDockerContainer = null
          state.openCompetitions = Object.create(null)
          state.visibleLimit = PAGE_STEP
          persistPrefs()
          render()
          syncFiltersToWorker(true)
        }
        return
      }
      if (action === 'toggle-docker-strip') {
        const currentCollapsed =
          typeof state.dockerCollapsed === 'boolean' ? state.dockerCollapsed : true
        state.dockerCollapsed = !currentCollapsed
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
        state.openCompetitions = Object.create(null)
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
        state.openCompetitions = Object.create(null)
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
        state.openCompetitions = Object.create(null)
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
        state.openCompetitions = Object.create(null)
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
        state.openCompetitions = Object.create(null)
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
        if (snap.ok) {
          saveCachedSnapshot(snap)
        }
        state.error = snap.ok ? null : snap.error || (snap.health && snap.health.message) || null
        if (document.visibilityState !== 'hidden') {
          scheduleWatchdog(snap.refreshIntervalSec)
        }
        if (state.filtersHydrated && !state.hasSyncedInitialFilters) {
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

    async function hydratePersistedFilters() {
      if (!window.orca || !window.orca.plugin || typeof window.orca.plugin.request !== 'function') {
        state.filtersHydrated = true
        return
      }
      try {
        const persisted = await window.orca.plugin.request('rsi.filters', undefined, {
          timeoutMs: 4000
        })
        if (persisted && typeof persisted === 'object') {
          state.competition =
            typeof persisted.competition === 'string' && persisted.competition
              ? persisted.competition
              : 'all'
          state.account =
            typeof persisted.account === 'string' && persisted.account
              ? persisted.account
              : 'all'
          state.status = VALID_STATUS.has(persisted.status) ? persisted.status : 'all'
          state.search = typeof persisted.search === 'string' ? persisted.search : ''
          state.viewMode = normalizeViewMode(persisted.viewMode)
          state.hasSyncedInitialFilters = true
          state.lastSyncedFilterJson = JSON.stringify(buildFilterSyncPayload(state))
          persistPrefs()
          render()
        }
      } catch {
        // fallback cleanly to localStorage prefs
      } finally {
        state.filtersHydrated = true
      }
    }

    if (state.snapshot) {
      render()
    }

    void Promise.all([hydratePersistedFilters(), fetchSnapshot(false)]).then(() => {
      if (!state.hasSyncedInitialFilters) {
        state.hasSyncedInitialFilters = true
        syncFiltersToWorker(true, true)
      }
      render()
    })
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      PREFS_STORAGE_KEY,
      SNAPSHOT_STORAGE_KEY,
      SNAPSHOT_STORAGE_VERSION,
      MAX_CACHED_SNAPSHOT_CHARS,
      DEFAULT_FILTERS,
      PAGE_STEP,
      COMP_PAGE_STEP,
      escapeHtml,
      safeHttpUrl,
      normalizeViewMode,
      loadPrefs,
      savePrefs,
      loadCachedSnapshot,
      saveCachedSnapshot,
      formatCompactScore,
      formatSignedDelta,
      getVerdictMeta,
      isLiveRunningExperiment,
      countActiveRunningDocker,
      filterExperiments,
      computeKpiCounts,
      computeCompetitionAccountBests,
      resolveCompetitionAccountBests,
      buildCompetitionGroups,
      isCompetitionExpanded,
      buildFilterSyncPayload,
      renderBoardHtml
    }
  } else if (typeof document !== 'undefined') {
    startBrowserApp()
  }
})()
