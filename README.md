# SlopTotal De-AI · Local GPU Backend & Web Frontend

Everything needed to run the SlopTotal Local GPU backend and to deploy the customized
web frontend used at <https://sloptotal.mon1tr.com>.

本仓库包含 SlopTotal 本地 GPU 后端的全部代码、安装脚本，以及线上定制前端的部署工具。

## Repository layout / 目录结构

```
deai/
├─ backend/                      local GPU backend, split by OS (see backend/README.md)
│  ├─ common/                    gpu_launcher.py · semantic_server.py · Modelfile · requirements-lock.txt · scripts/
│  ├─ windows/                   install.ps1 · start_launcher.ps1
│  ├─ ubuntu/                    install.sh · start_launcher.sh · sloptotal-gpu-launcher.service
│  ├─ docs/README_ZH.md|README_EN.md   full bilingual manual
│  └─ build_packages.py          builds SlopTotal-Backend-Windows-*.zip / -Ubuntu-*.tar.gz
├─ frontend/                     server-side web overrides
│  ├─ wake_proxy.py              zero-wake proxy serving shells + static files
│  ├─ export_shells.py           renders Jinja templates to static shells
│  ├─ deploy.sh                  render + restart + verify (run on the server)
│  ├─ templates/                 base / polish / download / guide
│  └─ static/js/                 i18n / compute / polish / download
├─ docs/DEPLOYMENT.md            server & client deployment notes
├─ log/CHANGELOG.md              project changelog
└─ README.md
```

## Backend quick start / 后端快速开始

Pick your OS on <https://sloptotal.mon1tr.com/download> (Cloudreve, Google Drive, Baidu Netdisk
or a direct link), or install from this repository:

在下载页按系统选择版本与下载渠道，或直接从本仓库安装：

```powershell
# Windows
git clone https://github.com/Collazure/deai.git
powershell -ExecutionPolicy Bypass -File .\deai\backend\windows\install.ps1 -DownloadModel
powershell -ExecutionPolicy Bypass -File $env:USERPROFILE\SlopTotal\start_launcher.ps1
```

```bash
# Ubuntu / Linux (no sudo; Ollama + Python 3.12 handled by the installer)
git clone https://github.com/Collazure/deai.git
bash deai/backend/ubuntu/install.sh --download-model --engine-models --service
```

The installers clone the detection worker, build its venv from the pinned
`requirements-lock.txt` (torch 2.11.0+cu128), verify the GGUF and create the Ollama model
`sloptotal-deai-bilingual`. Details: `backend/README.md`, `backend/docs/README_EN.md`.

安装脚本会克隆 worker、按锁定版本创建虚拟环境、校验 GGUF 并导入 Ollama；详见
`backend/README.md` 与 `backend/docs/README_ZH.md`。

Verify / 验证:

```bash
curl http://127.0.0.1:8090/launcher/status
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
- Backend changes: bump `backend/common/gpu_launcher.py` `version` in `/launcher/status`, update `log/CHANGELOG.md`.
- Frontend changes: edit `frontend/`, run `deploy.sh` on the server, add an entry to `log/CHANGELOG.md`.
- Never commit model weights (`.gguf`), `models/`, virtualenvs or secrets — see `.gitignore`.
