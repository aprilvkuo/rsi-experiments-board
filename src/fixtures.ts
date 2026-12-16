import { enforceSnapshotPayloadBudget, MAX_SNAPSHOT_BYTES, normalizeRsiPayload } from './probe'
import type { LiveDockerContainer, RsiBoardSnapshot, RsiExperiment } from './types'

export const SYNTHETIC_API_PAYLOAD = {
  schema_version: 1,
  generated_at: '2026-12-09T12:00:00Z',
  sources: {
    manifest_rows: 18,
    ledger_rows: 24,
    ledger_parse_warnings: 0,
    runs_scanned: 6,
    db_available: true
  },
  accounts: [
    { username: 'alice-main', role: 'main', label: '主号', count: 3 },
    { username: 'bob-test', role: 'test', label: '测试号', count: 2 },
    { username: 'carol-test', role: 'test', label: '测试号', count: 1 },
    { username: 'dave-test', role: 'test', label: '测试号', count: 1 }
  ],
  competitions: [
    {
      slug: 'demo-spectral-2026',
      title: 'Demo Spectral 2026',
      metric: 'MRR@25',
      direction: 'maximize',
      open_sota_score: 0.531,
      main_best_score: 0.542,
      all_own_best_score: 0.542,
      all_own_best_account: 'alice-main',
      count: 4,
      submitted_count: 3,
      pending_count: 1
    },
    {
      slug: 'demo-tabular-2026',
      title: 'Demo Tabular 2026',
      metric: 'RMSE',
      direction: 'minimize',
      open_sota_score: 0.142,
      main_best_score: 0.142,
      all_own_best_score: 0.138,
      all_own_best_account: 'bob-test',
      count: 3,
      submitted_count: 2,
      pending_count: 0
    }
  ],
  summary: {
    total: 7,
    submitted: 5,
    pending: 1,
    local_only: 2,
    beats_opensota: 2,
    pure_rsi_runs: 2,
    by_account: {
      'alice-main': 3,
      'bob-test': 2,
      'carol-test': 1,
      'dave-test': 1
    },
    by_source: {
      pure_rsi_container: 2,
      manifest_submission: 3,
      local_experiment: 2
    }
  },
  experiments: [
    {
      id: 'sub:9000101',
      timestamp: '2026-12-09T11:50:00Z',
      competition: 'demo-spectral-2026',
      competition_title: 'Demo Spectral 2026',
      metric: 'MRR@25',
      direction: 'maximize',
      account: 'alice-main',
      account_role: 'main',
      account_label: '主号',
      source_type: 'pure_rsi_container',
      run_id: 'rsi-spectral-v4-blend',
      submission_ref: '9000101',
      title: 'Pure RSI Spectral V4 Multi-Modal Blend',
      method_summary: '12-model spectral transformer + GNN + rank calibration post-processing',
      model_families: ['transformer', 'gnn', 'mlp', 'catboost', 'lgbm'],
      optimization_tags: ['ensemble', 'rank-cal', 'cv-5fold'],
      cv_score: 0.7351,
      cv_scheme: '5-fold scaffold',
      public_score: 0.542,
      private_score: null,
      open_sota_score: 0.531,
      delta_open_sota: 0.011,
      sota_verdict: 'beat',
      rank: 4,
      total_teams: 612,
      status: 'complete',
      is_opensota_derived: true,
      oof_exists: true,
      pred_exists: true,
      brain_model: 'synthetic-brain-v2',
      worker_model: 'synthetic-worker-fast',
      harness_id: 'rsi-harness-01',
      details: {
        description: 'End-to-end RSI autonomous search iteration with spectral peak augmentation.',
        notes_excerpt: 'Outperformed baseline across all 5 folds with zero leakage.',
        hypothesis: 'Combining graph fingerprints with continuous peak embeddings boosts top-25 recall.',
        failure_reason: null,
        ensemble_weights: {
          spectral_tf_v4: 0.45,
          gnn_mol_v2: 0.35,
          mlp_residual: 0.2
        },
        hardware: '2x H100 80GB',
        commit_id: 'abc1234',
        synced_to_main: true
      }
    },
    {
      id: 'sub:9000102',
      timestamp: '2026-12-09T11:30:00Z',
      competition: 'demo-spectral-2026',
      competition_title: 'Demo Spectral 2026',
      metric: 'MRR@25',
      direction: 'maximize',
      account: 'bob-test',
      account_role: 'test',
      account_label: '测试号',
      source_type: 'manifest_submission',
      run_id: 'spectral-probe-pending',
      submission_ref: '9000102',
      title: 'Spectral Reranker Candidate (Scoring)',
      method_summary: 'Two-stage pairwise reranker trained on hard negatives',
      model_families: ['transformer'],
      optimization_tags: ['rerank', 'hard-neg'],
      cv_score: 0.741,
      cv_scheme: '5-fold scaffold',
      public_score: null,
      private_score: null,
      open_sota_score: 0.531,
      delta_open_sota: null,
      sota_verdict: 'pending',
      rank: null,
      total_teams: null,
      status: 'pending',
      is_opensota_derived: false,
      oof_exists: true,
      pred_exists: true,
      brain_model: null,
      worker_model: null,
      harness_id: null,
      details: {
        description: 'Submitted to cloud leaderboard; awaiting final scoring.',
        notes_excerpt: null,
        hypothesis: 'Pairwise margin loss improves top-5 ordering.',
        failure_reason: null,
        ensemble_weights: {},
        hardware: '1x A100 80GB',
        commit_id: 'def5678',
        synced_to_main: false
      }
    },
    {
      id: 'sub:9000103',
      timestamp: '2026-12-09T10:45:00Z',
      competition: 'demo-tabular-2026',
      competition_title: 'Demo Tabular 2026',
      metric: 'RMSE',
      direction: 'minimize',
      account: 'bob-test',
      account_role: 'test',
      account_label: '测试号',
      source_type: 'manifest_submission',
      run_id: 'tab-gbdt-stack-v3',
      submission_ref: '9000103',
      title: 'Tabular Target-Encoded GBDT Stack',
      method_summary: 'Out-of-fold target encoding + Ridge meta-learner over LightGBM/CatBoost/XGB',
      model_families: ['lgbm', 'catboost', 'xgboost'],
      optimization_tags: ['stacking', 'target-enc'],
      cv_score: 0.1365,
      cv_scheme: '10-fold stratified',
      public_score: 0.138,
      private_score: 0.1378,
      open_sota_score: 0.142,
      delta_open_sota: -0.004,
      sota_verdict: 'beat',
      rank: 2,
      total_teams: 480,
      status: 'complete',
      is_opensota_derived: false,
      oof_exists: true,
      pred_exists: true,
      brain_model: null,
      worker_model: null,
      harness_id: null,
      details: {
        description: 'Lower RMSE is better; beats OpenSOTA by 0.004.',
        notes_excerpt: 'Stable across public and private splits.',
        hypothesis: 'Nested OOF target encoding reduces overfitting on rare categories.',
        failure_reason: null,
        ensemble_weights: { lgbm: 0.5, catboost: 0.3, xgboost: 0.2 },
        hardware: '1x RTX 4090',
        commit_id: '789abcd',
        synced_to_alice: true
      }
    },
    {
      id: 'sub:9000104',
      timestamp: '2026-12-09T09:20:00Z',
      competition: 'demo-tabular-2026',
      competition_title: 'Demo Tabular 2026',
      metric: 'RMSE',
      direction: 'minimize',
      account: 'alice-main',
      account_role: 'main',
      account_label: '主号',
      source_type: 'manifest_submission',
      run_id: 'tab-baseline-tie',
      submission_ref: '9000104',
      title: 'Tabular Clean Baseline Reproduction',
      method_summary: 'Reproduced OpenSOTA tabular feature pipeline',
      model_families: ['lgbm'],
      optimization_tags: ['baseline'],
      cv_score: 0.1419,
      cv_scheme: '10-fold stratified',
      public_score: 0.142,
      private_score: null,
      open_sota_score: 0.142,
      delta_open_sota: 0,
      sota_verdict: 'tied',
      rank: 15,
      total_teams: 480,
      status: 'complete',
      is_opensota_derived: true,
      oof_exists: true,
      pred_exists: true,
      brain_model: null,
      worker_model: null,
      harness_id: null,
      details: {
        description: 'Exact parity with public baseline.',
        notes_excerpt: null,
        hypothesis: null,
        failure_reason: null,
        ensemble_weights: {},
        hardware: '1x RTX 4090',
        commit_id: '1112223',
        synced_to_main: true
      }
    },
    {
      id: 'sub:9000105',
      timestamp: '2026-12-09T08:10:00Z',
      competition: 'demo-spectral-2026',
      competition_title: 'Demo Spectral 2026',
      metric: 'MRR@25',
      direction: 'maximize',
      account: 'carol-test',
      account_role: 'test',
      account_label: '测试号',
      source_type: 'manifest_submission',
      run_id: 'spectral-mlp-only',
      submission_ref: '9000105',
      title: 'Spectral Lightweight MLP Ablation',
      method_summary: 'Single residual MLP without attention blocks',
      model_families: ['mlp'],
      optimization_tags: ['ablation'],
      cv_score: 0.7012,
      cv_scheme: '5-fold scaffold',
      public_score: 0.525,
      private_score: null,
      open_sota_score: 0.531,
      delta_open_sota: -0.006,
      sota_verdict: 'behind',
      rank: 42,
      total_teams: 612,
      status: 'complete',
      is_opensota_derived: false,
      oof_exists: true,
      pred_exists: false,
      brain_model: null,
      worker_model: null,
      harness_id: null,
      details: {
        description: 'Fast ablation to verify MLP standalone lift.',
        notes_excerpt: 'Useful for diversity in blends despite lower solo LB.',
        hypothesis: 'Fast MLP adds orthogonal errors.',
        failure_reason: null,
        ensemble_weights: {},
        hardware: '1x RTX 4090',
        commit_id: '3334445',
        synced_to_main: false
      }
    },
    {
      id: 'run:rsi-local-006',
      timestamp: '2026-12-09T07:05:00Z',
      competition: 'demo-spectral-2026',
      competition_title: 'Demo Spectral 2026',
      metric: 'MRR@25',
      direction: 'maximize',
      account: 'alice-main',
      account_role: 'main',
      account_label: '主号',
      source_type: 'pure_rsi_container',
      run_id: 'rsi-local-006',
      submission_ref: null,
      title: 'Pure RSI Contrastive Pretrain Local Trial',
      method_summary: 'Self-supervised masked spectrum pretraining before fine-tune',
      model_families: ['transformer'],
      optimization_tags: ['ssl', 'pretrain'],
      cv_score: 0.719,
      cv_scheme: '5-fold scaffold',
      public_score: null,
      private_score: null,
      open_sota_score: 0.531,
      delta_open_sota: null,
      sota_verdict: 'local_only',
      rank: null,
      total_teams: null,
      status: 'failed',
      is_opensota_derived: false,
      oof_exists: false,
      pred_exists: false,
      brain_model: 'synthetic-brain-v2',
      worker_model: 'synthetic-worker-fast',
      harness_id: 'rsi-harness-02',
      details: {
        description: 'Aborted on fold 4 due to NaN loss under fp16.',
        notes_excerpt: 'Switch to bf16 before re-running.',
        hypothesis: 'Masked spectrum modeling improves rare-peak representation.',
        failure_reason: 'AMP fp16 gradient overflow at epoch 12 fold 4',
        ensemble_weights: {},
        hardware: '2x H100 80GB',
        commit_id: '5556667',
        synced_to_main: false
      }
    },
    {
      id: 'run:local-tab-007',
      timestamp: '2026-12-09T06:00:00Z',
      competition: 'demo-tabular-2026',
      competition_title: 'Demo Tabular 2026',
      metric: 'RMSE',
      direction: 'minimize',
      account: 'dave-test',
      account_role: 'test',
      account_label: '测试号',
      source_type: 'local_experiment',
      run_id: 'local-tab-007',
      submission_ref: null,
      title: 'Tabular TabNet Local Feature Sweep',
      method_summary: 'Feature interaction polynomial expansion + TabNet',
      model_families: ['tabnet'],
      optimization_tags: ['fe-sweep'],
      cv_score: 0.1455,
      cv_scheme: '10-fold stratified',
      public_score: null,
      private_score: null,
      open_sota_score: 0.142,
      delta_open_sota: null,
      sota_verdict: 'local_only',
      rank: null,
      total_teams: null,
      status: 'complete',
      is_opensota_derived: false,
      oof_exists: true,
      pred_exists: false,
      brain_model: null,
      worker_model: null,
      harness_id: null,
      details: {
        description: 'Local CV exploration only.',
        notes_excerpt: null,
        hypothesis: null,
        failure_reason: null,
        ensemble_weights: {},
        hardware: '1x RTX 4090',
        commit_id: null,
        synced_to_main: false
      }
    }
  ]
}

