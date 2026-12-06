# SlopTotal De-AI 更新日志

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
