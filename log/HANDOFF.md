# 交接说明 · 2026-12-06（Git + Drive 分发版）

## 当前状态

- **Git 仓库**：`git@github.com:Collazure/deai.git`（SHA-256 仓库），本地 `D:\agent\projects\sloptotal\deai`，
  `main` 已推送。工作文件根目录 `D:\agent\projects\sloptotal`，日志在 `log\`。
- **本地后端**：`D:\projects\Ollama`（已瘦身，约 15.6 GB），守护端 `127.0.0.1:8090`，
  模型 `sloptotal-deai-bilingual`，`work_dir` 自动探测。
- **云端**：`https://sloptotal.mon1tr.com`，`/download` 含 GitHub 安装、Drive 模型链接、百度云占位；
  容器应保持 `Exited (0)`（零唤醒）。
- **大文件策略**：服务器不再托管模型/大文件；模型走 Google Drive，代码走 GitHub。

## 已就绪的分发物

| 内容 | 位置 | 状态 |
| --- | --- | --- |
| 启动包 zip（36,755 B） | 本站 `/static/downloads/` + Drive | ✅ |
| GGUF 模型 4.36 GB | Drive 文件 `1krPj2mhpm-lEHBl1lY9djWIN-ICFhX1l`，SHA256 `e2949f…` | ✅ |
| 27 引擎缓存 11.16 GB | 已含在百度云傻瓜包中；也可首次运行自动下载 | ✅ |
| 傻瓜包目录 | `E:\shares\sloptotal\SlopTotal-Portable`（333 文件，15.52 GB） | ✅ 待打包上传百度云 |
| 百度云链接占位 | 下载页第 5 节 `#baidu-package-link` / `#baidu-package-link-zh` | ⏳ 等用户分享链接 |

## 待完成

1. 用户上传百度云后提供分享链接 → 替换两个占位按钮的 `href`、去掉 `aria-disabled` 与占位文案，
   重新 `bash frontend/deploy.sh`，并更新 `log/CHANGELOG.md`。
2. 可选：用 `backend/scripts/pack_models.*` 重新生成缓存包并上传 Drive（当前百度云包已覆盖离线场景）。
3. 可选：`ollama rm sloptotal-deai` 与 `ollama rm sloptotal-deai-bilingual-retrain` 可再释放约 9 GB
   （GGUF 与哈希均在 `E:\models\Ollama备份`）。

## 常用命令

- 前端部署：`cd /home/sloptotal/deai && bash frontend/deploy.sh`
- 后端启动：`powershell -ExecutionPolicy Bypass -File D:\projects\Ollama\start_launcher.ps1`
- 状态：`http://127.0.0.1:8090/launcher/status`
- 仓库推送：`git push`（已配置 Windows OpenSSH + 443 端口）

## 注意

- 不要 `curl /` 或在部署脚本里请求 `/`，会唤醒容器；发现容器 Running 时 `docker stop sloptotal`。
- 不要把 GGUF / models / venv 提交进 Git，也不要上传到服务器静态目录（流量）。
- 新机器克隆需支持 SHA-256 的 Git（≥2.29）。