export const SYNTHETIC_SNAPSHOT: RsiBoardSnapshot = enforceSnapshotPayloadBudget({
  ok: true,
  stale: false,
  schemaVersion: 1,
  generatedAt: SYNTHETIC_API_PAYLOAD.generated_at,
  fetchedAt: '2026-12-09T12:00:05Z',
  connectedVia: 'demo-host-a',
  apiUrl: 'http://127.0.0.1:8000/api/rsi-experiments',
  webUrl: 'https://kaggle.egguo.com/',
  ownOnly: true,
  limit: 150,
  refreshIntervalSec: 90,
  health: {
    state: 'ok',
    httpStatus: 200,
    message: null
  },
  error: null,
  sources: SYNTHETIC_API_PAYLOAD.sources,
  accounts: SYNTHETIC_API_PAYLOAD.accounts,
  competitions: SYNTHETIC_API_PAYLOAD.competitions.map((c) => ({
    ...c,
    direction: c.direction as 'maximize' | 'minimize'
  })),
  summary: {
    ...SYNTHETIC_API_PAYLOAD.summary,
    running_docker_count: 0
  },
  liveDockerAvailable: false,
  runningDockerCount: 0,
  liveDockerContainers: [],
  experiments: SYNTHETIC_API_PAYLOAD.experiments.map((e) => ({
    ...e,
    direction: e.direction as 'maximize' | 'minimize',
    sota_verdict: e.sota_verdict as RsiExperiment['sota_verdict'],
    details: {
      description: e.details.description,
      notes_excerpt: e.details.notes_excerpt,
      hypothesis: e.details.hypothesis,
      failure_reason: e.details.failure_reason,
      ensemble_weights: Object.fromEntries(
        Object.entries(e.details.ensemble_weights).filter(
          (entry): entry is [string, number] => typeof entry[1] === 'number'
        )
      ),
      hardware: e.details.hardware,
      commit_id: e.details.commit_id,
      synced_to_main: Boolean(
        (e.details as Record<string, unknown>).synced_to_main ||
          (e.details as Record<string, unknown>).synced_to_alice
      )
    }
  })),
  budget: {
    bytes: 0,
    maxBytes: MAX_SNAPSHOT_BYTES,
    truncated: false,
    returnedCount: SYNTHETIC_API_PAYLOAD.experiments.length,
    totalCount: SYNTHETIC_API_PAYLOAD.experiments.length
  }
})

