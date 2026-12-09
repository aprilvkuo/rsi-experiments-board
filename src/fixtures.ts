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

export function buildOversizedSyntheticSnapshot(
  count = 160,
  opts: { withLiveDocker?: boolean } = {}
): RsiBoardSnapshot {
  const longText = 'Detailed synthetic experiment narrative with feature ablation notes. '.repeat(25)
  const heavyWeights: Record<string, number> = {}
  for (let w = 0; w < 14; w += 1) {
    heavyWeights[`synthetic_model_family_${w}`] = Number(((14 - w) / 105).toFixed(4))
  }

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
