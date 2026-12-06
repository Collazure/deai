# SlopTotal De-AI · Local GPU Backend & Web Frontend

Everything needed to run the SlopTotal Local GPU backend and to deploy the customized
web frontend used at <https://sloptotal.mon1tr.com>.

本仓库包含 SlopTotal 本地 GPU 后端的全部代码、安装脚本，以及线上定制前端的部署工具。

## Repository layout / 目录结构

```
deai/
├─ backend/                      local GPU daemon + installers
│  ├─ gpu_launcher.py            zero-VRAM daemon (127.0.0.1:8090)
│  ├─ semantic_server.py         optional semantic guard (127.0.0.1:8092)
│  ├─ install.ps1 / install.sh   one-shot installer (worker + venv + Ollama model)
│  ├─ start_launcher.ps1/.sh     start scripts
│  ├─ requirements_semantic.txt
│  ├─ Modelfile.example
│  └─ docs/README_ZH.md|README_EN.md   full bilingual manual
├─ frontend/                     server-side web overrides
│  ├─ wake_proxy.py              zero-wake proxy serving shells + static files
│  ├─ export_shells.py           renders Jinja templates to static shells
│  ├─ deploy.sh                  render + restart + verify (run on the server)
│  ├─ templates/                 base / polish / download / guide
│  └─ static/js/                 i18n / compute / polish
├─ docs/DEPLOYMENT.md            server & client deployment notes
├─ log/CHANGELOG.md              project changelog (also in ../log)
└─ README.md
```

## Backend quick start / 后端快速开始

### Option A — bundle zip (no git)

Download `SlopTotal-Local-GPU-Backend.zip` from
<https://sloptotal.mon1tr.com/download> (or the Google Drive folder), unzip, then:

```powershell
powershell -ExecutionPolicy Bypass -File .\install.ps1
powershell -ExecutionPolicy Bypass -File .\start_launcher.ps1
```

### Option B — git clone (recommended)

```powershell
git clone git@github.com:Collazure/deai.git
cd deai\backend
powershell -ExecutionPolicy Bypass -File .\install.ps1 -DownloadModel
powershell -ExecutionPolicy Bypass -File .\start_launcher.ps1
```

Linux / macOS:

```bash
git clone git@github.com:Collazure/deai.git
cd deai/backend
bash install.sh --download-model
./start_launcher.sh
```

The installer clones the detection worker, builds its virtualenv, verifies the quantised
rewrite model (GGUF) and creates the Ollama model `sloptotal-deai-bilingual`.
It does **not** download model weights: put the GGUF in `models_gguf/` and the 27-engine
cache in `models/` (see `backend/docs/README_EN.md`).

安装脚本会克隆 27 引擎 worker、创建虚拟环境、校验并导入 GGUF 模型；模型权重需自行放入
`models_gguf/` 与 `models/`（详见 `backend/docs/README_ZH.md`）。

Verify / 验证:

```powershell
Invoke-RestMethod http://127.0.0.1:8090/launcher/status
```

## Frontend deploy / 前端部署

The frontend runs as static shells plus a zero-wake proxy on the server
(`/home/sloptotal`). After editing templates or JS:

```bash
# on the server
cd /home/sloptotal
bash frontend/deploy.sh
```

`deploy.sh` renders `templates/*.html` into `/home/sloptotal/web/shells/` inside the
`sloptotal-zh:local` image, restarts `sloptotal-wake.service`, and prints verification
results. The Docker container stays in `Created` state (scale-to-zero preserved).

## Links / 链接

- Site: <https://sloptotal.mon1tr.com>
- Download page: <https://sloptotal.mon1tr.com/download>
- Model / bundle folder (Google Drive): <https://drive.google.com/drive/folders/1COoUouOslo2kxqVf6CWpnFaeVwHoxn9B>
- Upstream detector: <https://github.com/pablocaeg/sloptotal>

## Git workflow / 协作约定

- `main` is the deployable branch.
- Backend changes: bump `backend/gpu_launcher.py` `version` in `/launcher/status`, update `log/CHANGELOG.md`.
- Frontend changes: edit `frontend/`, run `deploy.sh` on the server, add an entry to `log/CHANGELOG.md`.
- Never commit model weights (`.gguf`), `models/`, virtualenvs or secrets — see `.gitignore`.
