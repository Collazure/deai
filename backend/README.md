# SlopTotal Local GPU Backend · Windows / Ubuntu

The backend is split by operating system. `common/` is shared; each OS folder holds only
what differs (installer, start script, autostart). `build_packages.py` merges `common/` +
one OS folder into a self-contained download package.

后端按操作系统拆分：`common/` 为两端共用代码，`windows/`、`ubuntu/` 只放各自不同的安装、
启动与自启动文件；`build_packages.py` 把 `common/` 与对应系统目录合并成独立下载包。

```
backend/
├─ common/                     shared by both OSes / 两端共用
│  ├─ gpu_launcher.py          zero-VRAM daemon, 127.0.0.1:8090 (stdlib only)
│  ├─ semantic_server.py       optional semantic guard, 127.0.0.1:8092
│  ├─ Modelfile                Ollama model `sloptotal-deai-bilingual`
│  ├─ requirements-lock.txt    pinned worker deps (torch 2.11.0+cu128, transformers 5.26 …)
│  ├─ requirements_semantic.txt
│  └─ scripts/                 download_drive.py · preload_models.py · pack_models.*
├─ windows/                    install.ps1 · start_launcher.ps1 (Task Scheduler / pythonw)
├─ ubuntu/                     install.sh · start_launcher.sh · sloptotal-gpu-launcher.service
├─ docs/                       README_ZH.md · README_EN.md (full manual)
└─ build_packages.py           -> dist/SlopTotal-Backend-{Windows-*.zip, Ubuntu-*.tar.gz}
```

## Windows

```powershell
# package: unzip SlopTotal-Backend-Windows-*.zip, then inside the folder
powershell -ExecutionPolicy Bypass -File .\install.ps1 -DownloadModel
powershell -ExecutionPolicy Bypass -File .\start_launcher.ps1
# git checkout: run backend\windows\install.ps1 (installs into %USERPROFILE%\SlopTotal, or -Root D:\SlopTotal)
```

Needs Python 3.12, Git and Ollama for Windows. The ~15.5 GB portable package (models included)
is listed on <https://sloptotal.mon1tr.com/download>.

## Ubuntu / Linux

```bash
# package: tar xzf SlopTotal-Backend-Ubuntu-*.tar.gz && cd SlopTotal-Backend-Ubuntu-*
bash install.sh --download-model --engine-models --service
# git checkout: bash backend/ubuntu/install.sh ...   (installs into ~/SlopTotal, or --root DIR)
```

No sudo: Ollama is downloaded into `<root>/ollama` when it is not in `PATH`, Python 3.12 comes
from `PATH` or `uv`, and `--service` installs a `systemd --user` unit. Needs an NVIDIA driver with
CUDA 12.8 support (≥ 570), `git`, `curl`, `zstd`.

### Linux one-click bundle / 一键懒人包

`SlopTotal-Portable-Linux-<version>.tar.zst` (~25 GB unpacked) contains everything: a relocatable
Python 3.12 with the pinned packages (`python/`), the `local-gpu` worker (`sloptotal/`), the 16 HF
engine repos + semantic model (`models/`), Ollama (`ollama/`) and the pre-imported rewrite model
(`ollama-models/`). Users run `./start.sh --service`; paths in `launcher.env` are regenerated on
every start, so the folder can be moved.

Build it on any x86_64 Linux host with fast internet (no GPU needed):
`bash portable-linux/build.sh <workdir> <SlopTotal-Backend-Ubuntu-*.tar.gz> <worker-src.tar.gz> <hub-inventory.json> <version>`
— the worker source is a `git archive` of the `local-gpu` branch, the inventory lists the exact
HF revisions/files of a working `models/hub` cache.

## Runtime environment variables / 运行时环境变量

| Variable | Default | Meaning |
| :--- | :--- | :--- |
| `SLOPTOTAL_HOME` | folder of `gpu_launcher.py` | backend root (logs, feedback, `sloptotal/` worker) |
| `SLOPTOTAL_MODELS_DIR` | `<home>/models`, else `../Ollama-shared/models` | Hugging Face engine cache (`HF_HOME` of the worker) |
| `SLOPTOTAL_PYTHON` | `sloptotal/venv/Scripts/python.exe` · `sloptotal/venv/bin/python` | worker interpreter |
| `SLOPTOTAL_OLLAMA_EXE` | `<home>/ollama/bin/ollama`, else `PATH` | Ollama binary started on demand |
| `SLOPTOTAL_WORKER_DEVICE` | `cuda` (Ubuntu installer: `cpu` when VRAM < 16 GB) | device of the 27-engine worker; Linux cannot spill VRAM to RAM like Windows |
| `POLISH_MODEL` | `sloptotal-deai` (< 16 GB VRAM) · `sloptotal-deai-qwen3` | Ollama model used by `/api/polish` |
