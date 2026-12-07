# SlopTotal 本地 GPU 后端 · 安装与使用（中文）

本包是 SlopTotal 的**本机守护端**：一个零显存待机的 HTTP 服务（默认 `http://127.0.0.1:8090`），
按需拉起本机 27 引擎检测 worker（`127.0.0.1:8091`）与 Ollama 改写模型，10 分钟无请求自动释放显存。

> 本包**不含**模型权重与 worker 虚拟环境（体积过大）。两者按下文安装，均只需一次。

## 一、目录结构

```
<安装目录>\
├─ gpu_launcher.py            守护端主程序（纯标准库，单文件）
├─ semantic_server.py         可选：语义兜底相似度服务（127.0.0.1:8092）
├─ start_launcher.ps1         Windows 启动脚本
├─ start_launcher.sh          Linux / macOS 启动脚本
├─ Modelfile.example          Ollama 模型定义模板
├─ requirements_semantic.txt  语义服务依赖（torch / transformers）
├─ models\
│  ├─ multilingual-minilm\    可选：语义模型（paraphrase-multilingual-MiniLM-L12-v2）
│  └─ ...                     27 引擎所需 HuggingFace 模型缓存（HF_HOME）
├─ models_gguf\
│  └─ sloptotal-deai-bilingual-q4_k_m.gguf
├─ feedback\                  自动同步的学习校准权重
├─ bundle_version.txt         云端架构版本号（自动维护）
└─ sloptotal\                 worker 源码 + venv 虚拟环境
```

安装目录可任意选择（`D:\...`、`E:\...`、`/opt/...` 均可），程序按自身所在路径自动定位；
也可用环境变量 `SLOPTOTAL_HOME` 显式指定。

### 指定后端目录（SLOPTOTAL_HOME）

默认按 `gpu_launcher.py` 所在目录定位。想固定在别处时，在**启动守护端之前**设置：

```powershell
# Windows（当前用户，永久）
[Environment]::SetEnvironmentVariable("SLOPTOTAL_HOME", "E:\SlopTotal", "User")
# 重新登录或重开终端后生效，再运行 start_launcher.ps1
```

```bash
# Linux / macOS
export SLOPTOTAL_HOME=/opt/sloptotal     # 写入 ~/.bashrc 或 ~/.zshrc
./start_launcher.sh
```

该目录下需包含 `gpu_launcher.py`、`models\`、`models_gguf\`、`sloptotal\`、`feedback\`。
网页 Account 弹窗会显示守护端探测到的目录（只读；未设置时即脚本所在目录）。

## 二、环境要求

| 项目 | 要求 |
| --- | --- |
| 操作系统 | Windows 10/11（推荐）或 Linux |
| 显卡 | NVIDIA，显存 **≥ 8 GB**（Qwen2.5-7B Q4_K_M 约 4.7 GB + 检测引擎） |
| Python | 3.12（worker 需与 torch 版本匹配） |
| Ollama | 最新版，监听 `127.0.0.1:11434` |
| 网络 | 首次安装需联网；运行时可离线 |

## 三、安装步骤

### 1. 准备 worker（27 引擎检测核心）

```powershell
cd <安装目录>
git clone https://github.com/pablocaeg/sloptotal.git
cd sloptotal
py -3.12 -m venv venv
.\venv\Scripts\python.exe -m pip install -r requirements.txt
```

Linux 把 `.\venv\Scripts\python.exe` 换成 `venv/bin/python`。
启动守护端时会自动从云端拉取最新 `app/` 代码与学习校准权重（`/api/sync/bundle.tar.gz`）。

### 2. 安装 Ollama 并导入改写模型

```powershell
# 1) 下载 sloptotal-deai-bilingual-q4_k_m.gguf 放入 models_gguf\
# 2) 校验 SHA256（随包提供 .sha256 文件）
Get-FileHash .\models_gguf\sloptotal-deai-bilingual-q4_k_m.gguf -Algorithm SHA256

