import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, describe, test } from 'orca/testing'
import { SYNTHETIC_LIVE_SNAPSHOT, SYNTHETIC_SNAPSHOT, SYNTHETIC_ZH_SNAPSHOT } from './fixtures'
import {
  buildCompetitionGroups,
  DEFAULT_UI_FILTERS,
  filterExperiments,
  getVerdictMeta
} from './scoring'
import type { RsiBoardSnapshot, SotaVerdict } from './types'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const require = createRequire(import.meta.url)

const panelApp = require(resolve(ROOT, 'panel/app.js')) as {
  PREFS_STORAGE_KEY: string
  SNAPSHOT_STORAGE_KEY: string
  SNAPSHOT_STORAGE_VERSION: number
  MAX_CACHED_SNAPSHOT_CHARS: number
  PAGE_STEP: number
  COMP_PAGE_STEP: number
  escapeHtml: (v: unknown) => string
  safeHttpUrl: (v: unknown) => string | null
  loadPrefs: (storage?: { getItem: (k: string) => string | null }) => Record<string, unknown>
  savePrefs: (prefs: Record<string, unknown>, storage?: { setItem: (k: string, v: string) => void }) => void
  loadCachedSnapshot: (storage?: { getItem: (k: string) => string | null }) => RsiBoardSnapshot | null
  saveCachedSnapshot: (
    snapshot: RsiBoardSnapshot,
    storage?: { setItem: (k: string, v: string) => void }
  ) => boolean
  buildFilterSyncPayload: (uiState: Record<string, unknown>) => Record<string, unknown>
  filterExperiments: typeof filterExperiments
  buildCompetitionGroups: typeof buildCompetitionGroups
  getVerdictMeta: typeof getVerdictMeta
  renderBoardHtml: (
    snap: RsiBoardSnapshot,
    uiState: Record<string, unknown>,
    nowMs?: number
  ) => string
}

function collectMorphKeys(html: string): string[] {
  const keys: string[] = []
  const re = /data-morph-key="([^"]+)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) !== null) {
    keys.push(m[1])
  }
  return keys
}

