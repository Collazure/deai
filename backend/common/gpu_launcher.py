"""Zero-VRAM standby GPU launcher & transparent proxy for SlopTotal + Ollama.

Pure Python standard library. Listens on 127.0.0.1:8090.
"""

from __future__ import annotations

import http.client
import io
import json
import os
import re
import select
import shutil
import socket
import subprocess
import sys
import tarfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

# Working directory is auto-detected from this file's location, so the bundle can
# be unpacked anywhere (D:\... , E:\... , /opt/...). Override with SLOPTOTAL_HOME.
WORK_DIR = Path(os.getenv("SLOPTOTAL_HOME") or Path(__file__).resolve().parent)


def _resolve_models_dir() -> Path:
    """HF model cache: $SLOPTOTAL_MODELS_DIR, else <work>/models (portable bundle),
    else the sibling ../Ollama-shared/models used by the dual-boot dev layout."""
    env = os.getenv("SLOPTOTAL_MODELS_DIR")
    if env:
        return Path(env)
    local = WORK_DIR / "models"
    shared = WORK_DIR.parent / "Ollama-shared" / "models"
    if not local.exists() and shared.exists():
        return shared
    return local


MODELS_DIR = _resolve_models_dir()
FEEDBACK_DIR = WORK_DIR / "feedback"
SLOPTOTAL_DIR = WORK_DIR / "sloptotal"


def _venv_python(base: Path) -> Path:
    """Worker interpreter: $SLOPTOTAL_PYTHON, else venv/Scripts/python.exe on
    Windows and venv/bin/python elsewhere (never a Windows exe on Linux)."""
    env = os.getenv("SLOPTOTAL_PYTHON")
    if env:
        return Path(env)
    if os.name == "nt":
        return base / "venv" / "Scripts" / "python.exe"
    return base / "venv" / "bin" / "python"


VENV_PYTHON = _venv_python(SLOPTOTAL_DIR)
LEARNED_CALIBRATION_PATH = FEEDBACK_DIR / "learned_calibration.json"
BUNDLE_VERSION_PATH = WORK_DIR / "bundle_version.txt"

LAUNCHER_HOST = "127.0.0.1"
LAUNCHER_PORT = 8090
WORKER_HOST = "127.0.0.1"
WORKER_PORT = 8091
WORKER_DEVICE = os.getenv("SLOPTOTAL_WORKER_DEVICE", "cuda")
SEMANTIC_PORT = 8092
SEMANTIC_MODEL_DIR = MODELS_DIR / "multilingual-minilm"
SEMANTIC_ENABLED = (
    os.getenv("SLOPTOTAL_SEMANTIC", "1") != "0"
    and (SEMANTIC_MODEL_DIR / "model.safetensors").exists()
)
_semantic_lock = threading.Lock()


OLLAMA_HOST = "127.0.0.1"
OLLAMA_PORT = 11434

SYNC_MANIFEST_URL = "https://sloptotal.m3m3.net/api/sync/manifest"
SYNC_BUNDLE_URL = "https://sloptotal.m3m3.net/api/sync/bundle.tar.gz"
CALIBRATION_LIVE_URL = "https://sloptotal.m3m3.net/api/calibration/live"
POLISH_CONFIG_URL = os.getenv(
    "SLOPTOTAL_POLISH_CONFIG_URL",
    "https://sloptotal.m3m3.net/static/backend-config/polish_config.json",
).strip()
POLISH_CONFIG_CACHE = WORK_DIR / ".sloptotal_polish_config.json"
BACKEND_VERSION_FALLBACK = "2026.12.30.6"
_polish_cfg_cache: dict = {}
_polish_cfg_fetched_at: float = 0.0
_OLLAMA_MODELS_CACHE: dict[str, Any] = {"models": set(), "fetched_at": 0.0}
PRIMARY_ORIGIN = "https://sloptotal.m3m3.net"
ALLOWED_ORIGINS = {"https://sloptotal.m3m3.net", "https://sloptotal.mon1tr.com"}
POLISH_MODEL = (
    os.getenv("POLISH_MODEL")
    or os.getenv("SLOPTOTAL_POLISH_MODEL")
    or ""
)
IDLE_TIMEOUT_SEC = 600
IDLE_CHECK_INTERVAL_SEC = 30
WORKER_READY_TIMEOUT_SEC = 600
# Per-paragraph scoring is short; whole-document checks run the full 27-engine
# ensemble and can take minutes, especially while the worker preloads models
# after a cold start or while the 7B rewriter still holds VRAM.
WORKER_ANALYZE_TIMEOUT_SEC = 120
DOC_ANALYZE_TIMEOUT_SEC = 600
# Where /api/polish scores candidates. "local" = the 27-engine worker on :8091
# (loads ~12 GB of detectors); "server" = the site's /api/polish-score, used when
# the user picked "Server CPU Only" detection so only the rewrite model (Ollama)
# touches this machine's GPU. Set per job from the request's detect_backend.
SCORE_SERVER_URL = os.getenv("SLOPTOTAL_SCORE_SERVER", "https://sloptotal.m3m3.net").rstrip("/")
SERVER_SCORE_TIMEOUT_SEC = 300
_score_backend = "local"

PROXY_PREFIXES = (
    "/api/web/analyze",
    "/api/analyze",
    "/api/extract",
    "/api/report/",
    "/api/stream/",
    "/api/scan/site",
    "/api/queue/",
    "/api/quick-score",
    "/api/paragraph-score",
    "/api/polish-score",
    "/health",
)

_CREATE_NO_WINDOW = 0x08000000 if os.name == "nt" else 0
_CREATE_NEW_PROCESS_GROUP = 0x00000200 if os.name == "nt" else 0
# On POSIX, put children in their own session so stop can kill the whole tree.
_POSIX_SESSION = {} if os.name == "nt" else {"start_new_session": True}

_state_lock = threading.Lock()
_worker_proc: subprocess.Popen | None = None
_worker_ready = False
_last_activity = time.monotonic()
_gpu_name_cache: str | None = None
_polish_active = False
_polish_progress = {"phase": "idle", "percent": 0, "completed": 0, "total": 0, "updated_at": time.time()}
_polish_cancel = threading.Event()
_polish_start_lock = threading.Lock()
_active_job_id: str | None = None

try:
    import docx_pipeline as _docx_pipe
except Exception:
    _docx_pipe = None

try:
    import job_store as _job_store_mod
    _JOB_STORE = _job_store_mod.JobStore(WORK_DIR / "data" / "jobs.db")
except Exception:
    _job_store_mod = None
    _JOB_STORE = None


def _watch_client_disconnect(sock, done: threading.Event) -> None:
    """Cancel the running polish job once the browser that started it goes away.

    /api/polish is one long synchronous request. When the page is closed or
    reloaded the browser drops the TCP connection; before this watchdog the job
    kept running to the end (holding _polish_active, so every new page got 409)
    and then wrote its result into a dead socket.
    """
    while not done.wait(1.0):
        try:
            readable, _, errored = select.select([sock], [], [sock], 0)
            if not readable and not errored:
                continue
            # Readable with no data (EOF) or an error means the peer is gone.
            if not errored and sock.recv(1, socket.MSG_PEEK) != b"":
                continue
        except (OSError, ValueError):
            pass
        if not done.is_set():
            _log_polish("client disconnected; cancelling polish job")
            _polish_cancel.set()
        return

def _report_polish(phase: str, percent: float, completed: int = 0, total: int = 0,
                   detail: dict | None = None) -> None:
    _polish_progress.update(
        phase=phase,
        percent=round(max(0.0, min(99.5, float(percent))), 1),
        completed=completed,
        total=total,
        updated_at=time.time(),
    )
    if detail is not None:
        cur = _polish_progress.get("detail")
        if isinstance(cur, dict):
            merged = dict(cur)
            merged.update(detail)
            _polish_progress["detail"] = merged
        else:
            _polish_progress["detail"] = dict(detail)
    if _JOB_STORE is not None and _active_job_id:
        try:
            _JOB_STORE.update_progress(_active_job_id, dict(_polish_progress), status="running")
        except Exception:
            pass


def _report_polish_substep(**fields) -> None:
    """Refresh updated_at and sub-step telemetry without altering overall phase/percent."""
    cur = _polish_progress.get("detail")
    merged = dict(cur) if isinstance(cur, dict) else {}
    merged.update(fields)
    _polish_progress["detail"] = merged
    _polish_progress["updated_at"] = time.time()
    if _JOB_STORE is not None and _active_job_id:
        try:
            _JOB_STORE.update_progress(_active_job_id, dict(_polish_progress))
        except Exception:
            pass


def _log_polish(message: str) -> None:
    """Append one line per polish job so failures can be audited later.

    pythonw.exe has no console, so without this file a failed run left no
    trace beyond the progress counter (which resets to idle/100%).
    """
    try:
        with (WORK_DIR / "launcher.log").open("a", encoding="utf-8") as fh:
            fh.write(f"{time.strftime('%Y-%m-%d %H:%M:%S')} [polish] {message}\n")
    except Exception:
        pass



def _touch_activity() -> None:
    global _last_activity
    _last_activity = time.monotonic()


def _detect_gpu_info() -> dict:
    """Query GPU name, VRAM total/free (GB), and compute tier via nvidia-smi."""
    global _gpu_name_cache
    name = _gpu_name_cache or "Unknown NVIDIA GPU"
    vram_total_gb = 0.0
    vram_free_gb = 0.0
    try:
        out = subprocess.check_output(
            [
                "nvidia-smi",
                "--query-gpu=name,memory.total,memory.free",
                "--format=csv,noheader,nounits",
            ],
            stderr=subprocess.DEVNULL,
            text=True,
            timeout=5,
            creationflags=_CREATE_NO_WINDOW,
        ).strip()
        if out:
            parts = [p.strip() for p in out.splitlines()[0].split(",")]
            if len(parts) >= 3:
                name = parts[0]
                _gpu_name_cache = name
                vram_total_gb = round(float(parts[1]) / 1024.0, 1)
                vram_free_gb = round(float(parts[2]) / 1024.0, 1)
    except Exception:
        pass

    if vram_total_gb >= 16.0:
        tier = "high"
    elif vram_total_gb >= 7.5 or re.search(
        r"5060|5070|4060|4070|3060|3070|3080", name, re.I
    ):
        tier = "medium"
    else:
        tier = "low"

    return {
        "gpu_name": name,
        "vram_total_gb": vram_total_gb,
        "vram_free_gb": vram_free_gb,
        "gpu_tier": tier,
    }


def _sync_remote_polish_config(force: bool = False) -> dict:
    """Fetch server-driven polish prompts/model priorities so strategy updates need no backend release."""
    global _polish_cfg_cache, _polish_cfg_fetched_at
    now = time.monotonic()
    if not force and _polish_cfg_cache and (now - _polish_cfg_fetched_at) < 300:
        return _polish_cfg_cache
    if not _polish_cfg_cache and POLISH_CONFIG_CACHE.is_file():
        try:
            _polish_cfg_cache = json.loads(POLISH_CONFIG_CACHE.read_text(encoding="utf-8"))
        except Exception:
            pass
    try:
        req = urllib.request.Request(
            POLISH_CONFIG_URL,
            headers={"User-Agent": "SlopTotal-GPU-Launcher/1.0", "Cache-Control": "no-cache"},
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=5) as resp:
            cfg = json.loads(resp.read().decode("utf-8"))
        if isinstance(cfg, dict) and cfg:
            _polish_cfg_cache = cfg
            _polish_cfg_fetched_at = now
            try:
                POLISH_CONFIG_CACHE.write_text(
                    json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8"
                )
            except Exception:
                pass
    except Exception:
        _polish_cfg_fetched_at = now
    return _polish_cfg_cache


def _get_polish_config() -> dict:
    return _sync_remote_polish_config(force=False)


def _read_backend_code_version() -> str:
    mf = WORK_DIR / ".sloptotal_manifest.json"
    if mf.is_file():
        try:
            v = str(json.loads(mf.read_text(encoding="utf-8")).get("version") or "").strip()
            if v:
                return v
        except Exception:
            pass
    return BACKEND_VERSION_FALLBACK


def _list_ollama_models(force: bool = False) -> set[str]:
    """Return installed Ollama model names (with and without :latest), cached for 60s."""
    now = time.monotonic()
    cached = _OLLAMA_MODELS_CACHE.get("models")
    if not force and cached and (now - float(_OLLAMA_MODELS_CACHE.get("fetched_at") or 0.0)) < 60:
        return cached
    try:
        req = urllib.request.Request(
            f"http://{OLLAMA_HOST}:{OLLAMA_PORT}/api/tags",
            headers={"User-Agent": "SlopTotal-GPU-Launcher/1.0"},
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=2) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        names: set[str] = set()
        for entry in (data.get("models") or []):
            name = str(entry.get("name") or "").strip()
            if not name:
                continue
            names.add(name)
            if name.endswith(":latest"):
                names.add(name[: -len(":latest")])
        _OLLAMA_MODELS_CACHE["models"] = names
        _OLLAMA_MODELS_CACHE["fetched_at"] = now
        return names
    except Exception:
        return cached if isinstance(cached, set) else set()


