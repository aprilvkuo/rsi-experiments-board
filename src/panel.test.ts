import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assert, describe, test } from 'orca/testing'
import { SYNTHETIC_SNAPSHOT } from './fixtures'
import { DEFAULT_UI_FILTERS, filterExperiments, getVerdictMeta } from './scoring'
import type { RsiBoardSnapshot, SotaVerdict } from './types'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(__dirname, '..')
const require = createRequire(import.meta.url)

const panelApp = require(resolve(ROOT, 'panel/app.js')) as {
  PREFS_STORAGE_KEY: string
  PAGE_STEP: number
  escapeHtml: (v: unknown) => string
  safeHttpUrl: (v: unknown) => string | null
  filterExperiments: typeof filterExperiments
  getVerdictMeta: typeof getVerdictMeta
  renderBoardHtml: (
    snap: RsiBoardSnapshot,
    uiState: Record<string, unknown>,
    nowMs?: number
  ) => string
}

describe('HTML panel CSP compliance, XSS safety, parity, and 420px structure', () => {
  test('panel/index.html, panel/styles.css, and panel/app.js are 100% offline & CSP compliant', () => {
    const html = readFileSync(resolve(ROOT, 'panel/index.html'), 'utf8')
    const css = readFileSync(resolve(ROOT, 'panel/styles.css'), 'utf8')
    const js = readFileSync(resolve(ROOT, 'panel/app.js'), 'utf8')

    // No external CDNs, Google fonts, inline scripts, or inline event handlers
    assert.equal(/https?:\/\//i.test(html), false)
    assert.equal(/<script(?![^>]*src=)/i.test(html), false)
    assert.equal(/\son[a-z]+\s*=/i.test(html), false)

    assert.equal(/https?:\/\//i.test(css), false)
    assert.equal(/@import/i.test(css), false)
    assert.match(css, /overflow-x:\s*hidden/)
    assert.match(css, /font-variant-numeric:\s*tabular-nums/)

    assert.equal(/\sonclick=|\sonerror=|\sonload=/i.test(js), false)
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
    }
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
        openDetails: { [xssSnap.experiments[0].id]: true }
      },
      Date.parse('2026-12-09T12:01:00Z')
    )

    assert.equal(/<script>alert/i.test(html), false)
    assert.equal(/<img src=x/i.test(html), false)
    assert.equal(/javascript:alert/i.test(html), false)
    assert.match(html, /&lt;script&gt;alert/)
    assert.match(html, /已同步主号/)
    assert.match(html, /OOF 就绪/)
    assert.match(html, /Pred 就绪/)
    assert.match(html, /OpenSOTA 衍生/)
  })

  test('renders dynamic account pills, expandable drawers, degraded & api_not_ready states, and pagination', () => {
    const nowMs = Date.parse('2026-12-09T12:01:00Z')
    const healthyHtml = panelApp.renderBoardHtml(
      SYNTHETIC_SNAPSHOT,
      {
        ...DEFAULT_UI_FILTERS,
        openDetails: { 'sub:9000101': true }
      },
      nowMs
    )
    assert.match(healthyHtml, /alice-main/)
    assert.match(healthyHtml, /bob-test/)
    assert.match(healthyHtml, /rsi-drawer/)
    assert.match(healthyHtml, /spectral_tf_v4/)
    assert.match(healthyHtml, /synthetic-brain-v2/)
    assert.match(healthyHtml, /\+0\.011/)
    assert.match(healthyHtml, /-0\.004/)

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

    // Degraded state renders banner while preserving cached experiment cards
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

    // Pagination button renders when filtered items exceed PAGE_STEP (40)
    const manyExperiments = Array.from({ length: 48 }, (_, idx) => ({
      ...SYNTHETIC_SNAPSHOT.experiments[0],
      id: `sub:page-${idx}`,
      title: `Paged Exp ${idx}`
    }))
    const pagedHtml = panelApp.renderBoardHtml(
      { ...SYNTHETIC_SNAPSHOT, experiments: manyExperiments },
      { ...DEFAULT_UI_FILTERS, visibleLimit: 40 },
      nowMs
    )
    assert.match(pagedHtml, /显示更多（剩余 8 条）/)
  })

  test('renders running/failed status badges, null-account local chip, and large integer scores cleanly', () => {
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

    const html = panelApp.renderBoardHtml(edgeSnap, { ...DEFAULT_UI_FILTERS }, nowMs)
    assert.match(html, /rsi-source-pill is-running/)
    assert.match(html, /RSI 运行中/)
    assert.match(html, /rsi-source-pill is-failed/)
    assert.match(html, /RSI 失败/)
    assert.match(html, />124913</)
    // Null account with unknown/其他 falls back to 本地 chip
    assert.equal(html.includes('title="其他"'), false)
    assert.match(html, /title="本地"/)
  })
})
