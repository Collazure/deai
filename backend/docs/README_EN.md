# SlopTotal Local GPU Backend · Setup & Usage (English)

This bundle is the **local GPU daemon** for SlopTotal: a zero-VRAM idle HTTP service
(default `http://127.0.0.1:8090`) that starts the 27-engine detection worker
(`127.0.0.1:8091`) and your local Ollama rewrite model on demand, then releases all
VRAM after 10 minutes of inactivity.

> Model weights and the worker virtualenv are **not** included (they are several GB).
> Install them once following the steps below.

## 1. Directory layout

```
<install dir>\
├─ gpu_launcher.py            daemon (stdlib only, single file)
├─ semantic_server.py         optional semantic guard service (127.0.0.1:8092)
├─ start_launcher.ps1         Windows start script
├─ start_launcher.sh          Linux / macOS start script
├─ Modelfile.example          Ollama model definition template
├─ requirements_semantic.txt  semantic service deps (torch / transformers)
├─ models\
│  ├─ multilingual-minilm\    optional semantic model (paraphrase-multilingual-MiniLM-L12-v2)
│  └─ ...                     HuggingFace cache for the 27 engines (HF_HOME)
├─ models_gguf\
│  └─ sloptotal-deai-bilingual-q4_k_m.gguf
├─ feedback\                  auto-synced learned calibration weights
├─ bundle_version.txt         cloud bundle version (maintained automatically)
└─ sloptotal\                 worker source + venv
```

Any install path works (`D:\...`, `E:\...`, `/opt/...`); the daemon resolves paths
relative to its own location. Override with the `SLOPTOTAL_HOME` environment variable.

### Custom backend folder (SLOPTOTAL_HOME)

By default the daemon uses the folder containing `gpu_launcher.py`. To pin another folder,
set the variable **before** starting the daemon:

```powershell
# Windows (current user, persistent)
[Environment]::SetEnvironmentVariable("SLOPTOTAL_HOME", "E:\SlopTotal", "User")
# sign out / reopen the terminal, then run start_launcher.ps1
```

```bash
# Linux / macOS
export SLOPTOTAL_HOME=/opt/sloptotal     # add to ~/.bashrc or ~/.zshrc
./start_launcher.sh
```

That folder must contain `gpu_launcher.py`, `models\`, `models_gguf\`, `sloptotal\`, `feedback\`.
The Account dialog in the web UI shows the detected folder (read-only; the script folder when
the variable is unset).

## 2. Requirements

| Item | Requirement |
| --- | --- |
| OS | Windows 10/11 (recommended) or Linux |
| GPU | NVIDIA, **≥ 8 GB** VRAM (7B Q4_K_M ≈ 4.7 GB + detection engines) |
| Python | 3.12 (matching the torch build used by the worker) |
| Ollama | Latest, listening on `127.0.0.1:11434` |
| Network | Needed for first install; offline afterwards |

## 3. Installation

### Step 1 — worker (27-engine detection core)

```powershell
cd <install dir>
git clone https://github.com/pablocaeg/sloptotal.git
cd sloptotal
py -3.12 -m venv venv
.\venv\Scripts\python.exe -m pip install -r requirements.txt
```

On Linux use `venv/bin/python` instead. On start, the daemon pulls the latest `app/`
code and learned calibration weights from `/api/sync/bundle.tar.gz`.

### Step 2 — install Ollama and import the rewriter

```powershell
# 1) put sloptotal-deai-bilingual-q4_k_m.gguf into models_gguf\
# 2) verify SHA256 (a .sha256 file ships with the model)
Get-FileHash .\models_gguf\sloptotal-deai-bilingual-q4_k_m.gguf -Algorithm SHA256

# 3) create the Ollama model
Copy-Item Modelfile.example Modelfile
ollama create sloptotal-deai-bilingual -f Modelfile

# 4) make it the daemon's default rewriter
[Environment]::SetEnvironmentVariable("POLISH_MODEL", "sloptotal-deai-bilingual", "User")
```

### Step 3 — pre-seed the engine model cache (optional, recommended)

Point `HF_HOME` at `models\`; on first run the worker downloads what it needs, or you
can copy the whole folder from another machine to skip several GB of downloads.

```powershell
[Environment]::SetEnvironmentVariable("HF_HOME", "<install dir>\models", "User")
```

### Step 4 — optional semantic guard

```powershell
.\sloptotal\venv\Scripts\python.exe -m pip install -r requirements_semantic.txt
# download sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 into models\multilingual-minilm\
# the daemon auto-starts port 8092 once models\multilingual-minilm\model.safetensors exists
```

Disable with `SLOPTOTAL_SEMANTIC=0`.

### Step 5 — start

Windows:

```powershell
powershell -ExecutionPolicy Bypass -File .\start_launcher.ps1
```

Linux / macOS:

```bash
chmod +x start_launcher.sh && ./start_launcher.sh
```

Autostart on Windows: Task Scheduler → Create Task → trigger "At log on" → action
`pythonw.exe <install dir>\gpu_launcher.py`, start in `<install dir>`.

## 4. Verify

```powershell
# idle state (0 MB VRAM)
curl http://127.0.0.1:8090/launcher/status

# wake the worker (first run preloads models; be patient)
curl -X POST http://127.0.0.1:8090/launcher/start

# rewrite
curl -X POST http://127.0.0.1:8090/api/polish -H "Content-Type: application/json" `
  -d '{"text":"A paragraph to rewrite...","strength":0.55,"runs":2,"rounds":2}'

# stop and release VRAM
curl -X POST http://127.0.0.1:8090/launcher/stop
```

Open <https://sloptotal.mon1tr.com>, pick **Compute → Local GPU**, and set the address to
`http://127.0.0.1:8090` (the browser talks to your machine directly; nothing goes through
the server).

## 5. API quick reference

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/launcher/status` | daemon / worker / model status |
| POST | `/launcher/start` | wake worker and sync the cloud bundle |
| POST | `/launcher/stop` | stop worker and unload models |
| POST | `/api/polish` | rewrite |
| POST | `/launcher/polish/cancel` | cancel the running rewrite |
| GET | `/launcher/polish-status` | progress (round / chunk counters) |

`/api/polish` fields: `text` (required), `strength` 0–1 (default 0.55), `runs` 1–3
(default 2), `rounds` 1–3 (default 2), `sentence_level`, `style_surgery`,
`time_budget` (seconds, default 1200).

## 6. Troubleshooting

| Symptom | Fix |
| --- | --- |
| `worker offline` for a long time | check `<install dir>\worker.log`; confirm venv deps and VRAM headroom |
| Port 8090 already in use | change `LAUNCHER_PORT` or stop the other process; update the frontend URL |
| Ollama connection refused | verify `ollama list` shows `sloptotal-deai-bilingual`; restart Ollama |
| Numbers/citations changed | disable `sentence_level`, lower `strength` (0.3–0.55 is conservative) |
| VRAM not released | `POST /launcher/stop`; kill leftover `python.exe` processes |
| Cloud page can't reach localhost | allow local network access in the browser; check proxies |

## 7. Licence

The daemon and semantic service are original components and may be redistributed with
this bundle; the `sloptotal` worker follows its upstream MIT licence.
