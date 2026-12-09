# RSI Experiments Board (`aprilvkuo.rsi-experiments-board`)

An Orca sidebar plugin (**「RSI 实验看板」**) for read-only, cross-account monitoring of RSI (Recursive Self-Improvement) Kaggle experiments over SSH loopback API snapshots.

## Features

- **Minimal Permissions**: Requires only `settings:own` — zero write operations, zero credential storage, zero cookies or tokens.
- **Hardened SSH Loopback Probe + Proxy Bypass**: Connects over configured SSH route fallbacks (`sshHost`, supporting `jump>target`) and pipes a pure Python 3 stdlib script that strictly enforces loopback-only URLs (`127.0.0.1` / `localhost` / `[::1]`) and bypasses remote `http_proxy` / `https_proxy` / `ALL_PROXY` environment variables via `urllib.request.ProxyHandler({})`.
- **Strict `< 200 KiB` Payload Budget**: Requests `compact=true` snapshots and applies progressive trimming that protects `live_docker_containers`, `competitions[].zh_summary`, `competitions[].account_bests`, and `experiments[].zh_summary` first — trimming verbose English `details` / `ensemble_weights` / tags before ever slicing older rows (preserving all `running`/`pending` and newest rows per competition) so payloads stay strictly under `200 KiB`.
- **Graceful Degradation & SWR Cache**: Cleanly distinguishes `HTTP 401/404` (`api_not_ready`), `5xx` / malformed JSON (`api_error`), and SSH failures (`ssh_error`), while preserving the last good snapshot with a non-blocking degraded banner when transient refreshes fail.
- **420px Competition-Grouped & Plain-Chinese Sidebar Craft**: 100% offline, CSP-compliant HTML panel (`panel/index.html`, `styles.css`, `app.js`) with Orca light/dark theme variables, 5-tile clickable KPI strip, real-time Docker running container telemetry, segmented `按赛题` (default) | `时间线` toggle (persisted in `ui-filters.json`), competition-grouped accordions (sorted by active Docker count → latest timestamp → total count, auto-expanding #1 or narrowed 1–2 matches), plain-Chinese competition & experiment summaries (`zh_summary`) with graceful English fallback, multi-account bests capsules (`account_bests` with dynamic `maximize`/`minimize` fallback), scoped Docker cards with wrapped `Brain`/`Worker` model chips, `LB | Δ OpenSOTA | CV` verdict cards, expandable provenance drawers, and per-competition pagination.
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