# 3) 从模板创建模型
Copy-Item Modelfile.example Modelfile
ollama create sloptotal-deai-bilingual -f Modelfile

# 4) 让守护端默认使用它
[Environment]::SetEnvironmentVariable("POLISH_MODEL", "sloptotal-deai-bilingual", "User")
```

### 3. 预置 27 引擎模型缓存（可选但强烈建议）

把 `HF_HOME` 指向 `models\`，首次运行 worker 会自动下载所需模型；也可从其他机器整目录拷贝，
省去数 GB 下载。设置方式：

```powershell
[Environment]::SetEnvironmentVariable("HF_HOME", "<安装目录>\models", "User")
```

### 4. 可选：语义兜底服务

```powershell
.\sloptotal\venv\Scripts\python.exe -m pip install -r requirements_semantic.txt
# 下载 sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 到 models\multilingual-minilm\
# 守护端检测到 models\multilingual-minilm\model.safetensors 后自动拉起 8092
```

不需要时设置 `SLOPTOTAL_SEMANTIC=0` 关闭。

### 5. 启动

Windows：

```powershell
powershell -ExecutionPolicy Bypass -File .\start_launcher.ps1
```

Linux / macOS：

```bash
chmod +x start_launcher.sh && ./start_launcher.sh
```

开机自启（Windows）：任务计划程序 → 创建任务 → 触发器「登录时」→ 操作
`pythonw.exe <安装目录>\gpu_launcher.py`，起始于 `<安装目录>`。

## 四、验证

```powershell
# 待机状态（显存占用 0）
curl http://127.0.0.1:8090/launcher/status

# 先启动 worker（首次会预加载模型，耐心等待）
curl -X POST http://127.0.0.1:8090/launcher/start

# 改写接口
curl -X POST http://127.0.0.1:8090/api/polish -H "Content-Type: application/json" `
  -d '{"text":"需要改写的中文段落……","strength":0.55,"runs":2,"rounds":2}'

# 停止并释放显存
curl -X POST http://127.0.0.1:8090/launcher/stop
```

打开 <https://sloptotal.mon1tr.com>，右上角 **Compute → Local GPU**，
把地址填成 `http://127.0.0.1:8090` 即可（浏览器直连本机，不经服务器）。

## 五、接口速查

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/launcher/status` | 守护端 / worker / 模型状态 |
| POST | `/launcher/start` | 唤醒 worker 并同步云端包 |
| POST | `/launcher/stop` | 停止 worker 并卸载模型 |
| POST | `/api/polish` | 改写 |
| POST | `/launcher/polish/cancel` | 终止当前改写 |
| GET | `/launcher/polish-status` | 进度（含轮数/段数） |

`/api/polish` 参数：`text`（必填）、`strength` 0–1（默认 0.55）、`runs` 1–3（默认 2）、
`rounds` 1–3（默认 2）、`sentence_level`、`style_surgery`、`time_budget`（秒，默认 1200）。

## 六、常见问题

| 现象 | 处理 |
| --- | --- |
| `worker offline` 长时间不恢复 | 看 `<安装目录>\worker.log`；确认 venv 依赖装全、显存足够 |
| 8090 被占用 | 改 `LAUNCHER_PORT` 或结束占用进程；前端地址同步修改 |
| Ollama 连接失败 | 确认 `ollama list` 有 `sloptotal-deai-bilingual`；重启 Ollama |
| 改写后数字/引文变化 | 关掉 `sentence_level`，降低 `strength`（0.3–0.55 更保守） |
| 显存不释放 | `POST /launcher/stop`；仍占用则结束残留 `python.exe` |
| 云端页面连不上本机 | 浏览器需允许访问本地地址，确认未被代理拦截 |

## 七、许可与说明

守护端与语义服务为自研组件，可随本包分发；`sloptotal` worker 遵循其上游 MIT 协议。
