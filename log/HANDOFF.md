# 交接说明 · 2026-12-06

## 当前状态

- 本地后端：`D:\projects\Ollama`，守护端 `127.0.0.1:8090`，worker 待机，模型 `sloptotal-deai-bilingual`，
  `work_dir` 自动探测，`version=2026.12.06`。
- 云端：`https://sloptotal.mon1tr.com`，`/download` 已上线，容器保持 `Created`（零唤醒）。
- Git：`git@github.com:Collazure/deai.git`，本地 `D:\agent\projects\sloptotal\deai`。
- 工作文件根目录：`D:\agent\projects\sloptotal`；日志与交接文件：`D:\agent\projects\sloptotal\log`。

## 待完成

1. **模型分发（方案 2）**：打包 `models\`（11.2 GB）与 GGUF（4.4 GB）上传 Drive；
   安装脚本暂只提示手动放置，上传完成后补下载命令。
2. 下载页「GitHub 安装」段落已加，需随 `deploy.sh` 重新渲染验证。
3. `gpu_launcher.py` 的 worker 依赖安装后，需在目标机重新跑一次 `ops.ps1 -Action verify`（仅本机有该脚本）。

## 关键常量

- Drive 目录：`1COoUouOslo2kxqVf6CWpnFaeVwHoxn9B`（公开只读）
- 服务器：`ssh -i ~/.ssh/id_rsa -p 6000 collazure@64.83.1.141`，前端根 `/home/sloptotal`
- 部署：`bash frontend/deploy.sh`（服务端，仓库内）
- 模型 SHA256 基准：`cca073d20e26b6168352823476611913196d8da7f411dfa02de2a6b207febd43`（retrain 版）
- 原双语模型 SHA256：`e2949f1b821956faa80422e7c640d90cf645a43375996e831c93df63825dbced`

## 注意事项

- 不提交 `.gguf`、`models/`、`venv/`、`*.bak*`。
- 服务端部署不得 `docker start sloptotal`。
- GitHub SSH 22 端口在本机被代理拦截，需用 443：`ssh -p 443 git@ssh.github.com`；
  仓库已配置 `url.ssh://git@ssh.github.com:443/.insteadOf`。
