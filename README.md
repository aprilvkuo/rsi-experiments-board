# RSI Experiments Board (`aprilvkuo.rsi-experiments-board`)

An Orca sidebar plugin (**「RSI 实验看板」**) for read-only, cross-account monitoring of RSI (Recursive Self-Improvement) Kaggle experiments over SSH loopback API snapshots.

## Features

- **Minimal Permissions**: Requires only `settings:own` — zero write operations, zero credential storage, zero cookies or tokens.
- **Hardened SSH Loopback Probe + Proxy Bypass**: Connects over configured SSH route fallbacks (`sshHost`, supporting `jump>target`) and pipes a pure Python 3 stdlib script that strictly enforces loopback-only URLs (`127.0.0.1` / `localhost` / `[::1]`) and bypasses remote `http_proxy` / `https_proxy` / `ALL_PROXY` environment variables via `urllib.request.ProxyHandler({})`.
- **Strict `< 200 KiB` Payload Budget**: Requests `compact=true` snapshots and applies progressive trimming that protects `live_docker_containers`, `competitions[].zh_summary`, `competitions[].account_bests`, and `experiments[].zh_summary` first — trimming verbose English `details` / `ensemble_weights` / tags before ever slicing older rows (preserving all `running`/`pending` and newest rows per competition) so payloads stay strictly under `200 KiB`.
- **Graceful Degradation & SWR Cache**: Cleanly distinguishes `HTTP 401/404` (`api_not_ready`), `5xx` / malformed JSON (`api_error`), and SSH failures (`ssh_error`), while preserving the last good snapshot with a non-blocking degraded banner when transient refreshes fail.
- **420px Plan A Linear Minimal List & Matte Obsidian Theme (v0.3.0)**: 100% offline, CSP-compliant HTML panel (`panel/index.html`, `styles.css`, `app.js`, zero inline styles) with Matte Obsidian dark tokens (`html.dark`) and crisp light mode, 2-layer header with collapsible `筛选` drawer, borderless 3-cell hairline KPI strip (`实验 / 提交` · `超 SOTA` · `在跑 Docker` clickable container drawer), lightweight `按赛题` | `时间线` toggle (persisted in `ui-filters.json`) + `仅在跑` filter, 2-line competition accordions & 2-line Linear experiment rows with tabular monospace `CV | LB | Δ OS` alignment, quiet micro-square status indicators, plain-Chinese summaries (`zh_summary`) with graceful English fallback, and expandable drawers with `account_bests` comparison and full lineage.
- **Live Status Bar Sync**: Mirrors active filter state, live running Docker container count (`N在跑`), and summary counts (`总实验 · 已提/在跑 · 超SOTA · 计分中`) to Orca's bottom status bar, with configurable `summary` / `errors-only` / `off` modes.

## Settings

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| `sshHost` | `string` | `gpu3_ali,gpu3` | Comma- or pipe-separated SSH hosts (supports `jump>target`) |
| `apiUrl` | `string` | `http://127.0.0.1:8000/api/rsi-experiments` | Remote loopback HTTP endpoint |
| `refreshIntervalSec` | `integer` | `90` | Background polling interval in seconds (`0` disables) |
| `defaultOwnOnly` | `boolean` | `true` | Pass `own_only=true` to the API |
| `webUrl` | `string` | `https://kaggle.egguo.com/` | External Web dashboard link |
| `sshTimeoutSec` | `integer` | `12` | Per-route SSH & HTTP timeout in seconds |
| `limit` | `integer` | `150` | Maximum experiments requested per snapshot (`20–200`) |
| `statusBarMode` | `string` | `summary` | `summary`, `errors-only`, or `off` |

## Development & Verification

```bash
orca plugin types .
orca plugin validate .
orca plugin inspect .
orca plugin test .
orca plugin check .
```

## License

MIT
