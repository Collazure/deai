SlopTotal 本地 GPU 后端 · Linux 一键懒人包
==========================================

要求：x86_64 Linux（Ubuntu 22.04+ 等），NVIDIA 显卡 ≥ 8 GB 显存，驱动 ≥ 570（CUDA 12.8），约 30 GB 磁盘。
无需 sudo，无需联网安装任何东西：Python 3.12、检测引擎与模型、Ollama、改写模型都已包含。

  tar -I zstd -xf SlopTotal-Portable-Linux-*.tar.zst      # 没有 zstd：sudo apt install zstd
  cd SlopTotal-Portable-Linux-*
  ./start.sh --service      # 安装为开机自启服务（推荐）；或 ./start.sh 前台运行

然后打开 https://sloptotal.mon1tr.com → 算力配置 → 本地 GPU（http://127.0.0.1:8090）。
显存 < 16 GB 时检测在 CPU 上运行、GPU 只给改写模型；polish 时把“文本检测算力”设为“仅使用服务器 CPU”
可让本机只加载改写模型。待机时显存占用为 0 MB。
移动文件夹后重新运行一次 ./start.sh --service 即可。卸载：./start.sh --remove-service，然后删除文件夹。


SlopTotal Local GPU Backend · Linux one-click bundle
===================================================

Needs: x86_64 Linux (Ubuntu 22.04+ or similar), NVIDIA GPU with >= 8 GB VRAM, driver >= 570 (CUDA 12.8), ~30 GB disk.
No sudo and no online installation: Python 3.12, the detection engines and models, Ollama and the rewrite model are included.

  tar -I zstd -xf SlopTotal-Portable-Linux-*.tar.zst      # no zstd? sudo apt install zstd
  cd SlopTotal-Portable-Linux-*
  ./start.sh --service      # autostart service (recommended); or ./start.sh in the foreground

Then open https://sloptotal.mon1tr.com -> Compute -> Local GPU (http://127.0.0.1:8090).
With < 16 GB VRAM detection runs on the CPU and the GPU is kept for the rewrite model; set
"Text Detection Backend" to "Server CPU Only" to load only the rewrite model while polishing. Idle VRAM is 0 MB.
After moving the folder, run ./start.sh --service again. Uninstall: ./start.sh --remove-service, then delete the folder.