describe('HTML panel CSP compliance, Matte Obsidian tokens, XSS safety, parity, and Plan A structure', () => {
  test('panel/index.html, panel/styles.css, and panel/app.js are 100% offline, CSP compliant, zero inline styles, and Matte Obsidian themed', () => {
    const html = readFileSync(resolve(ROOT, 'panel/index.html'), 'utf8')
    const css = readFileSync(resolve(ROOT, 'panel/styles.css'), 'utf8')
    const js = readFileSync(resolve(ROOT, 'panel/app.js'), 'utf8')

    // No external CDNs, Google fonts, inline scripts, inline styles, or inline event handlers
    assert.equal(/https?:\/\//i.test(html), false)
    assert.equal(/<script(?![^>]*src=)/i.test(html), false)
    assert.equal(/\son[a-z]+\s*=/i.test(html), false)
    assert.equal(/\sstyle\s*=/i.test(html), false)

    assert.equal(/https?:\/\//i.test(css), false)
    assert.equal(/@import/i.test(css), false)
    assert.match(css, /overflow-x:\s*hidden/)
    assert.match(css, /font-variant-numeric:\s*tabular-nums/)
    // Matte Obsidian tokens strictly scoped to html.dark
    assert.match(css, /html\.dark\s*\{[\s\S]*--rsi-bg:\s*#0b0c0e/i)
    assert.match(css, /--rsi-s1:\s*#121417/i)
    assert.match(css, /--rsi-s2:\s*#181a1f/i)
    assert.match(css, /--rsi-inset:\s*#0e1013/i)
    assert.match(css, /"SF Mono",\s*ui-monospace/)

    assert.equal(/\sonclick=|\sonerror=|\sonload=/i.test(js), false)
    assert.equal(/\sstyle="/i.test(js), false)
    assert.equal(/fonts\.googleapis|cdn\.jsdelivr|unpkg\.com/i.test(js), false)
  })

  test('matches src/scoring.ts filtering and verdict mapping 1:1', () => {
    const verdicts: SotaVerdict[] = ['beat', 'tied', 'behind', 'pending', 'local_only']
    for (const v of verdicts) {
      assert.deepEqual(panelApp.getVerdictMeta(v), getVerdictMeta(v))
    }

    const filterCases = [
      DEFAULT_UI_FILTERS,
      { ...DEFAULT_UI_FILTERS, competition: 'demo-tabular-2026' },
      { ...DEFAULT_UI_FILTERS, account: 'alice-main' },
      { ...DEFAULT_UI_FILTERS, status: 'running' as const },
      { ...DEFAULT_UI_FILTERS, status: 'beat' as const },
      { ...DEFAULT_UI_FILTERS, status: 'pending' as const },
      { ...DEFAULT_UI_FILTERS, status: 'pure_rsi' as const },
      { ...DEFAULT_UI_FILTERS, search: 'spectral gnn' }
    ]
    for (const f of filterCases) {
      assert.deepEqual(
        panelApp.filterExperiments(SYNTHETIC_SNAPSHOT.experiments, f).map((e) => e.id),
        filterExperiments(SYNTHETIC_SNAPSHOT.experiments, f).map((e) => e.id)
      )
      const liveCtx = {
        liveDockerAvailable: SYNTHETIC_LIVE_SNAPSHOT.liveDockerAvailable,
        liveDockerContainers: SYNTHETIC_LIVE_SNAPSHOT.liveDockerContainers
      }
      assert.deepEqual(
        panelApp
          .filterExperiments(
            SYNTHETIC_ZH_SNAPSHOT.experiments,
            f,
            liveCtx,
            SYNTHETIC_ZH_SNAPSHOT.competitions
          )
          .map((e) => e.id),
        filterExperiments(
          SYNTHETIC_ZH_SNAPSHOT.experiments,
          f,
          liveCtx,
          SYNTHETIC_ZH_SNAPSHOT.competitions
        ).map((e) => e.id)
      )
    }

    // Competition group sorting parity
    assert.deepEqual(
      panelApp
        .buildCompetitionGroups(SYNTHETIC_ZH_SNAPSHOT, SYNTHETIC_ZH_SNAPSHOT.experiments, DEFAULT_UI_FILTERS)
        .map((g) => g.slug),
      buildCompetitionGroups(SYNTHETIC_ZH_SNAPSHOT, SYNTHETIC_ZH_SNAPSHOT.experiments, DEFAULT_UI_FILTERS).map(
        (g) => g.slug
      )
    )
  })

  test('escapes XSS payloads in experiment titles, accounts, details, and blocks javascript: URLs', () => {
    assert.equal(panelApp.safeHttpUrl('https://kaggle.egguo.com/'), 'https://kaggle.egguo.com/')
    assert.equal(panelApp.safeHttpUrl('javascript:alert(1)'), null)
    assert.equal(panelApp.safeHttpUrl('data:text/html,<script>alert(1)</script>'), null)

    const xssSnap: RsiBoardSnapshot = {
      ...SYNTHETIC_SNAPSHOT,
      webUrl: 'javascript:alert(1)',
      accounts: [{ username: '<img src=x onerror=alert(1)>', role: 'main', label: '主号', count: 1 }],
      experiments: [
        {
          ...SYNTHETIC_SNAPSHOT.experiments[0],
          title: '<script>alert("xss")</script>',
          method_summary: '"><svg onload=alert(1)>',
          details: {
            ...SYNTHETIC_SNAPSHOT.experiments[0].details,
            failure_reason: '<img src=x onerror=alert(2)>'
          }
        }
      ]
    }

    const html = panelApp.renderBoardHtml(
      xssSnap,
      {
        ...DEFAULT_UI_FILTERS,
        filtersOpen: true,
        openDetails: { [xssSnap.experiments[0].id]: true }
      },
      Date.parse('2026-12-09T12:01:00Z')
    )

    assert.equal(/<script>alert/i.test(html), false)
    assert.equal(/<img src=x/i.test(html), false)
    assert.equal(/javascript:alert/i.test(html), false)
    assert.equal(/\sstyle="/i.test(html), false)
    assert.match(html, /&lt;script&gt;alert/)
    assert.match(html, /已同步主号/)
    assert.match(html, /OOF 就绪/)
    assert.match(html, /Pred 就绪/)
    assert.match(html, /OpenSOTA 衍生/)
  })

  test('renders Plan A 2-layer header, collapsible filter drawer, 3-cell hairline KPI strip, expandable drawers, degraded/boot states, and pagination', () => {
    const nowMs = Date.parse('2026-12-09T12:01:00Z')

    // Default state: filter drawer collapsed, 3-cell KPI strip visible, zero inline styles
    const defaultHtml = panelApp.renderBoardHtml(
      SYNTHETIC_SNAPSHOT,
      {
        ...DEFAULT_UI_FILTERS,
        openDetails: { 'sub:9000101': true }
      },
      nowMs
    )
    assert.match(defaultHtml, /data-action="toggle-filters"/)
    assert.equal(defaultHtml.includes('data-morph-key="filter-drawer"'), false)
    assert.match(defaultHtml, /data-morph-key="kpi-strip"/)
    assert.match(defaultHtml, /实验 \/ 提交/)
    assert.match(defaultHtml, /超 SOTA/)
    assert.match(defaultHtml, /在跑 Docker/)
    assert.match(defaultHtml, /rsi-drawer/)
    assert.match(defaultHtml, /spectral_tf_v4/)
    assert.match(defaultHtml, /synthetic-brain-v2/)
    assert.match(defaultHtml, /同赛题账号最优对比/)
    assert.match(defaultHtml, /\+0\.011/)
    assert.match(defaultHtml, /-0\.004/)
    assert.equal(/\sstyle="/i.test(defaultHtml), false)

    // Expanded filter drawer surfaces dynamic account pills, competition select, status filters & search
    const filterOpenHtml = panelApp.renderBoardHtml(
      SYNTHETIC_SNAPSHOT,
      {
        ...DEFAULT_UI_FILTERS,
        filtersOpen: true
      },
      nowMs
    )
    assert.match(filterOpenHtml, /data-morph-key="filter-drawer"/)
    assert.match(filterOpenHtml, /alice-main/)
    assert.match(filterOpenHtml, /bob-test/)
    assert.match(filterOpenHtml, /data-filter="competition"/)
    assert.match(filterOpenHtml, /data-role="search"/)
    const filterOpenKeys = collectMorphKeys(filterOpenHtml)
    assert.equal(new Set(filterOpenKeys).size, filterOpenKeys.length)

    // api_not_ready state renders friendly boot state
    const notReadySnap: RsiBoardSnapshot = {
      ...SYNTHETIC_SNAPSHOT,
      ok: false,
      stale: false,
      health: { state: 'api_not_ready', httpStatus: 401, message: 'HTTP 401: not ready' },
      error: 'HTTP 401: not ready'
    }
    const nrHtml = panelApp.renderBoardHtml(notReadySnap, { ...DEFAULT_UI_FILTERS }, nowMs)
    assert.match(nrHtml, /尚未上线/)
    assert.match(nrHtml, /重试连接/)

    // Degraded state renders banner while preserving cached experiment rows
    const degradedSnap: RsiBoardSnapshot = {
      ...SYNTHETIC_SNAPSHOT,
      ok: false,
      stale: true,
      health: { state: 'degraded', httpStatus: 502, message: 'HTTP 502' },
      error: 'HTTP 502'
    }
    const degHtml = panelApp.renderBoardHtml(degradedSnap, { ...DEFAULT_UI_FILTERS }, nowMs)
    assert.match(degHtml, /当前展示上次成功缓存/)
    assert.match(degHtml, /Pure RSI Spectral V4 Multi-Modal Blend/)

    // Pagination button renders in timeline mode when filtered items exceed PAGE_STEP (40)
    const manyExperiments = Array.from({ length: 48 }, (_, idx) => ({
      ...SYNTHETIC_SNAPSHOT.experiments[0],
      id: `sub:page-${idx}`,
      title: `Paged Exp ${idx}`
    }))
    const pagedTimelineHtml = panelApp.renderBoardHtml(
      { ...SYNTHETIC_SNAPSHOT, experiments: manyExperiments },
      { ...DEFAULT_UI_FILTERS, viewMode: 'timeline', visibleLimit: 40 },
      nowMs
    )
    assert.match(pagedTimelineHtml, /显示更多（剩余 8 条）/)

    // Per-competition pagination renders in grouped mode when competition exceeds COMP_PAGE_STEP (12)
    const pagedGroupedHtml = panelApp.renderBoardHtml(
      { ...SYNTHETIC_SNAPSHOT, experiments: manyExperiments },
      { ...DEFAULT_UI_FILTERS, viewMode: 'grouped' },
      nowMs
    )
    assert.match(pagedGroupedHtml, /展开其余 36 条/)
  })

  test('renders quiet micro-square status badges, null-account local fallback, and large integer scores cleanly', () => {
    const nowMs = Date.parse('2026-12-09T12:01:00Z')
    const edgeSnap: RsiBoardSnapshot = {
      ...SYNTHETIC_SNAPSHOT,
      experiments: [
        {
          ...SYNTHETIC_SNAPSHOT.experiments[5],
          id: 'run:rsi-live-running',
          account: null,
          account_role: 'unknown',
          account_label: '其他',
          status: 'running',
          cv_score: 124913,
          details: {
            ...SYNTHETIC_SNAPSHOT.experiments[5].details,
            failure_reason: null
          }
        },
        {
          ...SYNTHETIC_SNAPSHOT.experiments[5],
          id: 'run:rsi-failed-local',
          account: null,
          account_role: 'unknown',
          account_label: '其他',
          status: 'failed'
        },
        {
          ...SYNTHETIC_SNAPSHOT.experiments[2],
          id: 'sub:local-manifest',
          source_type: 'manifest_submission',
          status: 'local',
          public_score: null,
          private_score: null,
          delta_open_sota: null,
          sota_verdict: 'local_only'
        }
      ]
    }

    const html = panelApp.renderBoardHtml(
      edgeSnap,
      { ...DEFAULT_UI_FILTERS, openCompetitions: { 'demo-spectral-2026': true } },
      nowMs
    )
    assert.match(html, /rsi-st is-running/)
    assert.match(html, /在跑/)
    assert.match(html, /rsi-st is-failed/)
    assert.match(html, /失败/)
    assert.match(html, />124913</)
    // Null account with unknown/其他 falls back to 本地 label
    assert.equal(html.includes('title="其他"'), false)
    assert.match(html, /title="本地"/)
  })

  test('renders KPI Docker cell, expandable global Docker drawer, stale false-positive suppression, XSS escape, and unique morph keys', () => {
    const nowMs = Date.parse('2026-12-09T12:01:00Z')

    // 1. Default collapsed Docker drawer: KPI cell shows 2 容器, global drawer hidden
    const collapsedHtml = panelApp.renderBoardHtml(
      SYNTHETIC_LIVE_SNAPSHOT,
      { ...DEFAULT_UI_FILTERS, viewMode: 'timeline' },
      nowMs
    )
    assert.match(collapsedHtml, /<span class="rsi-docker-count">2<\/span>/)
    assert.match(collapsedHtml, /仅在跑/)
    assert.equal(collapsedHtml.includes('data-morph-key="live-docker-drawer"'), false)
    assert.equal(/\bNaN\b|\bundefined\b/.test(collapsedHtml), false)

    // 2. Expanded global Docker drawer shows container details
    const expandedDockerHtml = panelApp.renderBoardHtml(
      SYNTHETIC_LIVE_SNAPSHOT,
      { ...DEFAULT_UI_FILTERS, viewMode: 'timeline', dockerCollapsed: false },
      nowMs
    )
    assert.match(expandedDockerHtml, /data-morph-key="live-docker-drawer"/)
    assert.match(expandedDockerHtml, /在跑 RSI Docker 容器 \(2\)/)
    assert.match(expandedDockerHtml, /rsi-spectral-gpu0/)
    assert.match(expandedDockerHtml, /GPU 0/)
    assert.match(expandedDockerHtml, /R3 · train/)
    assert.match(expandedDockerHtml, /Up 1h 24m/)
    assert.match(expandedDockerHtml, /synthetic-brain-v2 \/ synthetic-worker-fast/)
    const liveKeys = collectMorphKeys(expandedDockerHtml)
    assert.equal(new Set(liveKeys).size, liveKeys.length)

    // 3. Stale log-mtime status='running' does NOT show running badge when liveDockerAvailable=true & empty containers
    const staleSnap: RsiBoardSnapshot = {
      ...SYNTHETIC_LIVE_SNAPSHOT,
      runningDockerCount: 0,
      liveDockerContainers: [],
      experiments: [
        {
          ...SYNTHETIC_LIVE_SNAPSHOT.experiments[5],
          status: 'running'
        }
      ]
    }
    const staleHtml = panelApp.renderBoardHtml(
      staleSnap,
      { ...DEFAULT_UI_FILTERS, viewMode: 'timeline' },
      nowMs
    )
    assert.equal(staleHtml.includes('rsi-st is-running'), false)
    assert.match(staleHtml, /<span class="rsi-docker-count">0<\/span>/)
    assert.equal(staleHtml.includes('rsi-docker-list'), false)

    // 4. Pre-Item-226 snapshot without live_docker_containers renders cleanly with 0 and zero NaN/undefined/duplicate keys
    const pre226Html = panelApp.renderBoardHtml(SYNTHETIC_SNAPSHOT, { ...DEFAULT_UI_FILTERS }, nowMs)
    assert.match(pre226Html, /<span class="rsi-docker-count">0<\/span>/)
    assert.equal(pre226Html.includes('rsi-docker-list'), false)
    assert.equal(/\bNaN\b|\bundefined\b/.test(pre226Html), false)
    const preKeys = collectMorphKeys(pre226Html)
    assert.equal(new Set(preKeys).size, preKeys.length)

    // 5. XSS payloads in live_docker_containers are strictly escaped
    const xssDockerSnap: RsiBoardSnapshot = {
      ...SYNTHETIC_LIVE_SNAPSHOT,
      liveDockerContainers: [
        {
          ...SYNTHETIC_LIVE_SNAPSHOT.liveDockerContainers[0],
          container_name: '<script>alert("docker")</script>',
          competition_title: '"><img src=x onerror=alert(9)>',
          gpu_slot: '<b>GPU</b>',
          current_stage: '<svg onload=alert(3)>',
          brain_model: '<script>x</script>'
        }
      ]
    }
    const xssDockerHtml = panelApp.renderBoardHtml(
      xssDockerSnap,
      { ...DEFAULT_UI_FILTERS, viewMode: 'timeline', dockerCollapsed: false },
      nowMs
    )
    assert.equal(/<script>alert/i.test(xssDockerHtml), false)
    assert.equal(/<img src=x/i.test(xssDockerHtml), false)
    assert.equal(/<svg onload=/i.test(xssDockerHtml), false)
    assert.match(xssDockerHtml, /&lt;script&gt;alert/)
  })

  test('renders Plan A grouped accordion with 2-line headers, zh_summary, account_bests, scoped Docker models, CV|LB|Δ OS alignment, and XSS protection', () => {
    const nowMs = Date.parse('2026-12-09T12:01:00Z')

    // Default grouped mode: #1 competition (demo-spectral-2026, 2 running dockers) auto-expanded, #2 collapsed
    const groupedHtml = panelApp.renderBoardHtml(
      SYNTHETIC_ZH_SNAPSHOT,
      {
        ...DEFAULT_UI_FILTERS,
        openDetails: { 'sub:9000101': true }
      },
      nowMs
    )
    assert.match(groupedHtml, /按赛题/)
    assert.match(groupedHtml, /时间线/)
    assert.match(groupedHtml, /data-morph-key="comp-group:demo-spectral-2026"/)
    assert.match(groupedHtml, /data-morph-key="comp-body:demo-spectral-2026"/)
    assert.equal(groupedHtml.includes('data-morph-key="comp-body:demo-tabular-2026"'), false)
    // Competition 2-line header: running micro-square + zh_summary + count
    assert.match(groupedHtml, /2容器/)
    assert.match(groupedHtml, /4 项/)
    assert.match(groupedHtml, /谱图多模态融合已突破 OpenSOTA/)
    assert.match(groupedHtml, /下一步/)
    // Column header CV | LB | Δ OS
    assert.match(groupedHtml, /<span>CV<\/span>/)
    assert.match(groupedHtml, /<span>LB<\/span>/)
    assert.match(groupedHtml, /<span>Δ OS<\/span>/)
    // Multi-account bests capsules (both in comp body & detail drawer with distinct morph keys)
    assert.match(groupedHtml, /data-morph-key="comp-acct:demo-spectral-2026:alice-main"/)
    assert.match(groupedHtml, /data-morph-key="drawer-acct:sub:9000101:alice-main"/)
    assert.match(groupedHtml, /LB 0\.542/)
    assert.match(groupedHtml, /CV 0\.741/)
    // Scoped Docker row shows non-truncated Brain & Worker models
    assert.match(groupedHtml, /Brain: synthetic-brain-pro-longname/)
    assert.match(groupedHtml, /Worker: synthetic-worker-qwen-35b-a3b/)
    // Experiment zh_summary front + original English title inside drawer
    assert.match(groupedHtml, /纯 RSI 谱图多模态 12 模型融合突破 SOTA/)
    assert.match(groupedHtml, /公榜 0\.542 超越 OpenSOTA \+0\.011/)
    assert.match(groupedHtml, /原始标题/)
    assert.match(groupedHtml, /Pure RSI Spectral V4 Multi-Modal Blend/)
    assert.equal(/\bNaN\b|\bundefined\b/.test(groupedHtml), false)
    const groupedKeys = collectMorphKeys(groupedHtml)
    assert.equal(new Set(groupedKeys).size, groupedKeys.length)

    // Even when global Docker drawer AND filter drawer are ALSO expanded alongside grouped view, every morph key remains strictly unique
    const allOpenHtml = panelApp.renderBoardHtml(
      SYNTHETIC_ZH_SNAPSHOT,
      {
        ...DEFAULT_UI_FILTERS,
        filtersOpen: true,
        dockerCollapsed: false,
        openDetails: { 'sub:9000101': true }
      },
      nowMs
    )
    const allKeys = collectMorphKeys(allOpenHtml)
    assert.equal(new Set(allKeys).size, allKeys.length)

    // Timeline mode also uses 2-line Linear rows and surfaces zh_summary & drawer account_bests cleanly
    const timelineHtml = panelApp.renderBoardHtml(
      SYNTHETIC_ZH_SNAPSHOT,
      { ...DEFAULT_UI_FILTERS, viewMode: 'timeline', openDetails: { 'sub:9000101': true } },
      nowMs
    )
    assert.match(timelineHtml, /纯 RSI 谱图多模态 12 模型融合突破 SOTA/)
    assert.match(timelineHtml, /嵌套 OOF 目标编码 \+ 三路 GBDT Ridge 堆叠/)
    assert.match(timelineHtml, /同赛题账号最优对比/)
    assert.equal(/\bNaN\b|\bundefined\b/.test(timelineHtml), false)
    const timelineKeys = collectMorphKeys(timelineHtml)
    assert.equal(new Set(timelineKeys).size, timelineKeys.length)

    // Prefs persistence defaults to grouped and preserves timeline
    const mem: Record<string, string> = {}
    const fakeStorage = {
      getItem: (k: string) => mem[k] ?? null,
      setItem: (k: string, v: string) => {
        mem[k] = v
      }
    }
    assert.equal(panelApp.loadPrefs(fakeStorage).viewMode, 'grouped')
    panelApp.savePrefs({ ...DEFAULT_UI_FILTERS, viewMode: 'timeline' }, fakeStorage)
    assert.equal(panelApp.loadPrefs(fakeStorage).viewMode, 'timeline')
    assert.equal(panelApp.buildFilterSyncPayload({ viewMode: 'timeline' }).viewMode, 'timeline')
    assert.equal(panelApp.buildFilterSyncPayload({}).viewMode, 'grouped')

    // Filtered competition header counts reflect matched rows cleanly
    const beatFilteredHtml = panelApp.renderBoardHtml(
      SYNTHETIC_ZH_SNAPSHOT,
      { ...DEFAULT_UI_FILTERS, status: 'beat' },
      nowMs
    )
    assert.match(beatFilteredHtml, /1 项/)
    assert.match(beatFilteredHtml, /1 条实验 · 1 条已提交/)
    assert.equal(beatFilteredHtml.includes('1 条实验 · 2 条已提交'), false)

    // XSS payloads in zh_summary and account_bests are escaped
    const xssZhSnap: RsiBoardSnapshot = {
      ...SYNTHETIC_ZH_SNAPSHOT,
      competitions: SYNTHETIC_ZH_SNAPSHOT.competitions.map((c, idx) =>
        idx === 0
          ? {
              ...c,
              zh_summary: {
                overview: '<script>alert("zh-comp")</script>',
                key_routes: ['<img src=x onerror=alert(1)>'],
                next_focus: '<svg onload=alert(2)>'
              }
            }
          : c
      ),
      experiments: SYNTHETIC_ZH_SNAPSHOT.experiments.map((e, idx) =>
        idx === 0
          ? {
              ...e,
              zh_summary: {
                headline: '<script>alert("zh-exp")</script>',
                method: '"><img src=x onerror=alert(3)>',
                takeaway: '<svg onload=alert(4)>'
              }
            }
          : e
      )
    }
    const xssZhHtml = panelApp.renderBoardHtml(xssZhSnap, { ...DEFAULT_UI_FILTERS }, nowMs)
    assert.equal(/<script>alert/i.test(xssZhHtml), false)
    assert.equal(/<img src=x/i.test(xssZhHtml), false)
    assert.equal(/<svg onload=/i.test(xssZhHtml), false)
    assert.match(xssZhHtml, /&lt;script&gt;alert\(&quot;zh-comp&quot;\)/)
    assert.match(xssZhHtml, /&lt;script&gt;alert\(&quot;zh-exp&quot;\)/)
  })

  test('supports versioned localStorage snapshot pre-render with capacity guard and parallel Promise.all boot', () => {
    const js = readFileSync(resolve(ROOT, 'panel/app.js'), 'utf8')
    assert.match(js, /Promise\.all\(\[hydratePersistedFilters\(\),\s*fetchSnapshot\(false\)\]\)/)
    assert.equal(panelApp.SNAPSHOT_STORAGE_KEY, 'rsi_board_snapshot_cache_v1')
    assert.equal(panelApp.SNAPSHOT_STORAGE_VERSION, 1)

    const bag = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => bag.get(k) ?? null,
      setItem: (k: string, v: string) => {
        bag.set(k, v)
      }
    }

    assert.equal(panelApp.loadCachedSnapshot(fakeStorage), null)
    assert.equal(panelApp.saveCachedSnapshot(SYNTHETIC_LIVE_SNAPSHOT, fakeStorage), true)
    const loaded = panelApp.loadCachedSnapshot(fakeStorage)
    assert.ok(loaded)
    assert.equal(loaded?.experiments.length, SYNTHETIC_LIVE_SNAPSHOT.experiments.length)

    // Version mismatch returns null cleanly
    bag.set(
      panelApp.SNAPSHOT_STORAGE_KEY,
      JSON.stringify({ version: 999, snapshot: SYNTHETIC_LIVE_SNAPSHOT })
    )
    assert.equal(panelApp.loadCachedSnapshot(fakeStorage), null)

    // Non-ok snapshot is not cached
    assert.equal(
      panelApp.saveCachedSnapshot({ ...SYNTHETIC_LIVE_SNAPSHOT, ok: false }, fakeStorage),
      false
    )

    // Quota / storage exception is caught safely
    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      }
    }
    assert.equal(panelApp.saveCachedSnapshot(SYNTHETIC_LIVE_SNAPSHOT, throwingStorage), false)
    assert.equal(panelApp.loadCachedSnapshot(throwingStorage), null)

    // Oversized payload is rejected by capacity guard
    const hugeSnap: RsiBoardSnapshot = {
      ...SYNTHETIC_LIVE_SNAPSHOT,
      error: 'z'.repeat(panelApp.MAX_CACHED_SNAPSHOT_CHARS + 1024)
    }
    assert.equal(panelApp.saveCachedSnapshot(hugeSnap, fakeStorage), false)
  })
})