export const SYNTHETIC_LIVE_DOCKER_CONTAINERS: LiveDockerContainer[] = [
  {
    container_name: 'rsi-spectral-gpu0',
    image: 'rsi-runner:synthetic',
    status_text: 'Up 1 hour',
    uptime: 'Up 1h 24m',
    competition: 'demo-spectral-2026',
    competition_title: 'Demo Spectral 2026',
    run_id: 'rsi-spectral-v4-blend',
    gpu_slot: 'GPU 0',
    brain_model: 'synthetic-brain-v2',
    worker_model: 'synthetic-worker-fast',
    harness_id: 'rsi-harness-01',
    current_stage: 'train',
    current_round: 3
  },
  {
    container_name: 'rsi-tabular-gpu1',
    image: 'rsi-runner:synthetic',
    status_text: 'Up 42 minutes',
    uptime: 'Up 42m',
    competition: 'demo-tabular-2026',
    competition_title: 'Demo Tabular 2026',
    run_id: null,
    gpu_slot: 'GPU 1',
    brain_model: 'synthetic-brain-v2',
    worker_model: null,
    harness_id: 'rsi-harness-02',
    current_stage: 'blend',
    current_round: 2
  }
]

export const SYNTHETIC_LIVE_API_PAYLOAD = {
  ...SYNTHETIC_API_PAYLOAD,
  competitions: SYNTHETIC_API_PAYLOAD.competitions.map((c) =>
    c.slug === 'demo-spectral-2026'
      ? { ...c, running_docker_count: 1, running_docker_names: ['rsi-spectral-gpu0'] }
      : { ...c, running_docker_count: 1, running_docker_names: ['rsi-tabular-gpu1'] }
  ),
  summary: {
    ...SYNTHETIC_API_PAYLOAD.summary,
    running_docker_count: 2
  },
  live_docker_containers: SYNTHETIC_LIVE_DOCKER_CONTAINERS
}

