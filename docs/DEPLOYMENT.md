# Deployment notes / 部署说明

## 1. Backend (local GPU machine) / 后端（本机显卡）

| Item | Value |
| --- | --- |
| Launcher | `backend/common/gpu_launcher.py`, stdlib only, `http://127.0.0.1:8090` |
| Worker | `sloptotal/` (upstream pablocaeg/sloptotal) + `sloptotal/venv`, `127.0.0.1:8091` |
| Semantic guard | `backend/common/semantic_server.py`, `127.0.0.1:8092` (optional) |
| Rewrite model | Ollama `sloptotal-deai-v8` (`sloptotal-deai-v8_1-gemma2-9b-q4_k_m.gguf`, Gemma-2-9B Q4_K_M, ~5.4 GB) |
| Engine cache | `models/` (HF cache, `HF_HOME`) |
| Working dir | auto-detected from the script location; override with `SLOPTOTAL_HOME` |

Install: `backend/windows/install.ps1` / `backend/ubuntu/install.sh` → start `start_launcher.ps1` / `start_launcher.sh` (Ubuntu: `--service` for a systemd --user unit).

Health check: `GET /launcher/status` returns `launcher`, `worker_state`, `work_dir`,
`polish_model`, `bundle_version`, `version`.

API: `POST /api/polish` with `text`, `strength` (0–1, default 0.55), `runs` (1–3, default 2),
`rounds` (1–3, default 2), `sentence_level`, `style_surgery`, `time_budget` (seconds).
Cancel: `POST /launcher/polish/cancel`; progress: `GET /launcher/polish-status`.

## 2. Frontend (server) / 前端（服务端）

| Item | Path |
| --- | --- |
| Proxy | `/home/sloptotal/wake_proxy.py` → `sloptotal-wake.service` |
| Templates | `/home/sloptotal/web/templates/` |
| Static JS | `/home/sloptotal/web/static/js/` |
| Pre-rendered shells | `/home/sloptotal/web/shells/` |
| Static downloads | `/home/sloptotal/web/static/downloads/` |

Deploy from this repo on the server:

```bash
cd /home/sloptotal/deai
bash frontend/deploy.sh
```

The script backs up changed JS, renders shells with the `sloptotal-zh:local` image,
restarts the proxy and verifies `/`, `/polish`, `/guide`, `/download` plus the zip.

**Zero-wake invariant:** the `sloptotal` container must not be running while idle
(`Created` or `Exited (0)` are both fine). Never `curl /` on production when you only
want to check the static pages — the detector route wakes the container. Never run
`docker start sloptotal` manually; only the wake proxy should do that.

## 3. Release checklist / 发布检查

1. `python -m py_compile backend/common/gpu_launcher.py backend/common/semantic_server.py`
2. `node --check frontend/static/js/*.js`
3. rebuild the packages: `python backend/build_packages.py` (-> `dist/SlopTotal-Backend-Windows-*.zip`, `dist/SlopTotal-Backend-Ubuntu-*.tar.gz`)
4. upload zip to `/home/sloptotal/web/static/downloads/` and the Drive folder
5. `bash frontend/deploy.sh`
6. append an entry to `log/CHANGELOG.md` (and `../log/CHANGELOG.md` on the workstation)
7. confirm `docker ps -a` shows `sloptotal  Created`