def _select_polish_model(gpu_info: dict | None = None) -> str:
    """Choose the best installed model from total VRAM, honoring an explicit override or server config."""
    if POLISH_MODEL:
        return POLISH_MODEL
    info = gpu_info if gpu_info is not None else _detect_gpu_info()
    cfg = _get_polish_config()
    candidates: list[str] = []
    if info["gpu_tier"] == "high" and cfg.get("polish_model_high"):
        candidates.append(str(cfg["polish_model_high"]).strip())
    raw_cands = cfg.get("polish_model_candidates")
    if isinstance(raw_cands, list):
        for c in raw_cands:
            cs = str(c or "").strip()
            if cs and cs not in candidates:
                candidates.append(cs)
    default_model = str(cfg.get("polish_model_default") or "sloptotal-deai").strip()
    if default_model and default_model not in candidates:
        candidates.append(default_model)
    installed = _list_ollama_models()
    if installed:
        for cand in candidates:
            if cand in installed:
                return cand
    if info["gpu_tier"] == "high":
        return str(cfg.get("polish_model_high") or "sloptotal-deai-qwen3")
    return default_model or "sloptotal-deai"


def _detect_gpu_name() -> str:
    return _detect_gpu_info()["gpu_name"]


def _find_ollama_exe() -> str | None:
    env = os.getenv("SLOPTOTAL_OLLAMA_EXE")
    if env and Path(env).is_file():
        return env
    bundled = WORK_DIR / "ollama" / "bin" / ("ollama.exe" if os.name == "nt" else "ollama")
    if bundled.is_file():
        return str(bundled)
    local_app = os.getenv("LOCALAPPDATA", "")
    if local_app:
        candidate = Path(local_app) / "Programs" / "Ollama" / "ollama.exe"
        if candidate.is_file():
            return str(candidate)
    return shutil.which("ollama")


def _ping_ollama(timeout: float = 1.5) -> bool:
    try:
        conn = http.client.HTTPConnection(OLLAMA_HOST, OLLAMA_PORT, timeout=timeout)
        conn.request("GET", "/api/tags")
        resp = conn.getresponse()
        resp.read()
        conn.close()
        return resp.status == 200
    except Exception:
        return False


def _check_ollama_available() -> bool:
    return _ping_ollama() or (_find_ollama_exe() is not None)