const normalizedLive = normalizeRsiPayload(SYNTHETIC_LIVE_API_PAYLOAD)
if (!normalizedLive.ok) {
  throw new Error(`Invalid SYNTHETIC_LIVE_API_PAYLOAD: ${normalizedLive.message}`)
}

export const SYNTHETIC_LIVE_SNAPSHOT: RsiBoardSnapshot = enforceSnapshotPayloadBudget({
  ...SYNTHETIC_SNAPSHOT,
  competitions: normalizedLive.competitions,
  summary: normalizedLive.summary,
  liveDockerAvailable: normalizedLive.liveDockerAvailable,
  runningDockerCount: normalizedLive.runningDockerCount,
  liveDockerContainers: normalizedLive.liveDockerContainers,
  experiments: normalizedLive.experiments
})

export const SYNTHETIC_ZH_API_PAYLOAD = {
  ...SYNTHETIC_LIVE_API_PAYLOAD,
  competitions: SYNTHETIC_LIVE_API_PAYLOAD.competitions.map((c) =>
    c.slug === 'demo-spectral-2026'
      ? {
          ...c,
          running_docker_count: 2,
          running_docker_names: ['rsi-spectral-gpu0', 'rsi-spectral-gpu2'],
          zh_summary: {
            overview: '谱图多模态融合已突破 OpenSOTA，当前两路 RSI 容器持续探索硬负样本重排。',
            key_routes: ['谱图 Transformer + GNN 融合', 'Rank 校准后处理', '对比预训练改用 bf16'],
            next_focus: '验证二阶段 pairwise 重排器云端计分结果并合入主号集成'
          },
          account_bests: [
            {
              account: 'alice-main',
              account_role: 'main',
              account_label: '主号',
              best_public_score: 0.542,
              best_cv_score: 0.7351,
              submitted_count: 1,
              total_count: 2
            },
            {
              account: 'bob-test',
              account_role: 'test',
              account_label: '测试号',
              best_public_score: null,
              best_cv_score: 0.741,
              submitted_count: 1,
              total_count: 1
            },
            {
              account: 'carol-test',
              account_role: 'test',
              account_label: '测试号',
              best_public_score: 0.525,
              best_cv_score: 0.7012,
              submitted_count: 1,
              total_count: 1
            }
          ]
        }
      : {
          ...c,
          running_docker_count: 0,
          running_docker_names: [],
          zh_summary: {
            overview: '表格赛题通过嵌套 OOF 目标编码叠加 GBDT 堆叠将 RMSE 压至 0.138，领先 OpenSOTA 0.004。',
            key_routes: ['嵌套 OOF 目标编码', 'LGBM/CatBoost/XGB Ridge 堆叠'],
            next_focus: '排查特征交互高阶项过拟合，同步测试号最优权重到主号'
          }
        }
  ),
  live_docker_containers: [
    SYNTHETIC_LIVE_DOCKER_CONTAINERS[0],
    {
      ...SYNTHETIC_LIVE_DOCKER_CONTAINERS[0],
      container_name: 'rsi-spectral-gpu2',
      gpu_slot: 'GPU 2',
      run_id: 'rsi-spectral-v4-rerank',
      brain_model: 'synthetic-brain-pro-longname',
      worker_model: 'synthetic-worker-qwen-35b-a3b',
      current_stage: 'Stage 3: Worker',
      current_round: 2
    }
  ],
  experiments: SYNTHETIC_LIVE_API_PAYLOAD.experiments.map((e) => {
    if (e.id === 'sub:9000101') {
      return {
        ...e,
        zh_summary: {
          headline: '纯 RSI 谱图多模态 12 模型融合突破 SOTA',
          method: '结合谱图 Transformer、分子图神经网络与排序校准后处理，五折零泄漏提升召回。',
          takeaway: '公榜 0.542 超越 OpenSOTA +0.011，已同步主号作为当前基准。'
        }
      }
    }
    if (e.id === 'sub:9000103') {
      return {
        ...e,
        zh_summary: {
          headline: '嵌套 OOF 目标编码 + 三路 GBDT Ridge 堆叠',
          method: '针对稀疏类别做嵌套折外目标编码，再以 Ridge 元学习器融合三类树模型。',
          takeaway: 'RMSE 降至 0.138（优于基准 0.004），公私榜表现一致稳定。'
        }
      }
    }
    return e
  })
}

