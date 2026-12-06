# 交接说明 · 2026-12-06（Git 仓库版本）

## 当前状态

- **Git 仓库**：`git@github.com:Collazure/deai.git`（SHA-256 仓库），本地 `D:\agent\projects\sloptotal\deai`，
  `main` 分支已推送 3 个提交。工作树中的模型、venv、备份均被 `.gitignore` 排除。
- **本地后端**：`D:\projects\Ollama`，`127.0.0.1:8090`，worker 待机，模型 `sloptotal-deai-bilingual`，
  `version=2026.12.06`，`work_dir` 自动探测。
- **云端**：`https://sloptotal.mon1tr.com`，`/download` 含「GitHub 安装」段落，
  `/home/sloptotal/deai` 为服务端仓库副本，`frontend/deploy.sh` 已实测。
- **容器**：`Exited (0)`（零唤醒有效，非运行状态）。

## 进行中

- GGUF 上传 Drive：后台任务 `pwsh-118`，日志 `log/upload_gguf.log`。
- 引擎缓存（11.2 GB）尚未打包上传：`backend/scripts/pack_models.ps1 -Out E:\deai_dist`，
  完成后用 `gdrive mutate upload` 上传，再在安装脚本/下载页补充文件 ID。

## 待完成

1. 引擎缓存包上传 Drive，并在 `install.ps1/install.sh` 中加入自动下载（文件名 + SHA256 校验）。
2. 下载页「完整运行所需组件」表补上模型包文件名与大小。
3. 若仓库需要公开协作，确认 GitHub 端仓库可见性（当前仅本人可访问）。

## 关键常量

- Drive 目录：`1COoUouOslo2kxqVf6CWpnFaeVwHoxn9B`（持链接可查看）
- 服务器：`ssh -i ~/.ssh/id_rsa -p 6000 collazure@64.83.1.141`，前端根 `/home/sloptotal`
- 前端部署：`cd /home/sloptotal/deai && bash frontend/deploy.sh`
- 仓库推送：`ssh://git@ssh.github.com:443/Collazure/deai.git`（22 端口被拦），
  `core.sshCommand` 指定 Windows OpenSSH
- 模型 SHA256：原版 `e2949f1b821956faa80422e7c640d90cf645a43375996e831c93df63825dbced`；
  重训版 `cca073d20e26b6168352823476611913196d8da7f411dfa02de2a6b207febd43`

## 注意

- 不要 `curl /` 做健康检查（会唤醒容器）；不得 `docker start sloptotal`。
- `deploy.sh` 只单独挂载模板文件，不能整目录挂载。
- 新机器克隆需支持 SHA-256 的 Git（≥2.29，`git clone` 直接可用；旧版报 hash algorithm 错误）。
