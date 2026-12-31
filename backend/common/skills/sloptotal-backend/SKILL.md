---
name: sloptotal-backend
description: Operate the SlopTotal Local GPU backend and server APIs directly from the command line without opening a browser. Use when an AI agent needs to check GPU/launcher status, wake/stop the 27-engine detector, check/apply incremental updates, sync server calibration/polish config, analyze AI scores, or polish/de-AI documents on behalf of the user.
---

# SlopTotal Backend Agent Skill

Operate the SlopTotal Local GPU backend (`http://127.0.0.1:8090`, default rewrite model **`sloptotal-deai-v8`** / `Gemma-2-9B Q4_K_M`, backend `2026.12.30.1`) and server (`https://sloptotal.m3m3.net`) headlessly via `st_cli.py`, `update.py`, or direct HTTP requests.

## Architecture at a Glance

- **Local Launcher (`http://127.0.0.1:8090`)**: `gpu_launcher.py` — idle-0-VRAM supervisor, proxies detection to worker (`:8091`), runs Ollama (`:11434`) for `/api/polish`, syncs server config & calibration, and serves `/launcher/update/*`.
- **Server (`https://sloptotal.m3m3.net`)**: serves static `polish_config.json` (prompts & model priority), `backend-update/manifest.json` (incremental/decremental updates), and `/api/calibration/live` with zero Docker wake. Only `/api/analyze` or `/api/polish-score` on the server wakes the server container.

## Quick CLI Commands (`st_cli.py`)

Run from the backend directory (where `gpu_launcher.py` and `st_cli.py` live):

```bash
# 1. Check launcher, GPU VRAM, Ollama availability, and backend version
python3 st_cli.py status

# 2. Check or apply incremental/decremental updates from localsrv
python3 st_cli.py update --check
python3 st_cli.py update --yes

# Standalone updater (works even if launcher is stopped):
python3 update.py --check
python3 update.py --yes

# 3. Wake / stop the 27-engine detection worker (or free GPU VRAM)
python3 st_cli.py start
python3 st_cli.py stop

# 4. Force-sync live calibration & server-driven polish_config.json
python3 st_cli.py sync

# 5. Analyze a file or text (local 27-engine worker by default; add --server-mode for remote)
python3 st_cli.py analyze path/to/paper.txt
python3 st_cli.py analyze "待检测文本..." --json

# 6. Polish / de-AI a document headlessly with progress polling
python3 st_cli.py polish path/to/paper.txt -o path/to/paper_deai.txt --threshold 35 --strength 0.55 --runs 2 --rounds 2

# 7. Polish a .docx file preserving formatting (produces _polished.docx and _diff.docx)
python3 st_cli.py polish-docx path/to/paper.docx --two-stage

# 8. List persistent jobs or start the stdio MCP Server
python3 st_cli.py jobs
python3 mcp_server.py
```

## MCP Server Integration (stdio JSON-RPC 2.0)

Register `python3 <backend_dir>/mcp_server.py` as a stdio MCP server in any MCP-compatible client. Exposed tools:
- `sloptotal_status`
- `sloptotal_detect`
- `sloptotal_polish_text`
- `sloptotal_polish_docx`
- `sloptotal_check_plagiarism`
- `sloptotal_list_jobs`

## Direct HTTP API Reference (`127.0.0.1:8090`)

| Method | Endpoint | Purpose |
| :--- | :--- | :--- |
| `GET` | `/launcher/status` | Launcher online state, `worker_state`, GPU info, `polish_model`, `version` |
| `POST` | `/launcher/start` | Syncs server config/calibration and starts 27-engine worker |
| `POST` | `/launcher/stop` | Stops worker and unloads Ollama VRAM (`0 MB`) |
| `GET` | `/launcher/update/check` | Diffs local files against `manifest.json` (`add`/`update`/`delete`) |
| `POST` | `/launcher/update/apply` | Downloads changed files, removes deleted files, auto-restarts if needed |
| `POST` | `/api/calibration/sync` | Pulls live calibration & `polish_config.json` from `localsrv` |
| `POST` | `/api/analyze` | `{"text": "..."}` -> 27-engine ensemble report (`overall_score`, `engines`) |
| `POST` | `/api/polish` | `{"text": "...", "strength": 0.55, "threshold": 35, "runs": 2, "rounds": 2}` |
| `GET` | `/launcher/polish-status` | Live progress (`phase`, `percent`, `completed`, `total`) |
| `POST` | `/launcher/polish/cancel` | Cancels active `/api/polish` job |

## Operational Rules for Agents

1. **Check before waking**: Call `GET /launcher/status` first. Do not wake the server's CPU container (`https://sloptotal.m3m3.net/api/analyze`) if the Local GPU launcher is online.
2. **Release VRAM when done**: If you finished batch work and the user is idle or switching to another GPU task, run `python3 st_cli.py stop` to unload Ollama + worker VRAM.
3. **Never touch large/local state manually during updates**: `update.py` automatically protects `models/`, `ollama/`, `ollama-models/`, `python/`, `venv/`, `feedback/`, `launcher.env`, and logs.
4. **On-Demand Deployment (skip during normal runs)**: Only if the backend is **not installed** on this machine (or `127.0.0.1:8090` is unreachable and no local backend directory exists), read `references/DEPLOY.md` to auto-detect the OS, pull the latest backend from `localsrv`, install it, and add `SLOPTOTAL_HOME` / `PATH`. Do not load `references/DEPLOY.md` for routine `status`/`analyze`/`polish`/`update` tasks.