const normalizedZh = normalizeRsiPayload(SYNTHETIC_ZH_API_PAYLOAD)
if (!normalizedZh.ok) {
  throw new Error(`Invalid SYNTHETIC_ZH_API_PAYLOAD: ${normalizedZh.message}`)
}

export const SYNTHETIC_ZH_SNAPSHOT: RsiBoardSnapshot = enforceSnapshotPayloadBudget({
  ...SYNTHETIC_SNAPSHOT,
  competitions: normalizedZh.competitions,
  summary: normalizedZh.summary,
  liveDockerAvailable: normalizedZh.liveDockerAvailable,
  runningDockerCount: normalizedZh.runningDockerCount,
  liveDockerContainers: normalizedZh.liveDockerContainers,
  experiments: normalizedZh.experiments
})


export const SYNTHETIC_V040_API_PAYLOAD = {
  schema_version: 1,
  generated_at: '2026-12-16T12:00:00Z',
  sources: {
    manifest_rows: 120,
    ledger_rows: 237,
    ledger_parse_warnings: 0,
    runs_scanned: 14,
    db_available: true
  },
  accounts: [
    { username: 'alice-main', role: 'main', label: '主号', count: 4 },
    { username: 'bob-test', role: 'test', label: '测试号', count: 2 }
  ],
  competitions: [
    {
      slug: 'demo-active-2026',
      title: 'Active Spectral 2026',
      metric: 'AUC',
      direction: 'maximize',
      open_sota_score: 0.850,
      main_best_score: 0.872,
      main_best_public_rank: 9,
      all_own_best_score: 0.872,
      all_own_best_account: 'alice-main',
      count: 3,
      submitted_count: 2,
      pending_count: 0,
      running_docker_count: 1,
      running_docker_names: ['rsi-active-gpu0'],
      deadline: '2026-12-20T18:00:00Z',
      competition_status: 'active',
      is_expired: false,
      team_count: 820,
      awards_medals: true,
      has_private_lb: false,
      zh_summary: {
        overview: '进行中赛题，主号已超 OpenSOTA 并持续自动搜索。',
        key_routes: ['GNN 特征增强', '多折秩校准'],
        next_focus: '扩充外部伪标签数据集'
      },
      account_bests: [
        {
          account: 'alice-main',
          account_role: 'main',
          account_label: '主号',
          best_public_score: 0.872,
          best_cv_score: 0.881,
          public_rank: 9,
          submitted_count: 2,
          total_count: 2
        },
        {
          account: 'bob-test',
          account_role: 'test',
          account_label: '测试号',
          best_public_score: null,
          best_cv_score: 0.864,
          submitted_count: 0,
          total_count: 1
        }
      ]
    },
    {
      slug: 'demo-enveda-closed',
      title: 'Enveda Spectral (Closed)',
      metric: 'MRR@25',
      direction: 'maximize',
      open_sota_score: 0.532,
      main_best_score: 0.544,
      main_best_public_rank: 8,
      main_best_private_score: 0.400,
      main_best_private_rank: 42,
      all_own_best_score: 0.544,
      all_own_best_account: 'alice-main',
      all_own_best_private_score: 0.415,
      all_own_best_private_account: 'bob-test',
      all_own_best_private_rank: 35,
      count: 2,
      submitted_count: 2,
      pending_count: 0,
      running_docker_count: 0,
      running_docker_names: [],
      deadline: '2026-12-01T00:00:00Z',
      competition_status: 'closed',
      is_expired: true,
      team_count: 612,
      awards_medals: true,
      has_private_lb: true,
      zh_summary: {
        overview: '已结束赛题，Public 与 Private 存在明显抖动，需严格分口径查看。',
        key_routes: ['分子指纹融合', '谱峰编码'],
        next_focus: '复盘 Private 过拟合原因'
      },
      account_bests: [
        {
          account: 'alice-main',
          account_role: 'main',
          account_label: '主号',
          best_public_score: 0.544,
          best_private_score: 0.400,
          best_cv_score: 0.710,
          public_rank: 8,
          private_rank: 42,
          submitted_count: 2,
          total_count: 2
        },
        {
          account: 'bob-test',
          account_role: 'test',
          account_label: '测试号',
          best_public_score: 0.530,
          best_private_score: 0.415,
          best_cv_score: 0.702,
          public_rank: 19,
          private_rank: 35,
          submitted_count: 1,
          total_count: 1
        }
      ]
    },
    {
      slug: 'demo-fallback-expired',
      title: 'Legacy Fallback Closed Comp',
      metric: 'F1',
      direction: 'maximize',
      open_sota_score: 0.790,
      main_best_score: 0.805,
      all_own_best_score: 0.805,
      all_own_best_account: 'alice-main',
      count: 1,
      submitted_count: 1,
      pending_count: 0,
      // Deliberately omit is_expired & has_private_lb to test fallback inference from deadline & exp.private_score
      deadline: '2026-11-15T00:00:00Z',
      competition_status: 'unknown',
      team_count: 300
    }
  ],
  summary: {
    total: 357,
    submitted: 210,
    pending: 2,
    local_only: 147,
    beats_opensota: 28,
    pure_rsi_runs: 64,
    running_docker_count: 1,
    by_account: {
      'alice-main': 240,
      'bob-test': 117
    },
    by_source: {
      pure_rsi_container: 64,
      manifest_submission: 146,
      local_experiment: 147
    }
  },
  live_docker_containers: [
    {
      container_name: 'rsi-active-gpu0',
      image: 'rsi-agent:v0.4',
      status_text: 'Up 1 hour',
      uptime: '1h',
      competition: 'demo-active-2026',
      competition_title: 'Active Spectral 2026',
      run_id: 'rsi-active-run-1',
      gpu_slot: 'GPU 0',
      brain_model: 'brain-v4',
      worker_model: 'worker-v4',
      harness_id: 'harness-active-1',
      current_stage: 'ensemble',
      current_round: 6
    }
  ],
  experiments: [
    {
      id: 'sub:v040-active-rsi',
      timestamp: '2026-12-16T11:50:00Z',
      competition: 'demo-active-2026',
      competition_title: 'Active Spectral 2026',
      metric: 'AUC',
      direction: 'maximize',
      account: 'alice-main',
      account_role: 'main',
      account_label: '主号',
      source_type: 'pure_rsi_container',
      run_id: 'rsi-active-run-1',
      submission_ref: '990001',
      title: 'Active Pure RSI GNN Blend',
      method_summary: 'Autonomous GNN + LightGBM rank blend',
      model_families: ['gnn', 'lgbm'],
      optimization_tags: ['ensemble'],
      cv_score: 0.881,
      cv_scheme: '5-fold stratified',
      public_score: 0.872,
      private_score: null,
      open_sota_score: 0.850,
      delta_open_sota: 0.022,
      sota_verdict: 'beat',
      rank: 9,
      public_rank: 9,
      private_rank: null,
      total_teams: 820,
      status: 'running',
      is_opensota_derived: true,
      oof_exists: true,
      pred_exists: true,
      brain_model: 'brain-v4',
      worker_model: 'worker-v4',
      harness_id: 'harness-active-1',
      zh_summary: {
        headline: '自主容器 GNN 融合突破 0.872',
        method: 'GNN 与 LightGBM 五折秩融合。',
        takeaway: '超 OpenSOTA +0.022，容器继续探索。'
      },
      details: {
        hardware: '1x H100',
        commit_id: 'v040a1',
        synced_to_main: true
      }
    },
    {
      id: 'sub:v040-active-manual',
      timestamp: '2026-12-16T10:30:00Z',
      competition: 'demo-active-2026',
      competition_title: 'Active Spectral 2026',
      metric: 'AUC',
      direction: 'maximize',
      account: 'alice-main',
      account_role: 'main',
      account_label: '主号',
      source_type: 'manifest_submission',
      run_id: 'manual-active-sub-2',
      submission_ref: '990002',
      title: 'Manual CatBoost Baseline',
      method_summary: 'Manual CatBoost submission',
      model_families: ['catboost'],
      optimization_tags: ['baseline'],
      cv_score: 0.852,
      cv_scheme: '5-fold stratified',
      public_score: 0.845,
      private_score: null,
      open_sota_score: 0.850,
      delta_open_sota: -0.005,
      sota_verdict: 'behind',
      rank: 48,
      public_rank: 48,
      private_rank: null,
      total_teams: 820,
      status: 'complete',
      is_opensota_derived: false,
      oof_exists: true,
      pred_exists: true,
      brain_model: null,
      worker_model: null,
      harness_id: null,
      details: {
        commit_id: 'v040a2'
      }
    },
    {
      id: 'run:v040-active-local',
      timestamp: '2026-12-16T09:00:00Z',
      competition: 'demo-active-2026',
      competition_title: 'Active Spectral 2026',
      metric: 'AUC',
      direction: 'maximize',
      account: 'bob-test',
      account_role: 'test',
      account_label: '测试号',
      source_type: 'local_experiment',
      run_id: 'local-active-exp-3',
      submission_ref: null,
      title: 'Local TabNet Ablation',
      method_summary: 'Local feature ablation only',
      model_families: ['tabnet'],
      optimization_tags: ['ablation'],
      cv_score: 0.864,
      cv_scheme: '5-fold stratified',
      public_score: null,
      private_score: null,
      open_sota_score: 0.850,
      delta_open_sota: null,
      sota_verdict: 'local_only',
      rank: null,
      public_rank: null,
      private_rank: null,
      total_teams: 820,
      status: 'complete',
      is_opensota_derived: false,
      oof_exists: true,
      pred_exists: false,
      brain_model: null,
      worker_model: null,
      harness_id: null,
      details: {}
    },
    {
      id: 'sub:enveda-dual-lb',
      timestamp: '2026-11-30T22:00:00Z',
      competition: 'demo-enveda-closed',
      competition_title: 'Enveda Spectral (Closed)',
      metric: 'MRR@25',
      direction: 'maximize',
      account: 'alice-main',
      account_role: 'main',
      account_label: '主号',
      source_type: 'manifest_submission',
      run_id: 'enveda-final-shakeup',
      submission_ref: '880001',
      title: 'Enveda Public Beat Private Shakeup',
      method_summary: 'Spectral peak ensemble with strong Public LB and Private shakeup',
      model_families: ['transformer', 'gnn'],
      optimization_tags: ['ensemble'],
      cv_score: 0.710,
      cv_scheme: '5-fold scaffold',
      public_score: 0.544,
      private_score: 0.400,
      open_sota_score: 0.532,
      delta_open_sota: 0.012,
      sota_verdict: 'beat',
      rank: 8,
      public_rank: 8,
      private_rank: 42,
      total_teams: 612,
      status: 'complete',
      is_opensota_derived: true,
      oof_exists: true,
      pred_exists: true,
      brain_model: null,
      worker_model: null,
      harness_id: null,
      zh_summary: {
        headline: 'Enveda 终版（Pub 超 SOTA / Priv 回调）',
        method: '谱峰多模型融合方案。',
        takeaway: 'Public 0.544 超越基准，Private 落至 0.400。'
      },
      details: {
        commit_id: 'env001'
      }
    },
    {
      id: 'sub:enveda-priv-only',
      timestamp: '2026-11-29T18:00:00Z',
      competition: 'demo-enveda-closed',
      competition_title: 'Enveda Spectral (Closed)',
      metric: 'MRR@25',
      direction: 'maximize',
      account: 'bob-test',
      account_role: 'test',
      account_label: '测试号',
      source_type: 'pure_rsi_container',
      run_id: 'enveda-priv-only-run',
      submission_ref: '880002',
      title: 'Enveda Private-Only Eval',
      method_summary: 'Private-only score without Public score',
      model_families: ['mlp'],
      optimization_tags: ['private-eval'],
      cv_score: 0.702,
      cv_scheme: '5-fold scaffold',
      public_score: null,
      private_score: 0.415,
      open_sota_score: 0.532,
      delta_open_sota: 0.012,
      sota_verdict: 'beat',
      rank: null,
      public_rank: null,
      private_rank: 35,
      total_teams: 612,
      status: 'complete',
      is_opensota_derived: false,
      oof_exists: false,
      pred_exists: true,
      brain_model: 'brain-v3',
      worker_model: 'worker-v3',
      harness_id: 'harness-env',
      details: {}
    },
    {
      id: 'sub:fallback-expired-exp',
      timestamp: '2026-11-10T10:00:00Z',
      competition: 'demo-fallback-expired',
      competition_title: 'Legacy Fallback Closed Comp',
      metric: 'F1',
      direction: 'maximize',
      account: 'alice-main',
      account_role: 'main',
      account_label: '主号',
      source_type: 'manifest_submission',
      run_id: 'fallback-closed-1',
      submission_ref: '770001',
      title: 'Fallback Deadline Inferred Closed',
      method_summary: 'Verifies fallback expiry and private LB inference',
      model_families: ['lgbm'],
      optimization_tags: ['fallback'],
      cv_score: 0.815,
      cv_scheme: '5-fold',
      public_score: 0.805,
      private_score: 0.812,
      open_sota_score: 0.790,
      delta_open_sota: 0.015,
      sota_verdict: 'beat',
      rank: 14,
      private_rank: 11,
      total_teams: 300,
      status: 'complete',
      is_opensota_derived: false,
      oof_exists: true,
      pred_exists: true,
      brain_model: null,
      worker_model: null,
      harness_id: null,
      details: {}
    }
  ]
} as const

