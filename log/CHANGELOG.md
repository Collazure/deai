# SlopTotal De-AI 更新日志

## 2026-12-08（晚）· polish 效果修复 + Server CPU Only 不占检测显存

### 为什么“效果很差”
- 旧逻辑按**孤立段落/句块**打分并接受改写；短文本信号弱，常把“单看更低、放回全文更高”的改写选上，
  且最终没有“不劣于原文”的保护 → 用户实测 60.5 → 89.5（更差）仍被交付。
- 微调的 Qwen 改写模型本身会被中文检测器识别（小鱼 0.71→1.00、Chinese AI BERT 0.66→0.97）；
  三个模型在全文语境下最多只改善 1–2/5 段，真正提升需针对这 4 个中文检测器重训/DPO。

### 后端（launcher）
- 句块候选、段落轮次一律以**全文语境分**（同 `/api/polish-score`）挑选，只接受让全文分下降的改写；
  最终结果若不低于原文分则原样返回（`after_score_note: no_improvement`）。
- 候选交替使用训练时的提示格式（system=训练提示词，user=原段）与指令式提示，增加候选多样性。
- `detect_backend: "server"`（前端 Detection mode = Server CPU Only）：打分走云端 `/api/polish-score`，
  **不启动本地 27 引擎 worker**，显存只装改写模型（RTX 5070 实测 ≈4.5 GB）。
- launcher 代理新增 `/api/polish-score`。

### 前端
- `polish.js` 在 `/api/polish` 请求体中带上 `detect_backend`。

## 2026-12-08 · 后端按系统拆分（Windows / Ubuntu）+ 下载页按版本选择

### 结构
- `backend/` 拆为 `common/`（gpu_launcher.py、semantic_server.py、Modelfile、requirements-lock.txt、scripts/）、
  `windows/`（install.ps1、start_launcher.ps1）、`ubuntu/`（install.sh、start_launcher.sh、sloptotal-gpu-launcher.service）。
- `backend/build_packages.py` 生成 `SlopTotal-Backend-Windows-<日期>.zip` 与 `SlopTotal-Backend-Ubuntu-<日期>.tar.gz`。
- 维护者本机对应目录：`D:\projects\Ollama-windows`、`Ollama-ubuntu`、`Ollama-shared`（两端共用 HF 模型与 GGUF）。

### 后端（launcher 2026.12.08）
- `/api/polish`：浏览器断开（关页/刷新）即取消任务，不再残留 409；409 返回中英文提示与进度。
- 跨平台：`SLOPTOTAL_MODELS_DIR`、`SLOPTOTAL_PYTHON`、`SLOPTOTAL_OLLAMA_EXE`、`SLOPTOTAL_WORKER_DEVICE`；
  Linux 不再误选 Windows `python.exe`；POSIX 下 worker/Ollama 独立进程组，停止时整组结束。
- Ubuntu 安装器：无需 sudo，自动下载 Ollama、按 `requirements-lock.txt`（torch 2.11.0+cu128）建 venv、
  `--engine-models` 预下载引擎模型、`--service` 安装 systemd --user 自启；显存 < 16 GB 时检测跑 CPU（Linux 无共享显存溢出，
  8 GB 卡全 GPU 会 OOM），改写模型仍用 GPU。
- 实测（RTX 5070 Laptop 8 GB, Ubuntu）：27 引擎 CPU 检测 ~10 s 冷启动；polish 期间 Ollama 占 4.7 GB；停止后 0 MB。

### 下载页
- 顶部按系统切换 Windows / Ubuntu（自动识别），每个版本列出全部渠道：本站直链、本站网盘（Cloudreve）、Google Drive、百度网盘、GitHub；
  数据来自服务器 `manifest.json` 的 `editions`。

## 2026-12-06 · Git 仓库上线（deai）

### 仓库
- 远端 `git@github.com:Collazure/deai.git`（**SHA-256 仓库**，Git ≥2.29 并开启 `--object-format=sha256` 才可克隆）。
- 本地工作副本 `D:\agent\projects\sloptotal\deai`，分支 `main`，已推送 2 个提交。
- 结构：`backend/`、`frontend/`、`docs/`、`log/`；`.gitignore` 排除模型/虚拟环境/备份。
- 本机 SSH 22 端口被代理拦截，仓库使用 `ssh://git@ssh.github.com:443/Collazure/deai.git`
  并指定 Windows OpenSSH（`C:/Windows/System32/OpenSSH/ssh.exe`）作为 `core.sshCommand`。

### 新增
- `backend/install.ps1` / `install.sh`：检查 Python/Ollama → 克隆 worker → 建 venv → 装依赖 →
  校验 GGUF SHA256 → `ollama create sloptotal-deai-bilingual` → 打印后续步骤。
- `frontend/deploy.sh`：备份 JS → 逐文件挂载模板渲染 shell → 重启零唤醒代理 →
  校验 `/polish`、`/guide`、`/download` 与 zip（**不请求 `/`**，避免唤醒容器）。
- `docs/DEPLOYMENT.md`：端口、路径、接口参数、零唤醒约束、发布检查清单。
- 下载页新增「GitHub 安装」段落（中英双语，含命令与仓库链接）。