def _ensure_ollama_running(timeout: float = 15.0) -> bool:
    if _ping_ollama():
        return True
    exe = _find_ollama_exe()
    if not exe:
        return False
    subprocess.Popen(
        [exe, "serve"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
        creationflags=_CREATE_NO_WINDOW | _CREATE_NEW_PROCESS_GROUP,
        **_POSIX_SESSION,
    )
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if _ping_ollama(timeout=1.0):
            return True
        time.sleep(0.5)
    return False


def _ping_worker_health(timeout: float = 1.5) -> bool:
    try:
        conn = http.client.HTTPConnection(WORKER_HOST, WORKER_PORT, timeout=timeout)
        conn.request("GET", "/health")
        resp = conn.getresponse()
        resp.read()
        conn.close()
        return resp.status == 200
    except Exception:
        return False


def _get_worker_state() -> str:
    global _worker_proc, _worker_ready
    with _state_lock:
        if _worker_proc is None or _worker_proc.poll() is not None:
            _worker_proc = None
            _worker_ready = False
            return "standby"
        if _worker_ready:
            return "ready"
    if _ping_worker_health(timeout=1.0):
        with _state_lock:
            _worker_ready = True
        return "ready"
    return "starting"


def _read_local_bundle_version() -> str:
    try:
        if BUNDLE_VERSION_PATH.is_file():
            return BUNDLE_VERSION_PATH.read_text(encoding="utf-8").strip()
    except Exception:
        pass
    return ""


def _reload_worker_calibration() -> dict | None:
    if _get_worker_state() != "ready":
        return None
    for endpoint in ("/api/calibration/reload", "/api/feedback/optimize"):
        try:
            conn = http.client.HTTPConnection(WORKER_HOST, WORKER_PORT, timeout=15)
            conn.request("POST", endpoint, body=b"{}", headers={"Content-Type": "application/json"})
            resp = conn.getresponse()
            raw = resp.read()
            conn.close()
            if resp.status == 200:
                return json.loads(raw.decode("utf-8"))
        except Exception:
            continue
    return None


def sync_calibration(reload_worker: bool = True) -> dict:
    FEEDBACK_DIR.mkdir(parents=True, exist_ok=True)
    req = urllib.request.Request(
        CALIBRATION_LIVE_URL,
        headers={"User-Agent": "SlopTotal-GPU-Launcher/1.0"},
        method="GET",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    learned = payload.get("learned")
    if not isinstance(learned, dict):
        raise ValueError("Missing 'learned' object in calibration response")
    LEARNED_CALIBRATION_PATH.write_text(
        json.dumps(learned, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    reload_info = _reload_worker_calibration() if reload_worker else None
    return {
        "status": "ok",
        "updated_at": learned.get("updated_at"),
        "total_records": learned.get("total_records"),
        "worker_reloaded": reload_info is not None,
        "reload_info": reload_info,
    }


def sync_from_server() -> dict:
    """Compare local bundle_version against /api/sync/manifest; pull bundle if changed,
    and always sync live learned calibration weights."""
    result: dict = {
        "bundle_version": _read_local_bundle_version(),
        "bundle_updated": False,
        "calibration_synced": False,
    }
    try:
        req = urllib.request.Request(
            SYNC_MANIFEST_URL,
            headers={"User-Agent": "SlopTotal-GPU-Launcher/1.0"},
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            manifest = json.loads(resp.read().decode("utf-8"))
        remote_ver = str(manifest.get("bundle_version", "")).strip()
        if remote_ver and remote_ver != result["bundle_version"]:
            breq = urllib.request.Request(
                SYNC_BUNDLE_URL,
                headers={"User-Agent": "SlopTotal-GPU-Launcher/1.0"},
                method="GET",
            )
            with urllib.request.urlopen(breq, timeout=60) as bresp:
                tar_bytes = bresp.read()
            FEEDBACK_DIR.mkdir(parents=True, exist_ok=True)
            with tarfile.open(fileobj=io.BytesIO(tar_bytes), mode="r:gz") as tf:
                for member in tf.getmembers():
                    if not member.isfile():
                        continue
                    rel = member.name.lstrip("./").replace("\\", "/")
                    if ".." in rel.split("/"):
                        continue
                    dest = (
                        LEARNED_CALIBRATION_PATH
                        if rel == "feedback/learned_calibration.json"
                        else SLOPTOTAL_DIR / rel
                    )
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    extracted = tf.extractfile(member)
                    if extracted is not None:
                        dest.write_bytes(extracted.read())
            BUNDLE_VERSION_PATH.write_text(remote_ver, encoding="utf-8")
            result["bundle_version"] = remote_ver
            result["bundle_updated"] = True
    except Exception as e:
        result["bundle_warning"] = str(e)

    try:
        cal_res = sync_calibration(reload_worker=False)
        result["calibration_synced"] = True
        result["calibration_updated_at"] = cal_res.get("updated_at")
    except Exception as e:
        result["calibration_warning"] = str(e)

    try:
        _sync_remote_polish_config(force=True)
        result["polish_config_synced"] = True
    except Exception as e:
        result["polish_config_warning"] = str(e)

    return result


def start_worker() -> tuple[str, dict]:
    global _worker_proc, _worker_ready
    with _state_lock:
        if _worker_proc is not None and _worker_proc.poll() is None:
            return ("ready" if _worker_ready else "starting"), {
                "bundle_version": _read_local_bundle_version(),
                "bundle_updated": False,
                "calibration_synced": False,
            }

    sync_info = sync_from_server()

    env = os.environ.copy()
    # cuda (default). On Linux the 27 fp32 engines (~12 GB) do not fit an 8 GB card
    # (Windows spills to shared memory instead), so the Ubuntu node sets
    # SLOPTOTAL_WORKER_DEVICE=cpu and keeps the GPU for the Ollama rewriter.
    env["SLOPTOTAL_DEVICE"] = WORKER_DEVICE
    env["HF_HOME"] = str(MODELS_DIR)
    env["HF_ENDPOINT"] = "https://hf-mirror.com"
    env["HF_HUB_DISABLE_XET"] = "1"
    env["HF_HUB_OFFLINE"] = "1"
    env["SLOPTOTAL_FEEDBACK_DIR"] = str(FEEDBACK_DIR)
    env["SLOPTOTAL_DATA_DIR"] = str(SLOPTOTAL_DIR / "data")
    env["SLOPTOTAL_QUIET"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"

    (SLOPTOTAL_DIR / "data").mkdir(parents=True, exist_ok=True)
    log_path = WORK_DIR / "worker.log"
    log_file = open(log_path, "ab")

    cmd = [
        str(VENV_PYTHON),
        "-m",
        "uvicorn",
        "app.main:app",
        "--host",
        WORKER_HOST,
        "--port",
        str(WORKER_PORT),
    ]

    with _state_lock:
        if _worker_proc is not None and _worker_proc.poll() is None:
            log_file.close()
            return ("ready" if _worker_ready else "starting"), sync_info
        _worker_ready = False
        _worker_proc = subprocess.Popen(
            cmd,
            cwd=str(SLOPTOTAL_DIR),
            env=env,
            stdout=log_file,
            stderr=subprocess.STDOUT,
            stdin=subprocess.DEVNULL,
            creationflags=_CREATE_NO_WINDOW | _CREATE_NEW_PROCESS_GROUP,
            **_POSIX_SESSION,
        )
    _touch_activity()
    return "starting", sync_info


def ensure_worker_ready(timeout: float = WORKER_READY_TIMEOUT_SEC) -> bool:
    state = _get_worker_state()
    if state == "ready":
        return True
    if state == "standby":
        start_worker()
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        with _state_lock:
            proc = _worker_proc
        if proc is None or proc.poll() is not None:
            return False
        if _ping_worker_health(timeout=2.0):
            with _state_lock:
                _worker_ready = True
            return True
        time.sleep(1.0)
    return False


def unload_ollama_model(include_loaded: bool = True) -> None:
    models_to_unload = {"sloptotal-deai-v8", "sloptotal-deai", "sloptotal-deai-qwen3", _select_polish_model()}
    if include_loaded:
        try:
            conn = http.client.HTTPConnection(OLLAMA_HOST, OLLAMA_PORT, timeout=3)
            conn.request("GET", "/api/ps")
            resp = conn.getresponse()
            raw = resp.read()
            conn.close()
            if resp.status == 200:
                ps_data = json.loads(raw.decode("utf-8"))
                for item in ps_data.get("models", []):
                    name = item.get("name") or item.get("model")
                    if name:
                        models_to_unload.add(name)
        except Exception:
            pass

    for model_name in models_to_unload:
        try:
            body = json.dumps({"model": model_name, "prompt": "", "keep_alive": 0}).encode(
                "utf-8"
            )
            conn = http.client.HTTPConnection(OLLAMA_HOST, OLLAMA_PORT, timeout=10)
            conn.request(
                "POST",
                "/api/generate",
                body=body,
                headers={"Content-Type": "application/json"},
            )
            resp = conn.getresponse()
            resp.read()
            conn.close()
        except Exception:
            pass


def stop_worker_and_unload() -> None:
    global _worker_proc, _worker_ready
    with _state_lock:
        proc = _worker_proc
        _worker_proc = None
        _worker_ready = False

    if proc is not None and proc.poll() is None:
        if os.name == "nt":
            try:
                subprocess.run(
                    ["taskkill", "/F", "/T", "/PID", str(proc.pid)],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    timeout=10,
                    creationflags=_CREATE_NO_WINDOW,
                )
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass
        else:
            import signal

            try:
                os.killpg(proc.pid, signal.SIGTERM)
                proc.wait(timeout=10)
            except Exception:
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except Exception:
                    try:
                        proc.kill()
                    except Exception:
                        pass

    unload_ollama_model()


def _post_worker_json(path: str, text: str, timeout: float) -> dict:
    payload = json.dumps({"text": text}).encode("utf-8")
    conn = http.client.HTTPConnection(WORKER_HOST, WORKER_PORT, timeout=timeout)
    conn.request(
        "POST",
        path,
        body=payload,
        headers={"Content-Type": "application/json"},
    )
    resp = conn.getresponse()
    raw = resp.read()
    conn.close()
    if resp.status >= 400:
        raise RuntimeError(f"Worker {path} returned {resp.status}: {raw[:300]!r}")
    return json.loads(raw.decode("utf-8"))


def _analyze_via_worker(
    text: str, timeout: float = WORKER_ANALYZE_TIMEOUT_SEC
) -> dict:
    """Full 27-engine analysis (authoritative score, persists a report)."""
    return _post_worker_json("/api/analyze", text, timeout)


def _score_via_worker(
    text: str, timeout: float = WORKER_ANALYZE_TIMEOUT_SEC
) -> dict:
    """Fast calibrated score for the iterative loop (same score, no DB write).

    /api/polish-score only runs the engines that actually carry weight for the
    text's language, which is 5-10x faster than a full analysis and keeps
    throwaway rewrite candidates out of SQLite.
    """
    if _score_backend == "server":
        return _score_via_server(text)
    return _post_worker_json("/api/polish-score", text, timeout)


def _score_via_server(text: str) -> dict:
    """Score on the site's server CPU (wakes its container on demand)."""
    req = urllib.request.Request(
        SCORE_SERVER_URL + "/api/polish-score",
        data=json.dumps({"text": text}).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "User-Agent": "SlopTotal-Launcher/2026.12.08",
        },
    )
    last: Exception | None = None
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=SERVER_SCORE_TIMEOUT_SEC) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            last = exc
            if exc.code not in (429, 502, 503, 504):
                raise
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            last = exc
        time.sleep(3 * (attempt + 1))
    raise RuntimeError(f"server scoring failed: {last}")


def _document_score(text: str) -> float:
    """Calibrated score for a whole document, preferring the fast path.

    A full 27-engine analysis of a long document can take many minutes on a
    laptop GPU (and loads GPT-2 Large on demand), which is what pushed Polish
    past the browser wait budget. /api/polish-score is calibrated to the same
    overall score, so use it first and keep the full analysis as a fallback for
    older workers that do not expose the endpoint.
    """
    try:
        rep = _score_via_worker(text, timeout=DOC_ANALYZE_TIMEOUT_SEC)
    except Exception as exc:
        if _score_backend == "server":
            raise
        _log_polish(f"fast document score failed ({exc}); falling back to full analyze")
        rep = _analyze_via_worker(text, timeout=DOC_ANALYZE_TIMEOUT_SEC)
    return float(rep.get("overall_score", 0.0))


_ZH_ENGINE_NAMES = {
    "PaperPass v3 Chinese",
    "Xiaoyu Chinese AI Detector",
    "Chinese AI BERT",
    "MPU Chinese Detector",
}


def _zh_raw_avg(report: dict) -> float:
    scores = [
        float(e["score"])
        for e in report.get("engine_results", [])
        if e.get("engine_name") in _ZH_ENGINE_NAMES and e.get("score") is not None
    ]
    if not scores:
        return float(report.get("overall_score", 0.0)) / 100.0
    return sum(scores) / len(scores)


def _clean_llm_output(text: str) -> str:
    cleaned = re.sub(r"<think>.*?</think>", "", text, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", cleaned.strip())
    cleaned = re.sub(r"\s*```$", "", cleaned.strip())
    return cleaned.strip().strip("“”\"'「」『』")


def _call_ollama_chat(
    prompt: str,
    temperature: float,
    keep_alive: str,
    num_predict: int = 512,
    num_ctx: int = 2048,
    system: str | None = None,
) -> str:
    model_name = _select_polish_model()
    is_gemma = any(k in model_name.lower() for k in ("gemma", "deai-v8"))
    if is_gemma and system:
        messages = [{"role": "user", "content": f"{system}\n\n{prompt}"}]
    else:
        messages = [{"role": "system", "content": system}] if system else []
        messages.append({"role": "user", "content": prompt})
    body = json.dumps(
        {
            "model": model_name,
            "messages": messages,
            "stream": False,
            "keep_alive": keep_alive,
            "options": {
                "temperature": temperature,
                "top_p": 0.92,
                # Aggressive penalties were the root cause of broken grammar and
                # slang drift in Chinese rewrites (the cloud frontend removed them
                # earlier today for the same reason). Keep the model natural.
                "frequency_penalty": 0.0,
                "presence_penalty": 0.0,
                "num_ctx": num_ctx,
                "num_predict": num_predict,
            },
        }
    ).encode("utf-8")

    conn = http.client.HTTPConnection(OLLAMA_HOST, OLLAMA_PORT, timeout=600)
    conn.request(
        "POST",
        "/api/chat",
        body=body,
        headers={"Content-Type": "application/json"},
    )
    resp = conn.getresponse()
    raw = resp.read()
    conn.close()
    if resp.status >= 400:
        raise RuntimeError(f"Ollama /api/chat returned {resp.status}: {raw[:300]!r}")
    data = json.loads(raw.decode("utf-8"))
    return _clean_llm_output(data.get("message", {}).get("content", ""))


def _deconstruct_paragraph_ollama(paragraph: str, keep_alive: str) -> str:
    cfg = _get_polish_config()
    tpl = cfg.get("deconstruct_prompt_template")
    if isinstance(tpl, str) and "{paragraph}" in tpl:
        prompt = tpl.format(paragraph=paragraph)
    else:
        prompt = (
            "请将下面这段中文拆解为纯事实要点列表（每行一条），严格遵守：\n"
            "1. 必须原样保留所有数字、年份、百分比、专有名词、引号内原话以及 [1]、[6-7] 等全部文献角标；\n"
            "2. 彻底剥离修辞、评价性形容词、排比结构和“综上所述/值得注意的是/然而/不仅如此”等过渡词；\n"
            "3. 只输出纯事实要点列表，不要任何开场白或解释。\n\n"
            f"原文：\n{paragraph}"
        )
    return _call_ollama_chat(prompt, temperature=0.35, keep_alive=keep_alive)


def _redraft_from_bullets_ollama(
    bullets: str,
    round_idx: int,
    cand_idx: int,
    keep_alive: str,
) -> str:
    # NOTE: do not inject a raw "low-AI" sample paragraph here. A 7B model
    # tends to rewrite the sample instead of the target instructions, which
    # produced duplicated truncated fragments in real documents.
    cfg = _get_polish_config()
    tpl = cfg.get("redraft_prompt_template")
    if isinstance(tpl, str) and "{bullets}" in tpl:
        prompt = tpl.format(bullets=bullets)
    else:
        prompt = (
            "请严格根据下面的【事实要点】，用自然、克制、规范的中文学术书面语重新写一段连贯的正文：\n"
            "1. 必须完整涵盖【事实要点】中的全部主题与事实，原样保留所有数字、年份、专有名词、引语、数字后的单位（万元/亿元/%等）及 [1]、[6-7] 等文献角标；\n"
            "2. 严禁使用“综上所述”“值得注意的是”“不仅如此”“与此同时”“然而”“从而”“显著”“重要着力点”等 AI 高频套话与对称排比句；\n"
            "3. 句长要有明显起伏（短句与中等长句自然穿插），避免机械的总分总八股；\n"
            "4. 改写后的篇幅与原文接近（上下浮动不超过 20%），不要过度压缩；\n"
            "5. 必须使用规范学术书面语，严禁口语、网络流行语、脏话、虚构的访谈或第一人称对话；\n"
            "6. 只输出重写后的正文段落，不要标题、列表符号、解释或引号。\n\n"
            f"【事实要点】：\n{bullets}"
        )
    if round_idx > 0 or cand_idx > 0:
        prompt += "\n\n（请换用与上一版不同的切入顺序与句式节奏，进一步降低机械感。）"
    temp = round(min(0.85, 0.70 + 0.05 * round_idx + 0.03 * cand_idx), 2)
    return _call_ollama_chat(
        prompt,
        temperature=temp,
        keep_alive=keep_alive,
        num_predict=1536,
        num_ctx=4096,
    )


_REJECT_CANDIDATE_PHRASES = re.compile(
    r"(你好|我们村|我村|牛逼|卧槽|他妈|老子|小编|干货|说白了|搞钱|坑爹|"
    r"绝绝子|yyds|家人们|兄弟们|这事儿|啥|咋|杠杠的|是个好|是个不错)",
    re.IGNORECASE,
)


_ZH_DIGITS = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4,
              "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
_ZH_UNITS = {"十": 10, "百": 100, "千": 1000}

# unit -> (class, factor to canonical base)
_UNIT_INFO = [
    ("亿元", "money", 1e8),
    ("万元", "money", 1e4),
    ("元", "money", 1),
    ("个百分点", "pct", 1),
    ("％", "pct", 1),
    ("%", "pct", 1),
    ("平方公里", "area", 1e6),
    ("平方米", "area", 1),
    ("亩", "area", 666.6667),
    ("万人", "count", 1e4),
    ("倍", "ratio", 1),
    ("栋", "count", 1),
    ("年", "time", 1),
    ("月", "time", 1),
    ("日", "time", 1),
]


def _zh_numeral_to_int(text: str) -> int | None:
    """Parse Chinese numerals, including 万/亿 multipliers."""
    if all(ch in _ZH_DIGITS for ch in text):
        return int("".join(str(_ZH_DIGITS[ch]) for ch in text))
    total = 0
    section = 0
    number = 0
    for ch in text:
        if ch in _ZH_DIGITS:
            number = _ZH_DIGITS[ch]
        elif ch in _ZH_UNITS:
            section += (number or 1) * _ZH_UNITS[ch]
            number = 0
        elif ch == "万":
            total += (section + number) * 10000
            section = 0
            number = 0
        elif ch == "亿":
            total = (total + section + number) * 100000000
            section = 0
            number = 0
        else:
            return None
    return total + section + number


def _unit_of(token: str):
    for unit, cls, factor in _UNIT_INFO:
        if token == unit:
            return cls, factor
    return "none", 1.0


def _canon_numbers(text: str):
    """Canonical (unit class, value) multiset so equivalent number formats match.

    2.90 == 2.9, 1,200 == 1200, 三千五百万元 == 3500万元 == 35000000元,
    百分之十五 == 15%, 二〇二六年 == 2026年.
    """
    from collections import Counter

    items = []
    # Chinese percent
    for m in re.finditer(r"百分之([零〇一二两三四五六七八九十百千]+)", text):
        v = _zh_numeral_to_int(m.group(1))
        if v is not None:
            items.append(("pct", float(v)))
    # Chinese money with 万/亿
    for m in re.finditer(r"([零〇一二两三四五六七八九十百千万亿]+)([万亿])(元)?", text):
        v = _zh_numeral_to_int(m.group(1))
        if v is not None:
            mult = 1e4 if m.group(2) == "万" else 1e8
            items.append(("money", float(v) * mult))
    # Chinese numerals with plain units
    for m in re.finditer(
        r"([零〇一二两三四五六七八九十百千]+)(个百分点|％|%|亩|平方米|平方公里|万人|倍|栋|年|月|日)",
        text,
    ):
        v = _zh_numeral_to_int(m.group(1))
        if v is None:
            continue
        cls, factor = _unit_of(m.group(2))
        items.append((cls, float(v) * factor))
    # Arabic numbers with optional units
    unit_alt = "|".join(re.escape(u) for u, _, _ in _UNIT_INFO)
    pat = re.compile(r"(\d+(?:[.,]\d+)*)\s*(" + unit_alt + ")?")
    for m in pat.finditer(text):
        raw = m.group(1).replace(",", "")
        try:
            value = float(raw)
        except ValueError:
            continue
        cls, factor = _unit_of(m.group(2) or "")
        items.append((cls, round(value * factor, 6)))

    return Counter((c, round(v, 6)) for c, v in items)


def _semantic_ping(timeout: float = 0.8) -> bool:
    try:
        with urllib.request.urlopen(
            f"http://127.0.0.1:{SEMANTIC_PORT}/health", timeout=timeout
        ) as resp:
            return resp.status == 200
    except Exception:
        return False


def _ensure_semantic() -> bool:
    """Start the semantic sidecar once (worker venv) and confirm it is healthy."""
    if not SEMANTIC_ENABLED:
        return False
    if _semantic_ping():
        return True
    with _semantic_lock:
        if _semantic_ping():
            return True
        script = WORK_DIR / "semantic_server.py"
        if not script.exists() or not VENV_PYTHON.exists():
            return False
        try:
            subprocess.Popen(
                [str(VENV_PYTHON), str(script)],
                cwd=str(WORK_DIR),
                env={**os.environ, "SLOPTOTAL_SEMANTIC_MODEL": str(SEMANTIC_MODEL_DIR)},
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                **_POSIX_SESSION,
            )
        except Exception:
            return False
        for _ in range(40):
            time.sleep(0.5)
            if _semantic_ping():
                return True
    return False


def _semantic_sim(a: str, b: str, timeout: float = 3.0) -> float | None:
    try:
        payload = json.dumps({"a": a, "b": b}).encode("utf-8")
        req = urllib.request.Request(
            f"http://127.0.0.1:{SEMANTIC_PORT}/similarity",
            data=payload,
            headers={"Content-Type": "application/json"},
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return float(json.load(resp).get("sim", 1.0))
    except Exception:
        return None


def _passes_semantic(original: str, candidate: str, floor: float = 0.70) -> bool:
    if not SEMANTIC_ENABLED:
        return True
    if not _ensure_semantic():
        return True
    sim = _semantic_sim(original, candidate)
    return True if sim is None else sim >= floor


def _passes_fidelity_check(original: str, candidate: str, anchors: list[str]) -> bool:
    """Reject candidates that are truncated, off-topic, slangy or drop facts."""
    compact = re.sub(r"\s+", "", candidate)
    orig_compact = re.sub(r"\s+", "", original)
    if not compact:
        return False
    # Length must stay in the same ballpark; a 140-char stub must never replace
    # a 350-char paragraph (this is what truncated fragments used to exploit).
    ratio = len(compact) / max(1, len(orig_compact))
    if ratio < 0.70 or ratio > 1.45:
        return False
    # Reject generations cut off mid-sentence when the source sentence ended.
    if re.search(r"[。！？…][”’」』）\)】]*$", orig_compact) and not re.search(
        r"[。！？…][”’」』）\)】]*$", compact
    ):
        return False
    # One paragraph in, one paragraph out: internal newlines corrupt layout.
    if "\n" in candidate.strip():
        return False
    # Bullet-list leakage ("1. ...", "- ...") means the deconstruct prompt bled
    # through; never accept it as a paragraph.
    if re.match(r"^\s*(?:\d+[.、)]|[-•·*])\s*", candidate):
        return False
    # Latin tokens the source does not contain are usually fabricated
    # (a stray "orget" was the tell). Keep only terms the document already uses.
    orig_latin = {w.lower() for w in re.findall(r"[A-Za-z]{3,}", original)}
    cand_lower = candidate.lower()
    for word in orig_latin:
        if word not in cand_lower:
            return False
    for word in re.findall(r"[A-Za-z]{3,}", candidate):
        if word.lower() not in orig_latin:
            return False
    # Interview/definition quotes are facts: never let the model rewrite them.
    for quote in re.findall(r"“[^”]{2,}”", original):
        if len(quote) >= 12 and quote not in candidate:
            return False
    # Topic drift / hallucination guard: most original character bigrams should
    # still appear in the rewrite. A fabricated interview scored ~0.31 here.
    orig_grams = {orig_compact[i : i + 2] for i in range(max(0, len(orig_compact) - 1))}
    if orig_grams:
        covered = sum(1 for g in orig_grams if g in compact) / len(orig_grams)
        if covered < 0.35:
            return False
    # Academic register: never accept colloquial or vulgar rewrites.
    if _REJECT_CANDIDATE_PHRASES.search(compact):
        return False
    # Compare overlap against the candidate's own n-grams, so copying only the
    # 140-char sample shown in the prompt is still caught.
    cand_grams = {compact[i : i + 6] for i in range(max(0, len(compact) - 5))}
    if cand_grams:
        for anc in anchors:
            anc_compact = re.sub(r"\s+", "", anc)
            anc_grams = {
                anc_compact[i : i + 6] for i in range(max(0, len(anc_compact) - 5))
            }
            if not anc_grams:
                continue
            overlap = sum(1 for g in cand_grams if g in anc_grams) / len(cand_grams)
            if overlap > 0.20:
                return False
    # Reject lost, duplicated, changed or invented numbers and citations.
    from collections import Counter
    citation = re.compile(r"\[\d+(?:\s*[-–,，]\s*\d+)*\]")
    number = re.compile(r"(?<![A-Za-z0-9.])\d+(?:[.,]\d+)*")
    orig_cites = Counter(re.sub(r"\s+", "", x).replace("，", ",") for x in citation.findall(original))
    cand_cites = Counter(re.sub(r"\s+", "", x).replace("，", ",") for x in citation.findall(candidate))
    if orig_cites != cand_cites:
        return False
    if _canon_numbers(citation.sub("", original)) != _canon_numbers(citation.sub("", candidate)):
        return False
    # Check that all 4-digit years and bracket citations from original are preserved
    orig_years = set(re.findall(r"(?:\b(?:19|20)\d{2}\b)", original))
    for token in set(re.findall(r"(?:\b(?:19|20)\d{2}\b|\[\d+(?:[-–,]\d+)*\])", original)):
        if token not in candidate:
            return False
    # An invented year is a hallucination, not a rewrite.
    for year in set(re.findall(r"(?:\b(?:19|20)\d{2}\b)", candidate)):
        if year not in orig_years:
            return False
    return True


_TRAIN_SYSTEM_PROMPT = "将下面段落改写为自然、平实、非对称句式的人类学术表达，保留所有数据、专有名词与文献角标。"


def _direct_rewrite_ollama(
    paragraph: str,
    temperature: float,
    keep_alive: str,
    strength: float = 0.55,
    training_format: bool = False,
    anchors: list[str] | None = None,
) -> str:
    if training_format and "[[" not in paragraph:
        # The DPO pairs were built as system=_TRAIN_SYSTEM_PROMPT, user=<raw
        # paragraph>; this is the distribution the fine-tune actually saw.
        cfg = _get_polish_config()
        sys_prompt = str(cfg.get("train_system_prompt") or _TRAIN_SYSTEM_PROMPT)
        return _call_ollama_chat(
            paragraph,
            temperature=round(max(0.55, min(1.00, temperature)), 2),
            keep_alive=keep_alive,
            num_predict=1536,
            num_ctx=4096,
            system=sys_prompt,
        )
    # No few-shot sample paragraph here either: see _redraft_from_bullets_ollama.
    if strength <= 0.35:
        strength_note = "改写幅度保持克制：尽量保留原句结构与用词，只做必要调整。\n"
    elif strength >= 0.70:
        strength_note = (
            "改写可以更大胆：允许重组句序、拆分或合并句子，"
            "但事实、数字、引号与角标不得改变。\n"
        )
    else:
        strength_note = "在保留事实的前提下，适度调整句式与语序。\n"
    if "[[" in paragraph:
        placeholder_note = (
            "1. 文中形如 [[P1]] 的占位符分别代表数字、单位、引文角标、专有名词或引语，"
            "必须原样保留、位置不变，严禁改写、翻译或删除；\n"
        )
        keep_note = (
            "2. 数字、百分比、单位、年份、专有名词和 [1]、[6-7] 等文献角标必须原样保留，"
            "不得增删或改动；\n"
        )
    else:
        placeholder_note = ""
        keep_note = (
            "1. 仅当原文包含数字、百分比、单位、年份、专有名词和 [1]、[6-7] 等文献角标时必须原样保留；"
            "原文没有数字或角标时严禁凭空添加；\n"
        )
    hit_anchors = [a for a in (anchors or []) if a and a in paragraph]
    if hit_anchors:
        keep_note += f"核心术语必须原样保留：{'、'.join(hit_anchors[:8])}；\n"
    cfg = _get_polish_config()
    cliche_list = str(
        cfg.get("cliche_ban_list")
        or "极大地/深刻地/显著地/综上所述/值得注意的是/不仅如此/与此同时/由此可见/毋庸置疑/赋能/助力/抓手/闭环/底层逻辑/深度融合/范式/生态/维度"
    )
    tpl = cfg.get("direct_rewrite_prompt_template")
    if isinstance(tpl, str) and "{paragraph}" in tpl:
        prompt = tpl.format(
            placeholder_note=placeholder_note,
            keep_note=keep_note,
            cliche_ban_list=cliche_list,
            strength_note=strength_note,
            paragraph=paragraph,
        )
    else:
        prompt = (
            "请用自然、平实、非对称句式的中文学术书面语改写下面这段中文，彻底消除 AI 统计指纹：\n"
            + placeholder_note
            + keep_note
            + f"3. 删掉所有空洞副词与套话（{cliche_list}）；\n"
            "4. 拆散“不仅…而且…”“一方面…另一方面…”和四字格三连排比，改写为直截了当的主谓宾或因果陈述；\n"
            "5. 刻意制造长短句反差：穿插 10 字以内的短句与 35 字以上的长复句，严禁每句长度均匀；\n"
            "6. 用自然的人类书面语，允许适度不工整，但严禁脏话、网络流行语和虚构的访谈口吻；\n"
            f"7. {strength_note}"
            "8. 只输出改写后的正文，不要任何解释或引号。\n"
            f"原文：\n{paragraph}"
        )
    return _call_ollama_chat(
        prompt,
        temperature=round(max(0.55, min(1.00, temperature)), 2),
        keep_alive=keep_alive,
        num_predict=1536,
        num_ctx=4096,
    )


_PROTECT_QUOTE = re.compile(r"“[^”]{1,400}”")
_PROTECT_CITE = re.compile(r"\[\d+(?:\s*[-,，]\s*\d+)*\]")
_PROTECT_LATIN = re.compile(r"[A-Za-z][A-Za-z0-9/+.\-]{1,}")
_PROTECT_NUMBER = re.compile(
    r"\d+(?:\.\d+)?\s*(?:%|％|个百分点|万元|亿元|万|亿|元|亩|栋|平方米|平方公里|年|月|日|倍)?"
)
_PROTECT_RE = re.compile(
    "|".join(f"(?:{p.pattern})" for p in (_PROTECT_CITE, _PROTECT_NUMBER))
)
_PLACEHOLDER_RE = re.compile(r"\[\[\s*P(\d+)\s*\]\]")
_PLACEHOLDER_RUN_RE = re.compile(r"(?:\[\[P\d+\]\]){2,}")


def _mask_protected(text: str) -> tuple[str, dict[str, str]]:
    """Replace facts the rewriter must not touch with [[Pn]] placeholders.

    Quotes, citations, Latin terms and numbers+units are locked, so the model
    can only rephrase the prose around them and verification stays exact.
    A single combined regex is essential: looping the patterns would re-mask
    the digits/letters inside the placeholders that were just inserted.
    """
    mapping: dict[str, str] = {}
    counter = 0

    def _replace(match: re.Match) -> str:
        nonlocal counter
        counter += 1
        key = f"[[P{counter}]]"
        mapping[key] = match.group(0)
        return key

    out = _PROTECT_RE.sub(_replace, text)

    # Qwen reliably keeps one token but sometimes eats one of two back-to-back
    # tokens, so fold adjacent placeholders into a single one.
    def _merge(match: re.Match) -> str:
        keys = re.findall(r"\[\[P\d+\]\]", match.group(0))
        merged = "".join(mapping.pop(key, "") for key in keys)
        mapping[keys[0]] = merged
        return keys[0]

    out = _PLACEHOLDER_RUN_RE.sub(_merge, out)
    return out, mapping


def _normalise_placeholders(text: str) -> str:
    return _PLACEHOLDER_RE.sub(lambda m: f"[[P{m.group(1)}]]", text)


def _restore_protected(text: str, mapping: dict[str, str]) -> str:
    out = _normalise_placeholders(text)
    for key, value in mapping.items():
        out = out.replace(key, value)
    return out


def _placeholders_ok(masked: str, candidate: str) -> bool:
    from collections import Counter
    expected = Counter(re.findall(r"\[\[P\d+\]\]", masked))
    got = Counter(re.findall(r"\[\[P\d+\]\]", _normalise_placeholders(candidate)))
    return expected == got


def _split_sentences(text: str) -> list[str]:
    sentences: list[str] = []
    buf = ""
    depth = 0
    for ch in text:
        buf += ch
        if ch in "“「『":
            depth += 1
        elif ch in "”」』":
            depth = max(0, depth - 1)
        elif ch in "。！？" and depth == 0:
            sentences.append(buf)
            buf = ""
    if buf.strip():
        sentences.append(buf)
    return [s for s in sentences if s.strip()]


def _split_into_chunks(body: str, min_chars: int = 60, max_chars: int = 320) -> list[str]:
    """Group sentences into 160-420 char rewrites; long clauses are hard-split."""
    sentences = _split_sentences(body)
    chunks: list[str] = []
    current = ""
    for sentence in sentences:
        if not current:
            current = sentence
        elif len(current) + len(sentence) <= max_chars:
            current += sentence
        else:
            chunks.append(current)
            current = sentence
    if current:
        chunks.append(current)
    if len(chunks) >= 2 and len(chunks[-1]) < min_chars:
        chunks[-2] += chunks[-1]
        chunks.pop()
    final: list[str] = []
    for chunk in chunks:
        while len(chunk) > max_chars:
            cut = max(chunk.rfind("；", 0, max_chars), chunk.rfind("，", 0, max_chars))
            if cut < min_chars:
                cut = max_chars - 1
            final.append(chunk[: cut + 1])
            chunk = chunk[cut + 1 :]
        if chunk.strip():
            final.append(chunk)
    return final


def _sentence_count(text: str) -> int:
    return max(1, len(re.findall(r"[。！？]", text)))


def _phrase_overlap_2gram(original: str, candidate: str) -> float:
    orig = re.sub(r"\s+", "", original)
    cand = re.sub(r"\s+", "", candidate)
    grams = {orig[i : i + 2] for i in range(max(0, len(orig) - 1))}
    if not grams:
        return 0.0
    return sum(1 for g in grams if g in cand) / len(grams)


def _strength_profile(strength: float | None) -> dict:
    """Map a 0-1 user knob to concrete rewrite/verification settings.

    0 = safe (minimal edits, strict fidelity), 0.55 = balanced (current
    behaviour), 1 = strong (more aggressive restructuring, wider tolerance).
    """
    s = 0.55 if strength is None else max(0.0, min(1.0, float(strength)))
    # Aggressive-but-bounded profile (2026-12-06): allow larger restructuring to
    # actually move the detector score, while the fidelity/placeholder checks
    # still reject fact loss. accept_delta is fixed at 1.0 so tiny edits are not
    # mistaken for improvements.
    return {
        "strength": round(s, 2),
        "attempts": 10,
        "temp_base": 0.80,
        "temp_step": 0.022,
        "overlap_min": 0.42 - 0.12 * s,
        "overlap_max": 0.94 - 0.03 * s,
        "length_min": 0.88 - 0.04 * s,
        "length_max": 1.17 + 0.04 * s,
        "sentence_ratio": 0.88 - 0.06 * s,
        "accept_delta": 1.0,
    }


def _anchors_preserved(original: str, candidate: str, anchors: list[str] | None) -> bool:
    for term in anchors or ():
        if term and term in original and term not in candidate:
            return False
    return True


def _passes_chunk_check(original: str, candidate: str, profile: dict) -> bool:
    if not _passes_fidelity_check(original, candidate, []):
        return False
    if not _anchors_preserved(original, candidate, profile.get("anchors")):
        return False
    orig_compact = re.sub(r"\s+", "", original)
    cand_compact = re.sub(r"\s+", "", candidate)
    ratio = len(cand_compact) / max(1, len(orig_compact))
    if ratio < profile["length_min"] or ratio > profile["length_max"]:
        return False
    if _sentence_count(candidate) < max(
        1, int(_sentence_count(original) * profile["sentence_ratio"])
    ):
        return False
    overlap = _phrase_overlap_2gram(original, candidate)
    # Too little overlap = drifted; too much = echoed and the score won't move.
    if overlap < profile["overlap_min"] or overlap > profile["overlap_max"]:
        return False
    return True


_CJK = r"[\u4e00-\u9fff]"


def _normalise_candidate_punct(text: str) -> str:
    """Repair the model's half-width punctuation before fidelity checks.

    Qwen often emits ", . ; :" between Chinese characters; rejecting those
    candidates was pure collateral damage (the facts were intact)."""
    s = text.strip()
    s = re.sub(r"\s+", " ", s)
    s = re.sub(r"(?<=" + _CJK + r")\s*,\s*", "，", s)
    s = re.sub(r"(?<=" + _CJK + r")\s*\.\s*", "。", s)
    s = re.sub(r"(?<=" + _CJK + r")\s*;\s*", "；", s)
    s = re.sub(r"(?<=" + _CJK + r")\s*:\s*", "：", s)
    s = re.sub(r"(?<=" + _CJK + r")\s*\?\s*", "？", s)
    s = re.sub(r"(?<=" + _CJK + r")\s*!\s*", "！", s)
    s = re.sub(r"[（(]\s*(?=" + _CJK + r")", "（", s)
    s = re.sub(r"(?<=" + _CJK + r")\s*[）)]", "）", s)
    s = re.sub(r"(?<=" + _CJK + r")\s+(?=" + _CJK + r")", "", s)
    out = []
    opening = True
    for ch in s:
        if ch == '"':
            out.append("“" if opening else "”")
            opening = not opening
        else:
            out.append(ch)
    s = "".join(out)
    if re.search(_CJK, s):
        s = re.sub(r"[(](?=[\u4e00-\u9fff\d])", "（", s)
        s = re.sub(r"(?<=[\u4e00-\u9fff])[)]", "）", s)
        s = re.sub(r"(?<=[\]）)】”])\s*;", "；", s)
        s = re.sub(r"\s*[.]\s*$", "。", s)
        s = re.sub(r"(?<=[\]）)】])\s*[.]", "。", s)
        s = re.sub(r"\s*,\s*$", "，", s)
        s = re.sub(r"(?<=[\u4e00-\u9fff])\s*[?]", "？", s)
        s = re.sub(r"(?<=[\u4e00-\u9fff])\s*[!]", "！", s)
        s = re.sub(r"(?<=(?:19|20)\d{2})\s*[-–]\s*(?=(?:19|20)\d{2})", "—", s)
    return s.strip()



_REDUNDANT_MARKERS = ("综上所述", "值得注意的是", "不仅如此", "与此同时", "由此可见", "毋庸置疑", "显而易见", "不可忽视")
_SLOP_CLICHE_RE = re.compile(
    r"(?:极大地|深刻地|显著地|全面地|有效地|不可忽视|毋庸置疑|众所周知|显而易见|总的来说|"
    r"综上所述|值得注意的是|不仅如此|与此同时|由此可见|赋能|助力|抓手|闭环|底层逻辑|深度融合|范式|生态|维度|"
    r"[\u4e00-\u9fff]{4}[、，][\u4e00-\u9fff]{4}[、，][\u4e00-\u9fff]{4})"
)


def _slop_penalty(text: str) -> float:
    """Lightweight tie-breaker penalty (0..3.5) for residual AI clichés and flat sentence rhythm."""
    hits = len(_SLOP_CLICHE_RE.findall(text or ""))
    penalty = hits * 0.6
    sents = [re.sub(r"\s+", "", s) for s in re.split(r"[。！？!?]+", text or "")]
    lens = [len(s) for s in sents if len(s) >= 4]
    if len(lens) >= 3:
        mean = sum(lens) / len(lens)
        std = (sum((x - mean) ** 2 for x in lens) / len(lens)) ** 0.5
        if std < 6.5:
            penalty += 1.0
    return min(3.5, round(penalty, 2))
_CAUSAL_ROTATION = {
    "然而": ("不过", "但是"),
    "从而": ("进而", "由此"),
    "因此": ("所以", "由此"),
}


def _style_gate(before: str, after: str) -> bool:
    """Reject surgeries that damage punctuation, length or sentence brevity."""
    if not after or len(after) < 0.90 * len(before) or len(after) > 1.10 * len(before):
        return False
    if re.search(r"[，。；：！？]{2,}", after):
        return False
    for sentence in re.split(r"[。！？]", after):
        stripped = sentence.strip()
        if stripped and len(stripped) < 6:
            return False
    return True


def _style_surgery(text: str) -> str | None:
    """Conservative rule-level de-slopping; returns None when the gate fails.

    Only redundant discourse markers are deleted and causal markers rotated
    inside a synonym set; parallelism / 的-chain handling is deliberately left
    out until the offline review proves these first two are safe.
    """
    out = text
    removed = 0
    for marker in _REDUNDANT_MARKERS:
        if removed >= 2:
            break
        new = re.sub(r"(^|[。；！？])\s*" + re.escape(marker) + r"[，,]\s*", r"\1", out, count=1)
        if new != out:
            out = new
            removed += 1
    rotated = 0
    for marker, alts in _CAUSAL_ROTATION.items():
        if rotated >= 2 or marker not in out:
            continue
        alt = alts[sum(ord(c) for c in out) % len(alts)]
        out = out.replace(marker, alt, 1)
        rotated += 1
    if out == text:
        return None
    return out if _style_gate(text, out) else None


_PREWASH_OPENER_RE = re.compile(
    r"^(?:综上所述|值得注意的是|不仅如此|与此同时|由此可见|毋庸置疑|显而易见|总的来说)[，,]\s*"
)


def _prewash_ai_slop(text: str) -> str:
    """Zero-cost deterministic cleanup of empty AI transition openers before LLM rewrite."""
    s = (text or "").strip()
    washed = _PREWASH_OPENER_RE.sub("", s, count=1)
    if washed and len(washed) >= 30 and washed != s:
        return washed[0].upper() + washed[1:] if washed[0].isascii() else washed
    return s


def _rewrite_chunk(
    chunk: str,
    keep_alive: str,
    profile: dict,
    in_context=None,
    base_score: float | None = None,
) -> tuple[str, bool, float | None]:
    """Best-of-N chunk rewrite; returns (text, changed, score).

    With in_context (candidate chunk -> full document text) and base_score
    (score of the document with the chunk unchanged), each candidate is scored
    inside the whole document and only kept if it beats base_score. Isolated
    chunk scores are weak-signal and routinely pick candidates that make the
    document as a whole look *more* AI-written.

    The rewriter is driven without placeholders: Qwen2.5 tends to drop or
    hallucinate [[Pn]] tokens it was never trained on. Fact safety is enforced
    afterwards by _passes_chunk_check (numbers, units, citations, quotes)."""
    best_text = ""
    best_score: float | None = None
    best_eff: float | None = None
    washed_chunk = _prewash_ai_slop(chunk)
    orig_penalty = _slop_penalty(chunk)
    total_attempts = max(1, int(profile["attempts"]))
    for attempt in range(total_attempts):
        temperature = profile["temp_base"] + profile["temp_step"] * attempt
        _report_polish_substep(step="rewriting", attempt=attempt + 1, attempts=total_attempts)
        try:
            candidate = _direct_rewrite_ollama(
                washed_chunk,
                temperature,
                keep_alive=keep_alive,
                strength=profile["strength"],
                training_format=(attempt % 2 == 0),
                anchors=profile.get("anchors"),
            )
        except Exception:
            continue
        candidate = _normalise_candidate_punct(candidate)
        if not _passes_chunk_check(chunk, candidate, profile):
            continue
        _report_polish_substep(step="semantic_check", attempt=attempt + 1, attempts=total_attempts)
        if not _passes_semantic(chunk, candidate):
            continue
        if profile.get("style_surgery"):
            polished = _style_surgery(candidate)
            if polished and _passes_chunk_check(chunk, polished, profile):
                candidate = polished
        cand_penalty = _slop_penalty(candidate)
        if cand_penalty > orig_penalty + 0.6 and (best_text or attempt + 1 < total_attempts):
            continue  # Skip expensive 27-engine scoring if candidate added AI clichés
        _report_polish_substep(step="scoring", attempt=attempt + 1, attempts=total_attempts)
        try:
            if in_context is not None:
                score = _document_score(in_context(candidate))
            else:
                score = float(_score_via_worker(candidate).get("overall_score", 100.0))
        except Exception:
            continue
        _report_polish_substep(last_cand_score=round(score, 1))
        if base_score is not None and score >= base_score:
            continue  # makes the document worse in context
        eff = score + cand_penalty
        if best_eff is None or eff < best_eff:
            best_eff = eff
            best_score = score
            best_text = candidate
        if best_score is not None and (
            best_score < 25.0 or (base_score is not None and best_score <= base_score - 8.0)
        ):
            break  # good enough; stop burning attempts
    if best_text:
        return best_text, True, best_score
    return chunk, False, base_score


def _passes_paragraph_check(original: str, candidate: str, profile: dict) -> bool:
    if not _passes_fidelity_check(original, candidate, []):
        return False
    if not _anchors_preserved(original, candidate, profile.get("anchors")):
        return False
    orig_compact = re.sub(r"\s+", "", original)
    cand_compact = re.sub(r"\s+", "", candidate)
    ratio = len(cand_compact) / max(1, len(orig_compact))
    if ratio < 0.85 or ratio > 1.20:
        return False
    if _sentence_count(candidate) < max(1, int(_sentence_count(original) * 0.80)):
        return False
    return True



def _norm_alnum_cjk(s: str) -> str:
    return re.sub(r"[^\u4e00-\u9fffA-Za-z0-9]", "", str(s or "").lower())


def _max_verbatim_overlap(candidate: str, references: list[str] | None) -> int:
    if not candidate or not references:
        return 0
    cand_n = _norm_alnum_cjk(candidate)
    if len(cand_n) < 10:
        return 0
    best = 0
    for ref in references:
        ref_n = _norm_alnum_cjk(ref)
        if len(ref_n) < 10:
            continue
        for i in range(0, len(cand_n) - 9, 3):
            probe = cand_n[i : i + 10]
            pos = ref_n.find(probe)
            if pos >= 0:
                l = 10
                while i + l < len(cand_n) and pos + l < len(ref_n) and cand_n[i + l] == ref_n[pos + l]:
                    l += 1
                if l > best:
                    best = l
    return best


def _two_stage_rewrite_paragraph(
    body: str,
    keep_alive: str,
    profile: dict,
    in_context_fn,
    avoid_refs: list[str] | None = None,
) -> tuple[str | None, float | None]:
    """Run deconstruct -> redraft from bullets, score in context, and guard semantics."""
    try:
        bullets = _deconstruct_paragraph_ollama(body, keep_alive=keep_alive)
        if not bullets or len(bullets.strip()) < 15:
            return None, None
    except Exception:
        return None, None
    best_cand = None
    best_score = None
    for _ in range(2):
        if _polish_cancel.is_set():
            break
        try:
            cand = _redraft_from_bullets_ollama(bullets, keep_alive=keep_alive, anchors=profile.get("anchors"))
            cand = _normalise_candidate_punct(_clean_llm_output(cand))
            if not cand or not _passes_paragraph_check(body, cand, profile):
                continue
            if not _passes_semantic(body, cand):
                continue
            if avoid_refs and _max_verbatim_overlap(cand, avoid_refs) >= 16:
                continue
            sc = _document_score(in_context_fn(cand))
            if best_score is None or sc < best_score:
                best_score = sc
                best_cand = cand
        except Exception:
            continue
    return best_cand, best_score


def _polish_single_paragraph(
    paragraph: str,
    strength: float | None = None,
    anchors: list[str] | None = None,
    auto_two_stage: bool = True,
    avoid_snippets: list[str] | None = None,
    previous_candidate: str | None = None,
) -> dict:
    if not _ensure_ollama_running():
        raise RuntimeError("Ollama service is not available on 127.0.0.1:11434")
    if _score_backend == "local" and not ensure_worker_ready():
        raise RuntimeError("SlopTotal worker failed to become ready")
    profile = _strength_profile(strength)
    profile["anchors"] = [str(a).strip() for a in (anchors or []) if str(a).strip()][:12]
    profile["temp_base"] = min(0.95, float(profile.get("temp_base", 0.78)) + 0.06)
    before_sc = _document_score(paragraph)
    avoid_refs = [paragraph] + [str(s) for s in (avoid_snippets or []) if str(s).strip()]
    best_text = paragraph
    best_score = before_sc
    two_stage_used = False

    def _ctx(c):
        return c

    chunks = _split_into_chunks(paragraph)
    new_chunks = []
    for ch in chunks:
        nc, _, _ = _rewrite_chunk(ch, keep_alive="5m", profile=profile, in_context=_ctx, base_score=best_score)
        new_chunks.append(nc)
    cand = "".join(new_chunks).strip()
    if cand and cand != (previous_candidate or "").strip() and _passes_paragraph_check(paragraph, cand, profile) and _passes_semantic(paragraph, cand):
        sc = _document_score(cand)
        if sc < best_score:
            best_text = cand
            best_score = sc

    if auto_two_stage and (best_score > 35.0 or (avoid_snippets and _max_verbatim_overlap(best_text, avoid_refs) >= 13)):
        ts_cand, ts_sc = _two_stage_rewrite_paragraph(paragraph, "5m", profile, _ctx, avoid_refs=avoid_refs)
        if ts_cand and ts_sc is not None and ts_cand != (previous_candidate or "").strip():
            if ts_sc < best_score or (avoid_snippets and _max_verbatim_overlap(ts_cand, avoid_refs) < _max_verbatim_overlap(best_text, avoid_refs)):
                best_text = ts_cand
                best_score = ts_sc
                two_stage_used = True

    return {
        "original": paragraph,
        "rewritten": best_text,
        "score_before": round(before_sc, 1),
        "score_after": round(best_score, 1),
        "two_stage_used": two_stage_used,
    }

def _polish_text(
    text: str,
    threshold: float = 0.0,
    mode: str | None = None,
    max_rounds: int | None = None,
    candidates_per_round: int | None = None,
    use_deconstruct: bool | None = None,
    strength: float | None = None,
    paragraph_rounds: int | None = None,
    style_surgery: bool = False,
    sentence_level: bool = False,
    time_budget: float | None = None,
    run_index: int = 1,
    run_total: int = 1,
    keyword_anchors: list[str] | None = None,
    auto_two_stage: bool = False,
    avoid_snippets: list[str] | None = None,
    locked_indices: set[int] | None = None,
    job_id: str | None = None,
) -> dict:
    t0 = time.monotonic()
    _polish_progress["detail"] = {
        "run": run_index,
        "runs": run_total,
        "round": 0,
        "max_rounds": 0,
        "chunk": 0,
        "chunks": 0,
    }
    _log_polish(f"run {run_index}/{run_total} started")
    profile = _strength_profile(strength)
    profile["style_surgery"] = bool(style_surgery)
    profile["anchors"] = [str(a).strip() for a in (keyword_anchors or []) if str(a).strip()][:12]
    if sentence_level:
        profile.update(
            {
                "attempts": 4,
                "overlap_min": 0.28,
                "sentence_ratio": 0.70,
                "length_min": 0.78,
                "temp_base": 0.82,
                "temp_step": 0.04,
            }
        )
    cancelled = False
    _report_polish("Starting detector", 5)
    # Server CPU Only: never start the local 27-engine worker; only Ollama runs here.
    if _score_backend == "local" and not ensure_worker_ready():
        raise RuntimeError("SlopTotal worker failed to become ready")
    if not _ensure_ollama_running():
        raise RuntimeError("Ollama service is not available on 127.0.0.1:11434")

    gpu_info = _detect_gpu_info()
    tier = gpu_info["gpu_tier"]

    if mode is None:
        mode = "deep" if tier == "high" else ("balanced" if tier == "medium" else "lite")
    if mode == "deep":
        eff_rounds = max_rounds if max_rounds is not None else 3
        eff_cands = candidates_per_round if candidates_per_round is not None else 2
        eff_decon = True if use_deconstruct is None else bool(use_deconstruct)
        keep_alive = "5m"
    elif mode == "lite":
        eff_rounds = max_rounds if max_rounds is not None else 1
        eff_cands = candidates_per_round if candidates_per_round is not None else 1
        eff_decon = False if use_deconstruct is None else bool(use_deconstruct)
        keep_alive = "1m"
    else:
        mode = "balanced"
        eff_rounds = max_rounds if max_rounds is not None else 2
        eff_cands = candidates_per_round if candidates_per_round is not None else 1
        eff_decon = True if use_deconstruct is None else bool(use_deconstruct)
        keep_alive = "2m"

    # The deconstruct -> redraft path made Qwen2.5-7B echo the bullet list
    # ("1. ...") and invent dates/names. Direct rewriting is the validated path,
    # so ignore the request flag until redraft is proven safe.
    eff_decon = False

    model_name = _select_polish_model(gpu_info)
    _report_polish(
        "Analyzing original text",
        4.0,
        0,
        0,
        {"run": run_index, "runs": run_total, "model": model_name, "scorer": _score_backend, "step": "before_score"},
    )
    before_score = _document_score(text)
    _log_polish(f"phase before_score={before_score:.1f} t={time.monotonic() - t0:.1f}s")
    _report_polish_substep(before_score=round(before_score, 1), current_score=round(before_score, 1))

    parts = re.split(r"(\n+)", text)

    # Pre-scan paragraphs (2-way parallel) to collect low-AI (<25) Few-Shot anchors & initial scores
    para_meta: dict[int, tuple[float, float]] = {}
    anchors: list[str] = []
    scan_targets = [
        (idx, part.strip())
        for idx, part in enumerate(parts)
        if part and not part.startswith("\n") and len(part.strip()) >= 50
    ]
    scan_total = len(scan_targets)
    scanned = 0
    if scan_targets:
        from concurrent.futures import ThreadPoolExecutor, as_completed

        with ThreadPoolExecutor(max_workers=2) as pool:
            futs = {pool.submit(_score_via_worker, s): (idx, s) for idx, s in scan_targets}
            for fut in as_completed(futs):
                if _polish_cancel.is_set():
                    cancelled = True
                    break
                idx, stripped = futs[fut]
                try:
                    rep = fut.result()
                    sc = float(rep.get("overall_score", 0.0))
                    ra = _zh_raw_avg(rep)
                    para_meta[idx] = (sc, ra)
                    if sc < 25.0 and len(anchors) < 2:
                        anchors.append(stripped)
                except Exception:
                    pass
                scanned += 1
                _report_polish(
                    "Scanning paragraphs",
                    6.0 + 14.0 * scanned / max(1, scan_total),
                    scanned,
                    scan_total,
                    {"step": "scanning", "before_score": round(before_score, 1), "para_total": scan_total},
                )

    _log_polish(
        f"phase scan scanned={scanned}/{scan_total} anchors={len(anchors)} "
        f"t={time.monotonic() - t0:.1f}s"
    )
    rewritten_paragraphs = 0
    rewritten_chunks = 0
    total_chunks = 0
    # Candidates are judged in document context. A paragraph scored on its own is
    # a short, weak-signal text that almost always "improves", while the same
    # sentences pushed the whole document from 60.5 to 92.4 (2026-12-08). So the
    # working document only changes when the full-document score actually drops,
    # which also makes the final score monotone (never worse than the original).
    doc_parts = list(parts)
    doc_score = before_score

    work_total = len(para_meta)
    work_done = 0
    para_results: list[dict] = []
    avoid_refs_global = [str(s) for s in (avoid_snippets or []) if str(s).strip()]
    for idx, part in enumerate(parts):
        if idx not in para_meta:
            continue

        stripped = part.strip()
        if _polish_cancel.is_set() or (
            time_budget and (time.monotonic() - t0) > time_budget
        ):
            cancelled = True
            break
        init_score, init_raw = para_meta[idx]
        if locked_indices and idx in locked_indices:
            para_results.append({
                "index": idx, "original": stripped, "rewritten": stripped,
                "score_before": round(init_score, 1), "score_after": round(init_score, 1),
                "changed": False, "locked": True, "two_stage": False,
            })
            work_done += 1
            continue
        if init_score < threshold:
            para_results.append({
                "index": idx, "original": stripped, "rewritten": stripped,
                "score_before": round(init_score, 1), "score_after": round(init_score, 1),
                "changed": False, "locked": False, "two_stage": False,
            })
            continue

        # Keep structural labels ("摘要：", "关键词：", ...) out of the rewrite and
        # put them back verbatim; otherwise the model silently deletes them.
        label_match = re.match(r"^([\u4e00-\u9fa5A-Za-z]{2,10}[：:])\s*", stripped)
        label = label_match.group(1) if label_match else ""
        body = stripped[len(label) :].strip() if label else stripped
        if len(body) < 50:
            work_done += 1
            continue
        leading = part[: len(part) - len(part.lstrip())]
        trailing = part[len(part.rstrip()) :]

        _report_polish(
            "Rewriting paragraphs",
            20.0 + 74.0 * work_done / max(1, work_total),
            work_done,
            work_total,
            {
                "run": run_index,
                "runs": run_total,
                "para_idx": work_done + 1,
                "para_total": work_total,
                "before_score": round(before_score, 1),
                "current_score": round(doc_score, 1),
                "rewritten_paragraphs": rewritten_paragraphs,
                "model": model_name,
                "scorer": _score_backend,
            },
        )

        # Sentence-sized chunks are far more reliable than asking a 7B model to
        # rewrite a whole 400-char paragraph in one shot.
        # Greedy multi-round descent: feed the paragraph's current best text
        # through another rewrite round and keep the lowest in-context score.
        max_rounds = (
            max(1, min(3, int(paragraph_rounds)))
            if paragraph_rounds
            else (2 if profile["strength"] >= 0.70 else 1)
        )
        best_part = None
        best_body = None
        best_doc = doc_score
        current = body
        current_score = doc_score
        for _round in range(max_rounds):
            if _polish_cancel.is_set():
                break
            chunks = _split_into_chunks(current, 30, 80) if sentence_level else _split_into_chunks(current)
            total_chunks += len(chunks)
            new_chunks: list[str] = []
            round_changed = False
            for chunk_idx, chunk in enumerate(chunks):
                frac = (work_done + (_round + chunk_idx / max(1, len(chunks))) / max(1, max_rounds)) / max(1, work_total)
                _report_polish(
                    "Rewriting paragraphs",
                    20.0 + 74.0 * min(0.99, frac),
                    work_done,
                    work_total,
                    {
                        "run": run_index,
                        "runs": run_total,
                        "round": _round + 1,
                        "max_rounds": max_rounds,
                        "chunk": chunk_idx + 1,
                        "chunks": len(chunks),
                        "para_idx": work_done + 1,
                        "para_total": work_total,
                        "before_score": round(before_score, 1),
                        "current_score": round(doc_score, 1),
                        "rewritten_paragraphs": rewritten_paragraphs,
                        "model": model_name,
                        "scorer": _score_backend,
                    },
                )
                def _in_context(cand, _done=list(new_chunks), _rest="".join(chunks[chunk_idx + 1 :])):
                    para = f"{leading}{label}{''.join(_done)}{cand}{_rest}{trailing}"
                    return "".join(doc_parts[:idx] + [para] + doc_parts[idx + 1 :])

                new_chunk, chunk_changed, chunk_score = _rewrite_chunk(
                    chunk,
                    keep_alive=keep_alive,
                    profile=profile,
                    in_context=_in_context,
                    base_score=current_score,
                )
                if chunk_changed and chunk_score is not None:
                    current_score = chunk_score
                new_chunks.append(new_chunk)
                if chunk_changed:
                    rewritten_chunks += 1
                    round_changed = True
            if not round_changed:
                break
            candidate_body = "".join(new_chunks)
            if not _passes_paragraph_check(body, candidate_body, profile):
                break
            if not _passes_semantic(body, candidate_body):
                break
            new_part = f"{leading}{label}{candidate_body}{trailing}"
            if len(chunks) == 1 and current_score != doc_score:
                trial_score = current_score  # Already scored full-doc in _rewrite_chunk
            else:
                trial = doc_parts[:idx] + [new_part] + doc_parts[idx + 1 :]
                try:
                    trial_score = _document_score("".join(trial))
                except Exception as exc:
                    _log_polish(f"in-context score failed ({exc}); candidate dropped")
                    break
            _log_polish(
                f"para {idx} round {_round + 1}: doc {doc_score:.1f} -> {trial_score:.1f} "
                f"(para alone before {init_score:.1f})"
            )
            if trial_score < best_doc:
                best_doc = trial_score
                best_part = new_part
                best_body = candidate_body
            if best_doc < 25.0:
                break
            current = best_body if best_body else candidate_body
            current_score = best_doc if best_body else trial_score

        used_two_stage = False
        need_avoid = bool(avoid_refs_global and _max_verbatim_overlap(best_body or body, avoid_refs_global) >= 13)
        if auto_two_stage and (best_doc > max(float(threshold or 0.0), 35.0) or need_avoid) and not _polish_cancel.is_set():
            def _ts_ctx(cand):
                para = f"{leading}{label}{cand}{trailing}"
                return "".join(doc_parts[:idx] + [para] + doc_parts[idx + 1 :])
            ts_body, ts_doc = _two_stage_rewrite_paragraph(
                body, keep_alive=keep_alive, profile=profile, in_context_fn=_ts_ctx,
                avoid_refs=avoid_refs_global if avoid_refs_global else None,
            )
            if ts_body and ts_doc is not None and (ts_doc < best_doc or need_avoid):
                best_body = ts_body
                best_part = f"{leading}{label}{ts_body}{trailing}"
                best_doc = ts_doc
                used_two_stage = True

        changed_this = False
        if best_part is not None and (best_doc <= doc_score - profile["accept_delta"] or (need_avoid and best_doc <= doc_score + 2.0)):
            doc_parts[idx] = best_part
            doc_score = best_doc
            rewritten_paragraphs += 1
            changed_this = True
        p_item = {
            "index": idx,
            "original": stripped,
            "rewritten": (best_part.strip() if changed_this and best_part else stripped),
            "score_before": round(init_score, 1),
            "score_after": round(best_doc if changed_this else init_score, 1),
            "changed": changed_this,
            "locked": False,
            "two_stage": used_two_stage,
        }
        para_results.append(p_item)
        if _JOB_STORE is not None and job_id:
            try:
                _JOB_STORE.save_paragraph_result(job_id, p_item)
            except Exception:
                pass
        work_done += 1
        _report_polish(
            "Rewriting paragraphs",
            20.0 + 74.0 * work_done / max(1, work_total),
            work_done,
            work_total,
            {
                "run": run_index,
                "runs": run_total,
                "para_idx": work_done + 1,
                "para_total": work_total,
                "before_score": round(before_score, 1),
                "current_score": round(doc_score, 1),
                "rewritten_paragraphs": rewritten_paragraphs,
                "model": model_name,
                "scorer": _score_backend,
            },
        )

    _log_polish(
        f"phase rewrite rewritten={rewritten_paragraphs}/{work_total} "
        f"chunks={rewritten_chunks}/{total_chunks} "
        f"strength={profile['strength']} scorer={_score_backend} "
        f"t={time.monotonic() - t0:.1f}s"
    )
    polished_text = "".join(doc_parts)
    _report_polish(
        "Checking final result",
        96.0,
        work_done,
        work_total,
        {"step": "final", "current_score": round(doc_score, 1), "rewritten_paragraphs": rewritten_paragraphs},
    )
    # doc_score is already the full-document score of polished_text.
    after_score: float | None = doc_score
    after_score_note = "cancelled" if _polish_cancel.is_set() else ""

    _log_polish(
        f"phase final after={after_score} note={after_score_note or '-'} "
        f"t={time.monotonic() - t0:.1f}s"
    )
    return {
        "polished_text": polished_text,
        "before_score": round(before_score, 1),
        "after_score": round(after_score, 1) if after_score is not None else None,
        "after_score_note": after_score_note or None,
        "cancelled": cancelled,
        "rewritten_paragraphs": rewritten_paragraphs,
        "gpu_tier": tier,
        "mode": mode,
        "strength": profile["strength"],
        "polish_model": _select_polish_model(gpu_info),
        "paragraphs_detail": para_results,
    }


def _idle_reaper_loop() -> None:
    while True:
        time.sleep(IDLE_CHECK_INTERVAL_SEC)
        if _polish_active:
            continue
        if time.monotonic() - _last_activity >= IDLE_TIMEOUT_SEC:
            if _get_worker_state() != "standby":
                stop_worker_and_unload()
            else:
                unload_ollama_model()
            _touch_activity()


class LauncherHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        return

    def _cors_origin(self) -> str:
        origin = self.headers.get("Origin", "").strip()
        if origin in ALLOWED_ORIGINS or origin.startswith(
            ("http://localhost", "http://127.0.0.1")
        ):
            return origin
        return PRIMARY_ORIGIN

    def _send_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", self._cors_origin())
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Private-Network", "true")
        self.send_header("Vary", "Origin")

    def _send_json(self, status: int, data: dict) -> None:
        body = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        self.wfile.flush()

    def _read_body(self) -> bytes:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return b""
        return self.rfile.read(length)

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()
        self.wfile.flush()

    def do_GET(self) -> None:
        _touch_activity()
        path = self.path.split("?", 1)[0]
        if path == "/launcher/polish-status":
            self._send_json(200, {"active": _polish_active, **_polish_progress})
            return
        if path == "/launcher/status":
            gpu_info = _detect_gpu_info()
            self._send_json(
                200,
                {
                    "launcher": "online",
                    "worker_state": _get_worker_state(),
                    **gpu_info,
                    "polish_available": _check_ollama_available(),
                    "polish_model": _select_polish_model(gpu_info),
                    "bundle_version": _read_local_bundle_version(),
                    "work_dir": str(WORK_DIR),
                    "worker_device": WORKER_DEVICE,
                    "semantic_enabled": SEMANTIC_ENABLED,
                    "version": _read_backend_code_version(),
                },
            )
            return
        if path == "/launcher/update/check":
            try:
                import update as _st_update
                plan = _st_update.check_update(WORK_DIR, timeout=8.0)
                plan.pop("manifest", None)
                self._send_json(200, plan)
            except Exception as e:
                self._send_json(502, {"ok": False, "error": f"Update check failed: {e}"})
            return

        if path == "/launcher/jobs":
            if _JOB_STORE is None:
                self._send_json(200, {"jobs": []})
                return
            self._send_json(200, {"jobs": _JOB_STORE.list_jobs(limit=50)})
            return

        if path.startswith("/launcher/jobs/") and path.endswith("/events"):
            jid = path[len("/launcher/jobs/") : -len("/events")].strip("/")
            if _JOB_STORE is None or not jid:
                self._send_json(404, {"error": "Job not found"})
                return
            job = _JOB_STORE.get_job(jid)
            if not job:
                self._send_json(404, {"error": "Job not found"})
                return
            self.send_response(200)
            self._send_cors_headers()
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.send_header("Connection", "keep-alive")
            self.end_headers()
            q = _JOB_STORE.bus.subscribe(jid)
            try:
                init_evt = {"event": "snapshot", "job": _JOB_STORE.slim_snapshot(job)}
                self.wfile.write(f"data: {json.dumps(init_evt, ensure_ascii=False)}\n\n".encode("utf-8"))
                self.wfile.flush()
                while job.get("status") in ("queued", "running"):
                    try:
                        evt = q.get(timeout=15.0)
                        self.wfile.write(f"data: {json.dumps(evt, ensure_ascii=False)}\n\n".encode("utf-8"))
                        self.wfile.flush()
                        if evt.get("event") in ("done", "error"):
                            break
                    except Exception:
                        self.wfile.write(b": ping\n\n")
                        self.wfile.flush()
                        cur = _JOB_STORE.get_job(jid)
                        if not cur or cur.get("status") not in ("queued", "running"):
                            break
            except OSError:
                pass
            finally:
                _JOB_STORE.bus.unsubscribe(jid, q)
            return

        if path.startswith("/launcher/jobs/"):
            jid = path[len("/launcher/jobs/") :].strip("/")
            if _JOB_STORE is None or not jid:
                self._send_json(404, {"error": "Job not found"})
                return
            job = _JOB_STORE.get_job(jid)
            if not job:
                self._send_json(404, {"error": "Job not found"})
                return
            self._send_json(200, {"job": job})
            return

        if any(path.startswith(prefix) for prefix in PROXY_PREFIXES):
            self._proxy_to_worker("GET")
            return

        self._send_json(404, {"error": "Not found"})

    def do_DELETE(self) -> None:
        _touch_activity()
        path = self.path.split("?", 1)[0]
        if path.startswith("/launcher/jobs/"):
            jid = path[len("/launcher/jobs/") :].strip("/")
            ok = _JOB_STORE.delete_job(jid) if (_JOB_STORE is not None and jid) else False
            self._send_json(200 if ok else 404, {"deleted": ok, "job_id": jid})
            return
        self._send_json(404, {"error": "Not found"})

    def do_POST(self) -> None:
        _touch_activity()
        path = self.path.split("?", 1)[0]

        if path == "/launcher/polish/cancel":
            _polish_cancel.set()
            self._send_json(200, {"status": "cancelling"})
            return

        if path == "/launcher/start":
            state, sync_info = start_worker()
            resp = {
                "status": "ok",
                "worker_state": state,
                **sync_info,
            }
            self._send_json(200, resp)
            return

        if path == "/launcher/stop":
            stop_worker_and_unload()
            self._send_json(200, {"status": "stopped", "worker_state": "standby"})
            return

        if path == "/launcher/update/apply":
            try:
                import update as _st_update
                res = _st_update.apply_update(WORK_DIR, timeout=30.0)
                self._send_json(200, res)
                if res.get("restart_required"):
                    def _delayed_reexec() -> None:
                        deadline = time.monotonic() + 1800.0
                        while globals().get("_polish_active") and time.monotonic() < deadline:
                            time.sleep(1.5)
                        time.sleep(0.6)
                        stop_worker_and_unload()
                        os.execv(sys.executable, [sys.executable] + sys.argv)
                    threading.Thread(target=_delayed_reexec, daemon=True).start()
            except Exception as e:
                self._send_json(502, {"ok": False, "error": f"Update failed: {e}"})
            return

        if path == "/launcher/restart-if-idle":
            def _idle_reexec() -> None:
                deadline = time.monotonic() + 1800.0
                while globals().get("_polish_active") and time.monotonic() < deadline:
                    time.sleep(1.5)
                time.sleep(0.5)
                stop_worker_and_unload()
                os.execv(sys.executable, [sys.executable] + sys.argv)
            threading.Thread(target=_idle_reexec, daemon=True).start()
            self._send_json(200, {"status": "restart_scheduled", "busy": bool(globals().get("_polish_active"))})
            return

        if path == "/api/polish/docx/extract":
            if _docx_pipe is None:
                self._send_json(500, {"error": "docx_pipeline module unavailable"})
                return
            try:
                import base64 as _b64
                raw = self._read_body()
                req = json.loads(raw.decode("utf-8")) if raw else {}
                docx_bytes = _b64.b64decode(req.get("docx_b64") or "")
                res = _docx_pipe.extract_docx_paragraphs(docx_bytes)
                self._send_json(200, res)
            except Exception as e:
                self._send_json(400, {"error": f"DOCX extract failed: {e}"})
            return

        if path == "/api/polish/docx/export":
            if _docx_pipe is None:
                self._send_json(500, {"error": "docx_pipeline module unavailable"})
                return
            try:
                import base64 as _b64
                raw = self._read_body()
                req = json.loads(raw.decode("utf-8")) if raw else {}
                docx_bytes = _b64.b64decode(req.get("docx_b64") or "")
                replacements = {int(k): str(v) for k, v in (req.get("replacements") or {}).items()}
                mode = "diff" if str(req.get("mode", "clean")) == "diff" else "clean"
                out_bytes = _docx_pipe.rebuild_docx(docx_bytes, replacements, mode=mode)
                self.send_response(200)
                self._send_cors_headers()
                self.send_header("Content-Type", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
                self.send_header("Content-Length", str(len(out_bytes)))
                self.end_headers()
                self.wfile.write(out_bytes)
                self.wfile.flush()
            except Exception as e:
                self._send_json(400, {"error": f"DOCX export failed: {e}"})
            return

        if path == "/api/polish/paragraph":
            try:
                raw = self._read_body()
                req = json.loads(raw.decode("utf-8")) if raw else {}
                para = str(req.get("paragraph") or "").strip()
                if len(para) < 20:
                    self._send_json(400, {"error": "Paragraph too short"})
                    return
                res = _polish_single_paragraph(
                    para,
                    strength=float(req["strength"]) if req.get("strength") is not None else None,
                    anchors=req.get("anchors") if isinstance(req.get("anchors"), list) else None,
                    auto_two_stage=bool(req.get("auto_two_stage", True)),
                    avoid_snippets=req.get("avoid_snippets") if isinstance(req.get("avoid_snippets"), list) else None,
                    previous_candidate=req.get("previous_candidate"),
                )
                self._send_json(200, res)
            except Exception as e:
                self._send_json(500, {"error": f"Paragraph polish failed: {e}"})
            return

        if path == "/launcher/jobs/batch":
            if _JOB_STORE is None:
                self._send_json(500, {"error": "job_store unavailable"})
                return
            try:
                raw = self._read_body()
                req = json.loads(raw.decode("utf-8")) if raw else {}
                items = req.get("items") or []
                if not isinstance(items, list) or not items:
                    self._send_json(400, {"error": "items array required"})
                    return
                job_ids = []
                for item in items[:20]:
                    txt = str(item.get("text") or "").strip()
                    fname = str(item.get("filename") or "document.txt")[:160]
                    if len(txt) < 50:
                        continue
                    opts = {
                        "strength": item.get("strength", 0.9),
                        "threshold": item.get("threshold", 0),
                        "auto_two_stage": bool(item.get("auto_two_stage", True)),
                        "avoid_snippets": item.get("avoid_snippets") or [],
                        "anchors": item.get("anchors") or [],
                        "docx_b64": item.get("docx_b64") or "",
                        "docx_indices": item.get("docx_indices") or [],
                    }
                    j = _JOB_STORE.create_job(kind="polish", input_text=txt, filename=fname, options=opts, status="queued")
                    job_ids.append(j["job_id"])
                    if hasattr(self.server, "batch_worker") and self.server.batch_worker is not None:
                        self.server.batch_worker.enqueue(j["job_id"])
                self._send_json(200, {"job_ids": job_ids})
            except Exception as e:
                self._send_json(400, {"error": f"Batch submit failed: {e}"})
            return

        if path == "/api/calibration/sync":
            try:
                result = sync_calibration(reload_worker=True)
                self._send_json(200, result)
            except Exception as e:
                self._send_json(502, {"error": f"Calibration sync failed: {e}"})
            return

        if path == "/api/polish":
            job_started = time.monotonic()
            job_text = ""
            try:
                raw = self._read_body()
                req = json.loads(raw.decode("utf-8")) if raw else {}
                job_text = str(req.get("text", "")).strip()
                text = job_text
                if len(text) < 50:
                    self._send_json(
                        400, {"error": "Text must be at least 50 characters."}
                    )
                    return
                threshold = float(req.get("threshold", 0))
                mode = req.get("mode")
                max_rounds = int(req["max_rounds"]) if req.get("max_rounds") is not None else None
                cands = (
                    int(req["candidates_per_round"])
                    if req.get("candidates_per_round") is not None
                    else None
                )
                use_decon = (
                    bool(req["use_deconstruct"])
                    if req.get("use_deconstruct") is not None
                    else None
                )
                runs = max(1, min(3, int(req.get("runs", 2) or 2)))
                paragraph_rounds = max(1, min(3, int(req.get("rounds", 2) or 2)))
                use_surgery = bool(req.get("style_surgery", False))
                sentence_level = bool(req.get("sentence_level", False))
                auto_two_stage = bool(req.get("auto_two_stage", False))
                raw_avoid = req.get("avoid_snippets")
                avoid_snippets = [str(s).strip() for s in raw_avoid if str(s).strip()][:80] if isinstance(raw_avoid, list) else []
                raw_locked = req.get("locked_indices")
                locked_indices = {int(x) for x in raw_locked} if isinstance(raw_locked, list) else None
                raw_anchors = req.get("anchors")
                keyword_anchors = (
                    [str(a).strip() for a in raw_anchors if str(a).strip()][:12]
                    if isinstance(raw_anchors, list)
                    else []
                )
                try:
                    time_budget = float(req.get("time_budget", 1200) or 1200)
                except (TypeError, ValueError):
                    time_budget = 1200.0
                strength = None
                if req.get("strength") is not None:
                    try:
                        strength = max(0.0, min(1.0, float(req["strength"])))
                    except (TypeError, ValueError):
                        strength = None
                global _polish_active, _score_backend, _active_job_id
                raw_det = str(req.get("detect_backend") or "auto").strip().lower()
                if raw_det == "server":
                    resolved_score_backend = "server"
                elif raw_det == "local":
                    resolved_score_backend = "local"
                else:
                    vram_gb = float(_detect_gpu_info().get("vram_total_gb") or 0.0)
                    vram_thresh = float(_get_polish_config().get("server_score_vram_threshold_gb", 10.0))
                    resolved_score_backend = "server" if vram_gb <= vram_thresh else "local"
                detect_backend = resolved_score_backend
                with _polish_start_lock:
                    busy = _polish_active
                    if not busy:
                        _polish_active = True
                        _polish_cancel.clear()
                        _score_backend = resolved_score_backend
                if busy:
                    if _polish_cancel.is_set():
                        msg = ("上一个任务正在停止，请几秒后重试。 / "
                               "The previous polish job is stopping; retry in a few seconds.")
                    else:
                        msg = ("本机已有一个润色任务在运行（可点「终止任务」停止）。 / "
                               "A local polish job is already running (use Stop to cancel it).")
                    self._send_json(409, {"error": msg, **_polish_progress})
                    return
                _log_polish(
                    f"start chars={len(text)} threshold={threshold:g} "
                    f"mode={mode or 'auto'} rounds={max_rounds} cands={cands} "
                    f"strength={strength if strength is not None else 'default'} "
                    f"scorer={_score_backend}"
                )
                _active_job_id = None
                if _JOB_STORE is not None:
                    try:
                        _job_rec = _JOB_STORE.create_job(
                            kind="polish",
                            input_text=text,
                            filename=str(req.get("filename") or "")[:160],
                            options={"strength": strength, "auto_two_stage": auto_two_stage},
                            status="running",
                        )
                        _active_job_id = _job_rec["job_id"]
                    except Exception:
                        _active_job_id = None
                _report_polish("Queued", 2)
                client_done = threading.Event()
                threading.Thread(
                    target=_watch_client_disconnect,
                    args=(self.connection, client_done),
                    daemon=True,
                ).start()
                try:
                    result = None
                    for _run in range(runs):
                        attempt = _polish_text(
                            text,
                            threshold=threshold,
                            mode=mode,
                            max_rounds=max_rounds,
                            candidates_per_round=cands,
                            use_deconstruct=use_decon,
                            strength=strength,
                            paragraph_rounds=paragraph_rounds,
                            style_surgery=use_surgery,
                            sentence_level=sentence_level,
                            time_budget=time_budget,
                            run_index=_run + 1,
                            run_total=runs,
                            keyword_anchors=keyword_anchors,
                            auto_two_stage=auto_two_stage,
                            avoid_snippets=avoid_snippets,
                            locked_indices=locked_indices,
                            job_id=_active_job_id,
                        )
                        if result is None or (
                            attempt.get("after_score") is not None
                            and (
                                result.get("after_score") is None
                                or attempt["after_score"] < result["after_score"]
                            )
                        ):
                            result = attempt
                        if attempt.get("cancelled") or _polish_cancel.is_set():
                            break
                        if attempt.get("after_score") is not None and attempt["after_score"] <= 25.0:
                            break  # already good; no need for more runs
                    # Never hand back a text that scores worse than the original.
                    if result is not None and not result.get("cancelled"):
                        b, a = result.get("before_score"), result.get("after_score")
                        if a is None or b is None or a >= b:
                            result.update(
                                polished_text=text,
                                after_score=b,
                                rewritten_paragraphs=0,
                                after_score_note="no_improvement: original kept",
                            )
                finally:
                    if _JOB_STORE is not None and _active_job_id:
                        try:
                            if result is not None:
                                _JOB_STORE.complete_job(
                                    _active_job_id,
                                    result.get("polished_text", ""),
                                    paragraphs=result.get("paragraphs_detail"),
                                    meta={"before_score": result.get("before_score"), "after_score": result.get("after_score")},
                                    status="stopped" if result.get("cancelled") else "completed",
                                )
                        except Exception:
                            pass
                    _active_job_id = None
                    client_done.set()
                    _polish_active = False
                    _polish_progress.pop("detail", None)
                    _polish_progress.update(phase="idle", percent=100, updated_at=time.time())
                    _touch_activity()
                _log_polish(
                    f"ok chars={len(text)} rewritten={result.get('rewritten_paragraphs')} "
                    f"before={result.get('before_score')} after={result.get('after_score')} "
                    f"note={result.get('after_score_note')} "
                    f"elapsed={time.monotonic() - job_started:.1f}s"
                )
                try:
                    self._send_json(200, result)
                except OSError:
                    _log_polish("client already gone; result not delivered")
            except Exception as e:
                _log_polish(
                    f"FAILED chars={len(job_text)} "
                    f"elapsed={time.monotonic() - job_started:.1f}s error={e}"
                )
                _polish_progress.update(phase="failed", percent=0, updated_at=time.time())
                try:
                    self._send_json(500, {"error": f"Polish failed: {e}"})
                except OSError:
                    pass
            return

        if any(path.startswith(prefix) for prefix in PROXY_PREFIXES):
            self._proxy_to_worker("POST")
            return

        self._send_json(404, {"error": "Not found"})

    def _proxy_to_worker(self, method: str) -> None:
        if not ensure_worker_ready():
            self._send_json(503, {"error": "Worker failed to start or become ready"})
            return

        body = self._read_body() if method == "POST" else None
        fwd_headers = {}
        for key, val in self.headers.items():
            if key.lower() in (
                "host",
                "connection",
                "content-length",
                "accept-encoding",
            ):
                continue
            fwd_headers[key] = val

        conn = None
        try:
            conn = http.client.HTTPConnection(WORKER_HOST, WORKER_PORT, timeout=3600)
            conn.request(method, self.path, body=body, headers=fwd_headers)
            resp = conn.getresponse()

            content_type = resp.getheader("Content-Type", "")
            is_sse = "text/event-stream" in content_type.lower()

            self.send_response(resp.status)
            self._send_cors_headers()
            for key, val in resp.getheaders():
                lk = key.lower()
                if lk.startswith("access-control-") or lk in (
                    "transfer-encoding",
                    "connection",
                    "server",
                    "date",
                ):
                    continue
                self.send_header(key, val)

            if is_sse:
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "close")
                self.end_headers()
                self.close_connection = True
                while True:
                    chunk = resp.read1(4096)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
            else:
                data = resp.read()
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                if data:
                    self.wfile.write(data)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            try:
                self._send_json(502, {"error": f"Proxy error: {e}"})
            except Exception:
                pass
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass


def _startup_update_check() -> None:
    if os.getenv("SLOPTOTAL_NO_UPDATE_CHECK") == "1":
        return
    try:
        import update as _st_update
        plan = _st_update.check_update(WORK_DIR, timeout=4.0)
    except Exception as e:
        print(f"[sloptotal] Update check skipped ({e})", flush=True)
        return
    if plan.get("up_to_date"):
        return
    print(
        f"[sloptotal] Backend update available: {plan['current_version']} -> {plan['remote_version']} "
        f"(+{plan['add_count']} add, ~{plan['update_count']} update, -{plan['delete_count']} delete)",
        flush=True,
    )
    if plan.get("notes"):
        print(f"[sloptotal] Notes: {plan['notes']}", flush=True)
    should_apply = os.getenv("SLOPTOTAL_AUTO_UPDATE") == "1"
    if not should_apply and sys.stdin.isatty():
        try:
            ans = input("[sloptotal] Update backend before starting? [y/N]: ").strip().lower()
            should_apply = ans in ("y", "yes")
        except EOFError:
            should_apply = False
    if should_apply:
        try:
            res = _st_update.apply_update(WORK_DIR, timeout=30.0)
            print(
                f"[sloptotal] Updated to {res['remote_version']} "
                f"(+{len(res['added'])} ~{len(res['updated'])} -{len(res['deleted'])}).",
                flush=True,
            )
            if res.get("restart_required"):
                print("[sloptotal] Restarting launcher...", flush=True)
                os.execv(sys.executable, [sys.executable] + sys.argv)
        except Exception as e:
            print(f"[sloptotal] Update failed, continuing with current version: {e}", flush=True)
    else:
        print("[sloptotal] Skipped update. Run ./update.sh (or update.bat) or update from Compute Allocation.", flush=True)


def main() -> None:
    _startup_update_check()
    FEEDBACK_DIR.mkdir(parents=True, exist_ok=True)
    MODELS_DIR.mkdir(parents=True, exist_ok=True)

    reaper = threading.Thread(target=_idle_reaper_loop, daemon=True)
    reaper.start()

    server = ThreadingHTTPServer((LAUNCHER_HOST, LAUNCHER_PORT), LauncherHandler)
    if _JOB_STORE is not None and _job_store_mod is not None:
        def _run_batch_job(job: dict) -> None:
            global _polish_active, _active_job_id
            jid = job["job_id"]
            opts = job.get("options") or {}
            while _polish_active:
                time.sleep(1.5)
            with _polish_start_lock:
                _polish_active = True
                _polish_cancel.clear()
                _active_job_id = jid
            try:
                _JOB_STORE.update_progress(jid, {"phase": "running", "percent": 2.0}, status="running")
                res = _polish_text(
                    job.get("input_text", ""),
                    threshold=float(opts.get("threshold", 0) or 0),
                    strength=float(opts["strength"]) if opts.get("strength") is not None else 0.9,
                    keyword_anchors=opts.get("anchors") or [],
                    auto_two_stage=bool(opts.get("auto_two_stage", True)),
                    avoid_snippets=opts.get("avoid_snippets") or [],
                    job_id=jid,
                )
                _JOB_STORE.complete_job(
                    jid,
                    res.get("polished_text", ""),
                    paragraphs=res.get("paragraphs_detail"),
                    meta={"before_score": res.get("before_score"), "after_score": res.get("after_score")},
                    status="stopped" if res.get("cancelled") else "completed",
                )
            finally:
                _active_job_id = None
                _polish_active = False
        server.batch_worker = _job_store_mod.BatchQueueWorker(_JOB_STORE, _run_batch_job)
    else:
        server.batch_worker = None
    server.daemon_threads = True
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        stop_worker_and_unload()
        server.server_close()


if __name__ == "__main__":
    main()