const normalizedV040 = normalizeRsiPayload(SYNTHETIC_V040_API_PAYLOAD)
if (!normalizedV040.ok) {
  throw new Error(`Invalid SYNTHETIC_V040_API_PAYLOAD: ${normalizedV040.message}`)
}

export const SYNTHETIC_V040_SNAPSHOT: RsiBoardSnapshot = enforceSnapshotPayloadBudget({
  ...SYNTHETIC_SNAPSHOT,
  generatedAt: normalizedV040.generatedAt,
  fetchedAt: '2026-12-16T12:00:05Z',
  sources: normalizedV040.sources,
  accounts: normalizedV040.accounts,
  competitions: normalizedV040.competitions,
  summary: normalizedV040.summary,
  liveDockerAvailable: normalizedV040.liveDockerAvailable,
  runningDockerCount: normalizedV040.runningDockerCount,
  liveDockerContainers: normalizedV040.liveDockerContainers,
  experiments: normalizedV040.experiments
})

export function buildOversizedSyntheticSnapshot(
  count = 160,
  opts: { withLiveDocker?: boolean; withZhSummary?: boolean } = {}
): RsiBoardSnapshot {
  const longText = 'Detailed synthetic experiment narrative with feature ablation notes. '.repeat(25)
  const heavyWeights: Record<string, number> = {}
  for (let w = 0; w < 14; w += 1) {
    heavyWeights[`synthetic_model_family_${w}`] = Number(((14 - w) / 105).toFixed(4))
  }

  const withZhSummary = Boolean(opts.withZhSummary)
  const experiments: RsiExperiment[] = []
  for (let i = 0; i < count; i += 1) {
    const isPending = i === count - 1 || i === count - 2
    const ts = new Date(Date.parse('2026-12-01T00:00:00Z') + i * 3600_000).toISOString()
    experiments.push({
      id: isPending ? `sub:pending-${i}` : `sub:synth-${i}`,
      timestamp: ts,
      competition: i % 2 === 0 ? 'demo-spectral-2026' : 'demo-tabular-2026',
      competition_title: i % 2 === 0 ? 'Demo Spectral 2026' : 'Demo Tabular 2026',
      metric: i % 2 === 0 ? 'MRR@25' : 'RMSE',
      direction: i % 2 === 0 ? 'maximize' : 'minimize',
      account: i % 3 === 0 ? 'alice-main' : 'bob-test',
      account_role: i % 3 === 0 ? 'main' : 'test',
      account_label: i % 3 === 0 ? '主号' : '测试号',
      source_type: i % 5 === 0 ? 'pure_rsi_container' : 'manifest_submission',
      run_id: `synth-run-${i}`,
      submission_ref: `${800000 + i}`,
      title: `Synthetic Oversized Experiment #${i}`,
      method_summary: `Synthetic method summary #${i}: ${longText.slice(0, 260)}`,
      model_families: ['transformer', 'gnn', 'mlp', 'lgbm', 'catboost', 'xgboost', 'tabnet', 'ridge'],
      optimization_tags: ['ensemble', 'cv-5fold', 't1', 't2', 't3', 't4', 't5', 't6'],
      cv_score: 0.7 + (i % 20) * 0.001,
      cv_scheme: '5-fold scaffold',
      public_score: isPending ? null : 0.52 + (i % 15) * 0.002,
      private_score: null,
      open_sota_score: 0.531,
      delta_open_sota: isPending ? null : Number(((i % 15) * 0.002 - 0.011).toFixed(4)),
      sota_verdict: isPending ? 'pending' : i % 4 === 0 ? 'beat' : 'behind',
      rank: isPending ? null : 10 + (i % 50),
      total_teams: 500,
      status: isPending ? 'pending' : 'complete',
      is_opensota_derived: i % 2 === 0,
      oof_exists: true,
      pred_exists: true,
      brain_model: i % 5 === 0 ? 'synthetic-brain-v2' : null,
      worker_model: i % 5 === 0 ? 'synthetic-worker-fast' : null,
      harness_id: i % 5 === 0 ? `harness-${i}` : null,
      ...(withZhSummary
        ? {
            zh_summary: {
              headline: `中文实验标题 #${i}`,
              method: `通过多折特征融合与校准优化第 ${i} 轮实验。`,
              takeaway: `验证集稳定提升，保留作为候选模型 #${i}。`
            }
          }
        : {}),
      details: {
        description: longText,
        notes_excerpt: longText,
        hypothesis: longText,
        failure_reason: i % 11 === 0 ? longText.slice(0, 400) : null,
        ensemble_weights: heavyWeights,
        hardware: '2x H100 80GB',
        commit_id: `commit${i}`,
        synced_to_main: i % 3 === 0
      }
    })
  }

  const withLiveDocker = Boolean(opts.withLiveDocker)
  return {
    ...SYNTHETIC_SNAPSHOT,
    competitions: withZhSummary ? SYNTHETIC_ZH_SNAPSHOT.competitions : SYNTHETIC_SNAPSHOT.competitions,
    experiments,
    liveDockerAvailable: withLiveDocker,
    runningDockerCount: withLiveDocker ? SYNTHETIC_LIVE_DOCKER_CONTAINERS.length : 0,
    liveDockerContainers: withLiveDocker ? SYNTHETIC_LIVE_DOCKER_CONTAINERS : [],
    summary: {
      ...SYNTHETIC_SNAPSHOT.summary,
      total: count,
      pending: 2,
      running_docker_count: withLiveDocker ? SYNTHETIC_LIVE_DOCKER_CONTAINERS.length : 0
    },
    budget: {
      bytes: 0,
      maxBytes: MAX_SNAPSHOT_BYTES,
      truncated: false,
      returnedCount: count,
      totalCount: count
    }
  }
}