### 变更
- 启动包更新为 33,271 B（含两个安装脚本），网页与 Drive 同步。
- 下载页文案精简为三段，正文只保留命令和体积。

### 运维注意
- 容器空闲状态应为 `Exited (0)` 或 `Created`；**不得 Running**。排查首页时不要 `curl /`，
  那会触发唤醒。恢复：`docker stop sloptotal`。
- 部署脚本渲染时只单独挂载 `frontend/templates/*.html`，不能再整体挂载（会缺 `index.html/report.html`）。

## 2026-12-06 · 下载页与后端启动包

- 新增 `GET /download`（零唤醒 shell 直出）与顶部导航 `Download / 下载后端`。
- 启动包上线（网页直链 + Drive 目录同步），Drive 目录设为持链接可查看。
- 算力配置弹窗「即将推出」占位改为真实下载入口。
- 服务端部署日志：`/home/sloptotal/agent-bridge/DEPLOY_CHANGELOG.md`。

## 2026-12-06 · 账户入口统一 + 首页菜单修复

- **本地后端地址入口迁移**：从 Compute 弹窗移到 Account 弹窗顶部「本地 GPU 后端」区块，
  地址输入、唤醒/释放显卡按钮、连接状态、保存地址按钮集中在一处；保存逻辑复用 compute-preferences 接口。
- **菜单更名**：Account & Custom LLM APIs → Account / 账户，导航按钮 LLM APIs → Account。
- **修复首页缺菜单**：首页由容器内 Jinja 渲染，此前镜像内 web/templates 是旧版（无 Download 导航）。
  已用新模板重建 sloptotal-zh:local 镜像并重建容器（状态 Created，零唤醒保持）。
- wake_proxy 静态文件改为**流式发送**并支持 Range（多 GB 模型可断点续传），避免整文件读入内存。
- 下载页新增 GGUF 直链按钮（4.4 GB），模型缓存改为「首次运行自动下载（HF 镜像）/ Drive 压缩包」二选一。
- 已推送仓库提交 a72bef（GitHub Collazure/deai）。

## 2026-12-06 · 大文件走 Drive/GitHub + 百度云傻瓜包

- **流量策略**：服务器不再托管大文件；GGUF 直链已从页面移除，改走 Google Drive（文件 ID 1krPj2mhpm-lEHBl1lY9djWIN-ICFhX1l，4,683,073,632 B，SHA256 与原版一致）。
- 新增 ackend/scripts/download_drive.py：Drive 确认页 + Range 断点续传下载器；install.ps1 -DownloadModel / install.sh --download-model 已接入。
- 新增 scripts/drive_upload.py（本地工具）：Drive 可续传分片上传，替代会卡死的大文件 CLI。
- 下载页新增「5. 一键包（百度网盘）」占位（#baidu-package-link / -zh），等分享链接。
- 清理 D:\projects\Ollama：删除旧版与重训 GGUF（各 4.36 GB，已备份至 E:\models\Ollama备份 且哈希一致）、临时结果文件、旧 launcher 备份、日志清空；释放约 8.7 GB。
- 组装 E:\shares\sloptotal\SlopTotal-Portable：守护端 + worker 源码 + 27 引擎缓存（models，11.16 GB，实体文件非符号链接）+ GGUF + 双语说明 + 安装脚本，共 333 文件 / 15.52 GB；附 安装说明.txt。
- 启动包更新为 36,755 B（含下载器与打包脚本），网页与 Drive 同步。
- 注意：部署脚本验证 /download 时容器曾被外部请求唤醒，已 docker stop 恢复 Exited (0)。

## 2026-12-06 · 百度云分卷与数据驱动下载页

- 百度云非会员单文件 4 GB，整包（15.52 GB）改为 **7z 2 GB 分卷**：SlopTotal-Portable.7z.001–.008
  （7-Zip 26.04 便携版 D:\tools\7zr.exe，-v2000m -mx=0，总计 16,663,008,913 B）。
- 每卷生成 .sha256 文件，另汇总 SHA256SUMS-portable.txt；8 卷哈希见文件。
- 下载页第 5 节改为**数据驱动**：模板只放容器，内容从服务端
  /static/downloads/manifest.json 读取（含分卷名、体积、SHA256、分享链接、说明），
  中英文自动切换；manifest 与校验文件**不进 git**（.gitignore 忽略 rontend/static/downloads/）。
- 新增 rontend/static/js/download.js（通用渲染器，已提交）。
- deploy.sh 增加下载脚本同步；页面验证 /download 200、manifest 200、8 卷可读。
- 待办：百度云分享链接填入 manifest.json 的 aidu.url / aidu.code，只重传该 JSON 即可生效，无需改代码或重新部署。

### 百度云链接已上线（2026-12-06）

- 分享链接 https://pan.baidu.com/s/1W9uz4MAnincCCPF0DoldTg?pwd=6q8e，提取码 6q8e
  已写入服务端 /static/downloads/manifest.json（aidu.url / aidu.code）。
- 下载页第 5 节自动显示链接、提取码、8 个分卷（名称/大小/SHA256）与校验文件；未改动代码、无 git 提交。
- 本地留档：E:\shares\sloptotal\manifest.json（与服务器一致）。
