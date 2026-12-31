#!/usr/bin/env python3
"""
SlopTotal On-Demand Wake Proxy & Hybrid Compute Coordinator.

Listens on 127.0.0.1:8001 (~12 MB RAM):
1. Serves /static/* directly from disk (zero container wake needed).
2. When user selects "Local GPU" mode (cookie st_compute=local), serves pre-rendered
   HTML shells for / and /report/local directly from /home/sloptotal/web/shells/
   WITHOUT waking the local 12 GB Docker container.
3. Provides centralized always-on endpoints (zero container wake needed):
   - GET  /api/calibration/live   : returns merged base + learned weights (CORS *)
   - POST /api/feedback/external  : records feedback from Local GPU reports into
                                    /home/sloptotal/feedback/ and re-optimizes weights
4. When in "Server (CPU)" mode, wakes the `sloptotal` Docker container on demand
   with a live progress bar UI and stops it automatically after 15m idle.
"""

from __future__ import annotations

import copy
import hashlib
import http.client
import io
import json
import logging
import math
import mimetypes
import os
import re
import subprocess
import tarfile
import threading
import time
import urllib.error
import urllib.request
from collections import OrderedDict
from datetime import datetime, timezone
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

import user_store

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "web" / "static"
SHELLS_DIR = BASE_DIR / "web" / "shells"
FEEDBACK_DIR = BASE_DIR / "feedback"
AGENT_BRIDGE_DIR = BASE_DIR / "agent-bridge"
BASE_CAL_PATH = BASE_DIR / "app" / "calibration.json"
RECORDS_PATH = FEEDBACK_DIR / "records.jsonl"
LEARNED_PATH = FEEDBACK_DIR / "learned_calibration.json"

LISTEN_HOST = os.getenv("WAKE_LISTEN_HOST", "127.0.0.1")
LISTEN_PORT = int(os.getenv("WAKE_LISTEN_PORT", "8001"))
UPSTREAM_HOST = os.getenv("WAKE_UPSTREAM_HOST", "127.0.0.1")
UPSTREAM_PORT = int(os.getenv("WAKE_UPSTREAM_PORT", "8000"))
CONTAINER_NAME = os.getenv("WAKE_CONTAINER_NAME", "sloptotal")
IDLE_TIMEOUT = int(os.getenv("IDLE_TIMEOUT_SECONDS", "900"))  # 15 minutes
PRELOAD_TARGET = int(os.getenv("WAKE_PRELOAD_TARGET", "15"))
WAKE_WAIT_TIMEOUT = int(os.getenv("WAKE_WAIT_TIMEOUT", "180"))
REMOTE_GPU_URL = os.getenv("REMOTE_GPU_URL", "").strip().rstrip("/")

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [wake-proxy] %(levelname)s %(message)s",
)
log = logging.getLogger("wake-proxy")

HOP_BY_HOP = frozenset(
    {
        "connection",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailers",
        "transfer-encoding",
        "upgrade",
    }
)

_FB_LOCK = threading.Lock()
_LABEL_TARGET = {"human": 0.0, "ai": 1.0, "mixed": 0.6}


class State:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.last_activity = time.monotonic()
        self.active_requests = 0
        self.starting = False
        self.start_requested_at: float | None = None
        self.last_error: str | None = None

    def touch(self) -> None:
        with self.lock:
            self.last_activity = time.monotonic()

    def enter_request(self) -> None:
        with self.lock:
            self.active_requests += 1
            self.last_activity = time.monotonic()

    def leave_request(self) -> None:
        with self.lock:
            self.active_requests = max(0, self.active_requests - 1)
            self.last_activity = time.monotonic()


STATE = State()


# ---- Centralized Calibration & Feedback Optimizer (Host-side, zero Docker wake) ----


def _logit(p: float, eps: float = 0.05) -> float:
    p = min(max(p, eps), 1.0 - eps)
    return math.log(p / (1.0 - p))


def get_live_calibration_payload() -> dict:
    base = json.loads(BASE_CAL_PATH.read_text(encoding="utf-8")) if BASE_CAL_PATH.exists() else {}
    learned = {}
    if LEARNED_PATH.exists():
        try:
            learned = json.loads(LEARNED_PATH.read_text(encoding="utf-8"))
        except Exception:
            learned = {}

    merged = copy.deepcopy(base)
    for sec_name, sec_data in learned.get("sections", {}).items():
        if isinstance(sec_data, dict) and "weights" in sec_data:
            base_sec = merged.get(sec_name, {})
            base_weights = dict(base_sec.get("weights", {}))
            combined = dict(base_sec)
            combined.update(sec_data)
            combined["weights"] = {**base_weights, **sec_data["weights"]}
            merged[sec_name] = combined

    return {
        "calibration": merged,
        "learned": learned,
    }


def _sync_tracked_files() -> list[tuple[str, Path]]:
    """List server architecture + calibration files synced to local GPU workers."""
    items: list[tuple[str, Path]] = []
    app_dir = BASE_DIR / "app"
    for rel in [
        "analyzer.py",
        "main.py",
        "calibration.py",
        "calibration.json",
        "feedback_optimizer.py",
        "routes/api.py",
    ]:
        p = app_dir / rel
        if p.is_file():
            items.append((f"app/{rel}", p))
    for p in sorted((app_dir / "engines").glob("classifier_zh_*.py")):
        items.append((f"app/engines/{p.name}", p))
    if LEARNED_PATH.is_file():
        items.append(("feedback/learned_calibration.json", LEARNED_PATH))
    return items


def get_sync_manifest() -> dict:
    files = {}
    h_all = hashlib.sha256()
    for arcname, path in _sync_tracked_files():
        data = path.read_bytes()
        digest = hashlib.sha256(data).hexdigest()[:16]
        files[arcname] = {"sha256": digest, "size": len(data)}
        h_all.update(arcname.encode("utf-8"))
        h_all.update(data)
    return {
        "bundle_version": h_all.hexdigest()[:16],
        "engines_total": 27,
        "preload_target": PRELOAD_TARGET,
        "files": files,
        "bundle_url": "/api/sync/bundle.tar.gz",
        "calibration_url": "/api/calibration/live",
    }


def build_sync_bundle_bytes() -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for arcname, path in _sync_tracked_files():
            tf.add(path, arcname=arcname)
    return buf.getvalue()


def _engine_name_to_key() -> dict[str, str]:
    import re

    mapping: dict[str, str] = {}
    try:
        analyzer_src = (BASE_DIR / "app" / "analyzer.py").read_text(encoding="utf-8")
        cls_to_name: dict[str, str] = {}
        for py in (BASE_DIR / "app" / "engines").glob("*.py"):
            src = py.read_text(encoding="utf-8")
            cm = re.search(r"class\s+(\w+)\(BaseEngine\)", src)
            nm = re.search(r"def name\(self\).*?return\s+[\"']([^\"']+)[\"']", src, re.S)
            if cm and nm:
                cls_to_name[cm.group(1)] = nm.group(1)
        for m in re.finditer(r'\("([a-z0-9_]+)",\s*(\w+)\(\)\)', analyzer_src):
            if m.group(2) in cls_to_name:
                mapping[cls_to_name[m.group(2)]] = m.group(1)
        for m in re.finditer(r"(_\w+_engine)\s*=\s*(\w+)\(\)", analyzer_src):
            km = re.search(rf'\("([a-z0-9_]+)",\s*{re.escape(m.group(1))}\)', analyzer_src)
            if km and m.group(2) in cls_to_name:
                mapping[cls_to_name[m.group(2)]] = km.group(1)
    except Exception as e:
        log.warning("engine_name_to_key parse warning: %s", e)
    return mapping


def _optimize_section_host(section_name: str, base_sec: dict, records: list[dict]) -> dict | None:
    labeled = [r for r in records if r.get("label") in _LABEL_TARGET and r.get("engine_scores")]
    if not labeled:
        return None
    base_weights = dict(base_sec.get("weights", {}))
    keys = list(base_weights.keys())
    if not keys:
        return None

    eps = float(base_sec.get("logit_eps", 0.05 if section_name == "chinese" else 0.01))
    b0 = float(base_sec.get("intercept", 0.0))
    w0 = [float(base_weights[k]) for k in keys]

    X = [[_logit(float(r["engine_scores"][k]), eps) if k in r["engine_scores"] else 0.0 for k in keys] for r in labeled]
    M = [[k in r["engine_scores"] for k in keys] for r in labeled]
    Y = [_LABEL_TARGET[r["label"]] for r in labeled]

    n = len(X)
    reg_w = max(0.08, 1.5 / (n + 2.0))
    reg_b = max(0.05, 1.0 / (n + 2.0))
    active_zh_set = {"classifier_zh_xiaoyu", "classifier_zh_bert", "classifier_zh_mpu", "classifier_zh_paperpass"}
    if section_name == "chinese":
        for j, k in enumerate(keys):
            if k not in active_zh_set:
                w0[j] = 0.0
        M = [[(present and keys[j] in active_zh_set) for j, present in enumerate(row)] for row in M]
    w = list(w0)
    b = b0
    lr = 0.05

    for _ in range(300):
        grad_b = 0.0
        grad_w = [0.0] * len(keys)
        counts = [0] * len(keys)
        for xi, mi, yi in zip(X, M, Y):
            z = max(min(b + sum(wj * xj for wj, xj in zip(w, xi)), 20.0), -20.0)
            err = (1.0 / (1.0 + math.exp(-z))) - yi
            grad_b += err
            for j, (xj, present) in enumerate(zip(xi, mi)):
                if present:
                    grad_w[j] += err * xj
                    counts[j] += 1
        b = max(min(b - lr * (grad_b / n + reg_b * (b - b0)), 6.0), -6.0)
        for j in range(len(keys)):
            if counts[j] == 0:
                continue
            gw = grad_w[j] / counts[j] + reg_w * (w[j] - w0[j])
            w[j] = max(0.0, min(2.0, w[j] - lr * gw))

    if section_name == "chinese":
        active_zh = {
            "classifier_zh_xiaoyu",
            "classifier_zh_bert",
            "classifier_zh_mpu",
            "classifier_zh_paperpass",
        }
        for j, k in enumerate(keys):
            if k not in active_zh:
                w[j] = 0.0

    new_sec = dict(base_sec)
    new_sec["intercept"] = round(b, 4)
    new_sec["weights"] = {k: round(wj, 4) for k, wj in zip(keys, w)}
    new_sec["feedback_samples"] = n
    new_sec["updated_at"] = datetime.now(timezone.utc).isoformat()
    return new_sec


def handle_external_feedback(payload: dict) -> dict:
    """Save feedback from a Local GPU report directly on host and re-optimize weights."""
    label = str(payload.get("label", "")).strip()
    if label not in ("human", "ai", "mixed", "unsure"):
        raise ValueError("Invalid label")

    report = payload.get("report") or {}
    report_id = str(payload.get("report_id") or report.get("id") or f"local_{int(time.time())}")[:24]
    full_text_peek = str(payload.get("text") or report.get("text_excerpt") or "")
    han_cnt = len(re.findall(r"[\u4e00-\u9fff]", full_text_peek))
    lang = str(report.get("language") or payload.get("language") or "").strip().lower()
    if not lang or (lang == "en" and han_cnt >= 15):
        lang = "zh" if han_cnt >= 15 else "en"
    full_text = str(payload.get("text") or report.get("text_excerpt") or "")

    name_to_key = _engine_name_to_key()
    engine_scores: dict[str, float] = dict(payload.get("engine_scores") or {})
    if not engine_scores:
        for er in report.get("engine_results", []):
            key = er.get("key") or name_to_key.get(er.get("engine_name", ""))
            if key and er.get("score") is not None:
                engine_scores[key] = float(er["score"])

    now = datetime.now(timezone.utc).isoformat()
    record = {
        "report_id": report_id,
        "created_at": now,
        "language": lang,
        "label": label,
        "old_score": report.get("overall_score"),
        "word_count": report.get("word_count"),
        "engine_scores": engine_scores,
        "text": full_text,
        "note": "local_gpu",
    }

    with _FB_LOCK:
        FEEDBACK_DIR.mkdir(parents=True, exist_ok=True)
        with RECORDS_PATH.open("a", encoding="utf-8") as f:
            f.write(json.dumps(record, ensure_ascii=False) + "\n")

        sample_dir = FEEDBACK_DIR / "samples" / label
        sample_dir.mkdir(parents=True, exist_ok=True)
        (sample_dir / f"{report_id}.txt").write_text(
            f"# report_id: {report_id}\n# label: {label}\n# language: {lang}\n"
            f"# old_score: {report.get('overall_score')}\n# created_at: {now}\n\n{full_text}",
            encoding="utf-8",
        )

        # Load deduped records and optimize
        by_id: OrderedDict[str, dict] = OrderedDict()
        for line in RECORDS_PATH.read_text(encoding="utf-8").splitlines():
            if line.strip():
                try:
                    rec = json.loads(line)
                    rid = rec.get("report_id") or rec.get("id")
                    if rid:
                        by_id[rid] = rec
                except Exception:
                    pass
        records = list(by_id.values())

        optimized = False
        preview_score = None
        if label in _LABEL_TARGET:
            base = json.loads(BASE_CAL_PATH.read_text(encoding="utf-8"))
            by_sec: dict[str, list[dict]] = {}
            for r in records:
                rl = r.get("language") or "en"
                sec = "english" if rl == "en" else ("chinese" if rl == "zh" and "chinese" in base else "multilingual")
                by_sec.setdefault(sec, []).append(r)

            learned = {"updated_at": now, "total_records": len(records), "sections": {}}
            for sname, srecs in by_sec.items():
                if sname in base:
                    opt = _optimize_section_host(sname, base[sname], srecs)
                    if opt is not None:
                        learned["sections"][sname] = opt
            LEARNED_PATH.write_text(json.dumps(learned, ensure_ascii=False, indent=2), encoding="utf-8")
            optimized = True

            # Compute preview score if chinese/multilingual
            sec_key = "english" if lang == "en" else ("chinese" if lang == "zh" and "chinese" in base else "multilingual")
            active_sec = learned["sections"].get(sec_key) or base.get(sec_key, {})
            if active_sec and engine_scores and sec_key == "chinese":
                eps = float(active_sec.get("logit_eps", 0.05))
                z = float(active_sec["intercept"]) + sum(
                    float(w) * _logit(float(engine_scores.get(k, 0.5)), eps)
                    for k, w in active_sec["weights"].items()
                )
                preview_score = round(100.0 / (1.0 + math.exp(-z)), 1)

    # Best-effort notify local container if running so it hot-reloads too
    if is_container_running():
        try:
            req = urllib.request.Request(
                f"http://{UPSTREAM_HOST}:{UPSTREAM_PORT}/api/feedback/optimize",
                data=b"{}",
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            urllib.request.urlopen(req, timeout=2.0).read()
        except Exception:
            pass

    return {
        "status": "saved",
        "report_id": report_id,
        "language": lang,
        "label": label,
        "optimized": optimized,
        "preview_score": preview_score,
        "feedback_count": len(records),
    }


# ---- Container Lifecycle ----


def is_container_running() -> bool:
    try:
        out = subprocess.check_output(
            ["docker", "inspect", "-f", "{{.State.Running}}", CONTAINER_NAME],
            stderr=subprocess.DEVNULL,
            timeout=5,
            text=True,
        ).strip()
        return out == "true"
    except Exception:
        return False


def check_remote_gpu(timeout: float = 1.0) -> tuple[str, int] | None:
    if not REMOTE_GPU_URL:
        return None
    try:
        parsed = urlsplit(REMOTE_GPU_URL)
        host = parsed.hostname
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        if not host:
            return None
        with urllib.request.urlopen(f"{REMOTE_GPU_URL}/health", timeout=timeout) as resp:
            if resp.status == 200:
                return host, port
    except Exception:
        return None
    return None


def fetch_upstream_health(timeout: float = 2.0) -> dict | None:
    try:
        with urllib.request.urlopen(
            f"http://{UPSTREAM_HOST}:{UPSTREAM_PORT}/health", timeout=timeout
        ) as resp:
            if resp.status == 200:
                return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None
    return None


def trigger_container_start() -> None:
    with STATE.lock:
        if STATE.starting:
            return
        STATE.starting = True
        STATE.start_requested_at = time.monotonic()
        STATE.last_error = None
        STATE.last_activity = time.monotonic()

    def _start() -> None:
        try:
            if not is_container_running():
                log.info("Waking container '%s'...", CONTAINER_NAME)
                subprocess.run(
                    ["docker", "start", CONTAINER_NAME],
                    check=True,
                    capture_output=True,
                    text=True,
                    timeout=30,
                )
                log.info("Container '%s' started.", CONTAINER_NAME)
        except Exception as e:
            log.error("Failed to start container '%s': %s", CONTAINER_NAME, e)
            with STATE.lock:
                STATE.last_error = str(e)
        finally:
            with STATE.lock:
                STATE.starting = False

    threading.Thread(target=_start, daemon=True).start()


def get_wake_status() -> dict:
    running = is_container_running()
    health = fetch_upstream_health(timeout=1.5) if running else None
    with STATE.lock:
        starting = STATE.starting
        started_at = STATE.start_requested_at
        err = STATE.last_error

    elapsed = round(time.monotonic() - started_at, 1) if started_at else 0.0

    if not running:
        return {
            "state": "starting" if starting else "stopped",
            "ready": False,
            "http_ready": False,
            "loaded": 0,
            "preload_target": PRELOAD_TARGET,
            "engines_total": 27,
            "percent": 8 if starting else 2,
            "elapsed": elapsed,
            "message": "Starting SlopTotal Docker container..." if starting else "Service is sleeping, waking up...",
            "error": err,
        }

    if health is None:
        return {
            "state": "booting",
            "ready": False,
            "http_ready": False,
            "loaded": 0,
            "preload_target": PRELOAD_TARGET,
            "engines_total": 27,
            "percent": 15,
            "elapsed": elapsed,
            "message": "Container started, initializing Python & web server...",
            "error": err,
        }

    eng = health.get("engines", {})
    loaded = int(eng.get("loaded", 0))
    total = int(eng.get("total", 27))
    failed = eng.get("failed", [])
    done_count = loaded + len(failed)
    ready = done_count >= PRELOAD_TARGET
    pct = 100 if ready else min(98, 18 + int(80 * min(done_count, PRELOAD_TARGET) / max(PRELOAD_TARGET, 1)))

    if ready:
        msg = f"All {total} detection engines ready. Redirecting..."
    else:
        msg = f"Loading core AI detection models ({min(done_count, PRELOAD_TARGET)}/{PRELOAD_TARGET} preloaded, {total} total)..."

    return {
        "state": "ready" if ready else "loading_models",
        "ready": ready,
        "http_ready": True,
        "loaded": loaded,
        "preload_target": PRELOAD_TARGET,
        "engines_total": total,
        "percent": pct,
        "elapsed": elapsed,
        "message": msg,
        "error": err,
    }


def wait_for_http_ready(timeout: float = WAKE_WAIT_TIMEOUT) -> bool:
    deadline = time.monotonic() + timeout
    trigger_container_start()
    while time.monotonic() < deadline:
        if fetch_upstream_health(timeout=1.5) is not None:
            return True
        time.sleep(0.5)
    return False


def idle_watchdog() -> None:
    log.info("Idle watchdog active (timeout=%ds)", IDLE_TIMEOUT)
    while True:
        time.sleep(30)
        try:
            with STATE.lock:
                idle_for = time.monotonic() - STATE.last_activity
                active = STATE.active_requests
                starting = STATE.starting

            if active > 0 or starting or idle_for < IDLE_TIMEOUT:
                continue

            if not is_container_running():
                continue

            health = fetch_upstream_health(timeout=2.0)
            if health is not None:
                q = health.get("queue", {})
                busy = sum(int(v.get("active", 0)) + int(v.get("queued", 0)) for v in q.values() if isinstance(v, dict))
                if busy > 0:
                    STATE.touch()
                    continue

            log.info(
                "Container '%s' idle for %ds (> %ds). Stopping to save resources...",
                CONTAINER_NAME,
                int(idle_for),
                IDLE_TIMEOUT,
            )
            subprocess.run(
                ["docker", "stop", CONTAINER_NAME],
                check=False,
                capture_output=True,
                timeout=60,
            )
            with STATE.lock:
                STATE.start_requested_at = None
            log.info("Container '%s' stopped (0%% CPU / 0 MB RAM).", CONTAINER_NAME)
        except Exception as e:
            log.warning("Idle watchdog error: %s", e)


LOADING_HTML = """<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Waking SlopTotal...</title>
<style>
  :root {
    --bg: #f6f5f0; --card: #ffffff; --text: #1c1b18; --muted: #6b685f;
    --border: #e5e2d8; --accent: #b5282e; --track: #eae7de;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #171613; --card: #211f1b; --text: #f2efe8; --muted: #a39e93;
      --border: #333029; --accent: #e04f55; --track: #2e2b25;
    }
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    min-height: 100dvh; display: grid; place-items: center; padding: 24px;
    background: var(--bg); color: var(--text);
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  }
  .card {
    width: 100%; max-width: 480px; background: var(--card);
    border: 1px solid var(--border); border-radius: 16px;
    padding: 32px 28px; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.06);
  }
  .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 18px; }
  .dot {
    width: 12px; height: 12px; border-radius: 50%; background: var(--accent);
    animation: pulse 1.4s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { transform: scale(1); opacity: 1; }
    50% { transform: scale(1.35); opacity: 0.45; }
  }
  h1 { font-size: 20px; font-weight: 650; letter-spacing: -0.01em; }
  .sub { color: var(--muted); font-size: 14px; line-height: 1.55; margin-bottom: 22px; }
  .bar-wrap {
    width: 100%; height: 10px; background: var(--track);
    border-radius: 999px; overflow: hidden; margin-bottom: 12px;
  }
  .bar {
    height: 100%; width: 6%; background: linear-gradient(90deg, var(--accent), #e37b40);
    border-radius: 999px; transition: width 0.45s cubic-bezier(0.22, 1, 0.36, 1);
  }
  .meta {
    display: flex; justify-content: space-between; align-items: center;
    font-size: 13px; color: var(--muted); margin-bottom: 18px;
  }
  .pct { font-variant-numeric: tabular-nums; font-weight: 600; color: var(--text); }
  .hint {
    font-size: 12px; color: var(--muted); padding-top: 14px;
    border-top: 1px solid var(--border); display: flex; flex-wrap: wrap;
    justify-content: space-between; align-items: center; gap: 8px;
  }
  .actions { display: flex; gap: 8px; align-items: center; }
  .btn {
    padding: 6px 12px; border-radius: 8px; border: 1px solid var(--border);
    background: transparent; color: var(--text); font-size: 12px; cursor: pointer;
    white-space: nowrap;
  }
  .btn:hover { border-color: var(--accent); color: var(--accent); }
  #skipBtn { display: none; }
  .err { color: var(--accent); font-size: 13px; margin-top: 10px; display: none; }
</style>
</head>
<body>
  <main class="card">
    <div class="brand">
      <span class="dot"></span>
      <h1>Waking SlopTotal</h1>
    </div>
    <p class="sub">The server container sleeps when idle. Loading 27 detection engines — or switch directly to your laptop's Local GPU without waiting.</p>
    <div class="bar-wrap"><div class="bar" id="bar"></div></div>
    <div class="meta">
      <span id="msg">Connecting to wake service...</span>
      <span class="pct" id="pct">5%</span>
    </div>
    <div class="err" id="err"></div>
    <div class="hint">
      <span id="elapsed">Usually takes 15–35s</span>
      <div class="actions">
        <button class="btn" id="localGpuBtn" type="button">Use Local GPU</button>
        <button class="btn" id="skipBtn" type="button">Enter now</button>
      </div>
    </div>
  </main>
<script>
  const bar = document.getElementById('bar');
  const msg = document.getElementById('msg');
  const pct = document.getElementById('pct');
  const errEl = document.getElementById('err');
  const elapsedEl = document.getElementById('elapsed');
  const skipBtn = document.getElementById('skipBtn');
  const localGpuBtn = document.getElementById('localGpuBtn');
  const startTs = Date.now();

  skipBtn.addEventListener('click', () => {
    document.cookie = 'st_bypass_wake=1; path=/; max-age=120';
    window.location.reload();
  });

  localGpuBtn.addEventListener('click', () => {
    try { localStorage.setItem('sloptotal:compute', 'local'); } catch (e) {}
    document.cookie = 'st_compute=local; path=/; max-age=31536000';
    window.location.reload();
  });

  async function poll() {
    try {
      const res = await fetch('/__wake_status', { cache: 'no-store' });
      const data = await res.json();
      const p = Math.max(5, Math.min(100, data.percent || 5));
      bar.style.width = p + '%';
      pct.textContent = p + '%';
      msg.textContent = data.message || 'Starting...';
      const sec = Math.floor((Date.now() - startTs) / 1000);
      elapsedEl.textContent = `Elapsed ${sec}s · auto-sleeps after 15m idle`;
      if (data.http_ready && !data.ready) {
        skipBtn.style.display = 'inline-block';
      }
      if (data.error) {
        errEl.style.display = 'block';
        errEl.textContent = 'Startup error: ' + data.error;
      }
      if (data.ready) {
        setTimeout(() => window.location.reload(), 350);
        return;
      }
    } catch (e) {
      msg.textContent = 'Waiting for wake service...';
    }
    setTimeout(poll, 800);
  }
  poll();
</script>
</body>
</html>
"""


class WakeProxyHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args) -> None:
        pass

    def _send_cors_headers(self) -> None:
        origin = self.headers.get("Origin", "*")
        self.send_header("Access-Control-Allow-Origin", origin)
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _send_json(
        self,
        code: int,
        payload: dict,
        cors: bool = False,
        extra_headers: list[tuple[str, str]] | None = None,
    ) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        if cors:
            self._send_cors_headers()
        if extra_headers:
            for hk, hv in extra_headers:
                self.send_header(hk, hv)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _get_session_token(self) -> str:
        raw = self.headers.get("Cookie", "")
        if not raw:
            return ""
        c = SimpleCookie()
        try:
            c.load(raw)
        except Exception:
            return ""
        m = c.get("st_session")
        return m.value if m else ""

    def _read_json_body(self, max_bytes: int = 32 * 1024 * 1024) -> dict:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length > max_bytes:
            raise ValueError(f"Request body too large ({length} > {max_bytes})")
        raw = self.rfile.read(length) if length > 0 else b"{}"
        return json.loads(raw.decode("utf-8")) if raw else {}

    def _send_bytes(self, code: int, content_type: str, body: bytes, cache: str = "no-cache") -> None:
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Cache-Control", cache)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _serve_static_file(self, rel_path: str) -> bool:
        safe = (STATIC_DIR / unquote(rel_path).lstrip("/")).resolve()
        if not str(safe).startswith(str(STATIC_DIR.resolve())) or not safe.is_file():
            return False
        ctype, _ = mimetypes.guess_type(str(safe))
        if safe.suffix == ".woff2":
            ctype = "font/woff2"
        elif safe.suffix == ".svg":
            ctype = "image/svg+xml"
        elif safe.suffix == ".js":
            ctype = "application/javascript; charset=utf-8"
        elif safe.suffix == ".css":
            ctype = "text/css; charset=utf-8"

        # Stream from disk (model archives are multi-GB; never read them into memory)
        # and honour a single Range header so downloads can resume.
        size = safe.stat().st_size
        start, end, status = 0, size - 1, 200
        range_header = self.headers.get("Range", "")
        if range_header.startswith("bytes="):
            try:
                spec = range_header[6:].split(",")[0].strip()
                first, _, last = spec.partition("-")
                if first:
                    start = int(first)
                    end = int(last) if last else size - 1
                elif last:
                    start = max(0, size - int(last))
                if start > end or start >= size:
                    raise ValueError
                status = 206
            except Exception:
                start, end, status = 0, size - 1, 200
        length = end - start + 1

        self.send_response(status)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Cache-Control", "no-cache")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if self.command != "HEAD":
            with safe.open("rb") as fh:
                fh.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = fh.read(min(1 << 20, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        return True

    def _is_local_compute_cookie(self) -> bool:
        cookie = self.headers.get("Cookie", "")
        return "st_compute=local" in cookie

    def _is_browser_html_request(self) -> bool:
        if self.command != "GET":
            return False
        path = urlsplit(self.path).path
        if path.startswith(("/api/", "/static/", "/__wake", "/health", "/openapi.json")):
            return False
        accept = self.headers.get("Accept", "")
        if "text/html" not in accept:
            return False
        cookie = self.headers.get("Cookie", "")
        if "st_bypass_wake=1" in cookie:
            return False
        qs = parse_qs(urlsplit(self.path).query)
        if qs.get("force") == ["1"]:
            return False
        return True

    def _handle_request(self) -> None:
        path = urlsplit(self.path).path

        if self.command == "OPTIONS" and path.startswith("/api/"):
            self.send_response(204)
            self._send_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()
            return

        # 1. Always serve /static/* directly from disk (zero container wake!)
        if self.command in ("GET", "HEAD") and path.startswith("/static/"):
            if self._serve_static_file(path[len("/static/"):]):
                return

        # 2. Always serve live calibration, sync bundle, agent-bridge & external feedback without waking Docker!
        if self.command == "GET" and path == "/api/calibration/live":
            self._send_json(200, get_live_calibration_payload(), cors=True)
            return

        if self.command == "GET" and path == "/api/sync/manifest":
            self._send_json(200, get_sync_manifest(), cors=True)
            return

        if self.command == "GET" and path == "/api/sync/bundle.tar.gz":
            data = build_sync_bundle_bytes()
            self.send_response(200)
            self.send_header("Content-Type", "application/gzip")
            self.send_header("Content-Disposition", 'attachment; filename="sloptotal-sync-bundle.tar.gz"')
            self.send_header("Cache-Control", "no-store")
            self._send_cors_headers()
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if self.command == "GET" and (path == "/api/agent-bridge" or path.startswith("/api/agent-bridge/")):
            AGENT_BRIDGE_DIR.mkdir(parents=True, exist_ok=True)
            sub = path[len("/api/agent-bridge"):].lstrip("/")
            if not sub:
                listing = sorted(p.name for p in AGENT_BRIDGE_DIR.iterdir() if p.is_file())
                self._send_json(200, {"files": listing, "base_url": "/api/agent-bridge/"}, cors=True)
                return
            target = (AGENT_BRIDGE_DIR / unquote(sub)).resolve()
            if not str(target).startswith(str(AGENT_BRIDGE_DIR.resolve())) or not target.is_file():
                self._send_json(404, {"error": "File not found"}, cors=True)
                return
            ctype = "application/json; charset=utf-8" if target.suffix == ".json" else "text/markdown; charset=utf-8"
            body = target.read_bytes()
            self.send_response(200)
            self.send_header("Content-Type", ctype)
            self.send_header("Cache-Control", "no-store")
            self._send_cors_headers()
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.command == "POST" and path == "/api/feedback/external":
            try:
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw = self.rfile.read(length) if length > 0 else b"{}"
                result = handle_external_feedback(json.loads(raw.decode("utf-8")))
                self._send_json(200, result, cors=True)
            except Exception as e:
                log.warning("External feedback error: %s", e)
                self._send_json(400, {"error": str(e)}, cors=True)
            return

        # 2.5 MySQL User Auth, Saved LLM APIs & Compute Prefs (always-on, zero Docker wake!)
        if path == "/api/auth/me" and self.command == "GET":
            try:
                user = user_store.get_user_by_session(self._get_session_token())
                if not user:
                    self._send_json(200, {"authenticated": False, "user": None, "apis": [], "prefs": None})
                    return
                bundle = user_store.get_user_bundle(user["id"])
                self._send_json(200, {"authenticated": True, "user": user, **bundle})
            except Exception as e:
                log.warning("auth/me error: %s", e)
                self._send_json(500, {"error": "Database error"})
            return

        if path == "/api/auth/register" and self.command == "POST":
            try:
                body = self._read_json_body()
                user, token = user_store.register_user(body.get("username", ""), body.get("password", ""))
                bundle = user_store.get_user_bundle(user["id"])
                cookie_hdr = f"st_session={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={30*86400}"
                self._send_json(
                    200,
                    {"authenticated": True, "user": user, **bundle},
                    extra_headers=[("Set-Cookie", cookie_hdr)],
                )
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
            except Exception as e:
                log.warning("register error: %s", e)
                self._send_json(500, {"error": "Registration failed"})
            return

        if path == "/api/auth/login" and self.command == "POST":
            try:
                body = self._read_json_body()
                user, token = user_store.login_user(body.get("username", ""), body.get("password", ""))
                bundle = user_store.get_user_bundle(user["id"])
                cookie_hdr = f"st_session={token}; Path=/; HttpOnly; SameSite=Lax; Max-Age={30*86400}"
                self._send_json(
                    200,
                    {"authenticated": True, "user": user, **bundle},
                    extra_headers=[("Set-Cookie", cookie_hdr)],
                )
            except ValueError as e:
                self._send_json(401, {"error": str(e)})
            except Exception as e:
                log.warning("login error: %s", e)
                self._send_json(500, {"error": "Login failed"})
            return

        if path == "/api/auth/logout" and self.command == "POST":
            try:
                user_store.logout_session(self._get_session_token())
            except Exception:
                pass
            self._send_json(
                200,
                {"authenticated": False},
                extra_headers=[("Set-Cookie", "st_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0")],
            )
            return

        if path == "/api/user/llm-apis" and self.command in ("GET", "POST"):
            user = user_store.get_user_by_session(self._get_session_token())
            if not user:
                self._send_json(401, {"error": "Please sign in first."})
                return
            try:
                if self.command == "GET":
                    self._send_json(200, user_store.get_user_bundle(user["id"]))
                else:
                    body = self._read_json_body()
                    item = user_store.add_llm_api(
                        user["id"],
                        body.get("name", ""),
                        body.get("base_url", ""),
                        body.get("api_key", ""),
                        body.get("model_name", ""),
                        bool(body.get("is_default", False)),
                    )
                    bundle = user_store.get_user_bundle(user["id"])
                    self._send_json(200, {"item": item, **bundle})
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
            except Exception as e:
                log.warning("llm-apis error: %s", e)
                self._send_json(500, {"error": "Failed to save API"})
            return

        if path.startswith("/api/user/llm-apis/") and self.command in ("PUT", "DELETE"):
            user = user_store.get_user_by_session(self._get_session_token())
            if not user:
                self._send_json(401, {"error": "Please sign in first."})
                return
            try:
                api_id = int(path.rsplit("/", 1)[1])
                if self.command == "DELETE":
                    user_store.delete_llm_api(user["id"], api_id)
                    bundle = user_store.get_user_bundle(user["id"])
                    self._send_json(200, {"deleted": api_id, **bundle})
                else:
                    body = self._read_json_body()
                    item = user_store.update_llm_api(
                        user["id"],
                        api_id,
                        body.get("name", ""),
                        body.get("base_url", ""),
                        body.get("api_key"),
                        body.get("model_name", ""),
                        bool(body.get("is_default", False)),
                    )
                    bundle = user_store.get_user_bundle(user["id"])
                    self._send_json(200, {"item": item, **bundle})
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
            except Exception as e:
                log.warning("llm-apis/{id} error: %s", e)
                self._send_json(500, {"error": "Operation failed"})
            return

        if path == "/api/user/compute-prefs" and self.command == "PUT":
            user = user_store.get_user_by_session(self._get_session_token())
            if not user:
                self._send_json(401, {"error": "Please sign in first."})
                return
            try:
                body = self._read_json_body()
                pid = body.get("polish_api_id")
                pid = int(pid) if pid not in (None, "", "null") else None
                prefs = user_store.save_compute_prefs(
                    user["id"],
                    str(body.get("detect_backend", "auto")),
                    str(body.get("polish_backend", "auto")),
                    pid,
                    str(body.get("local_gpu_url", "http://127.0.0.1:8090")),
                )
                self._send_json(200, {"prefs": prefs})
            except Exception as e:
                log.warning("compute-prefs error: %s", e)
                self._send_json(400, {"error": str(e)})
            return

        if path == "/api/user/history" and self.command == "GET":
            user = user_store.get_user_by_session(self._get_session_token())
            if not user:
                self._send_json(401, {"error": "Please sign in first."})
                return
            try:
                items = user_store.list_user_history(user["id"], limit=200)
                self._send_json(200, {"items": items})
            except Exception as e:
                log.warning("user/history GET error: %s", e)
                self._send_json(500, {"error": "Failed to load history"})
            return

        if path == "/api/user/history" and self.command == "POST":
            user = user_store.get_user_by_session(self._get_session_token())
            if not user:
                self._send_json(401, {"error": "Please sign in first."})
                return
            try:
                body = self._read_json_body()
                entry = body.get("entry") if isinstance(body, dict) and isinstance(body.get("entry"), dict) else body
                saved = user_store.upsert_user_history(user["id"], entry)
                self._send_json(200, {"item": saved})
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
            except Exception as e:
                log.warning("user/history POST error: %s", e)
                self._send_json(500, {"error": "Failed to save history"})
            return

        if path == "/api/user/history/sync" and self.command == "POST":
            user = user_store.get_user_by_session(self._get_session_token())
            if not user:
                self._send_json(401, {"error": "Please sign in first."})
                return
            try:
                body = self._read_json_body()
                entries = body.get("entries", []) if isinstance(body, dict) else []
                merged = user_store.sync_user_history(user["id"], entries, limit=200)
                self._send_json(200, {"items": merged})
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
            except Exception as e:
                log.warning("user/history/sync error: %s", e)
                self._send_json(500, {"error": "Failed to sync history"})
            return

        if path == "/api/user/history" and self.command == "DELETE":
            user = user_store.get_user_by_session(self._get_session_token())
            if not user:
                self._send_json(401, {"error": "Please sign in first."})
                return
            try:
                cleared = user_store.clear_user_history(user["id"])
                self._send_json(200, {"cleared": cleared})
            except Exception as e:
                log.warning("user/history DELETE all error: %s", e)
                self._send_json(500, {"error": "Failed to clear history"})
            return

        if path.startswith("/api/user/history/") and self.command == "DELETE":
            user = user_store.get_user_by_session(self._get_session_token())
            if not user:
                self._send_json(401, {"error": "Please sign in first."})
                return
            try:
                entry_id = unquote(path[len("/api/user/history/"):])
                deleted = user_store.delete_user_history(user["id"], entry_id)
                self._send_json(200, {"deleted": entry_id, "ok": deleted})
            except Exception as e:
                log.warning("user/history DELETE item error: %s", e)
                self._send_json(500, {"error": "Failed to delete history"})
            return

        # 3. Serve Local GPU, Polish & Guide HTML shells (zero Docker wake!)
        if self.command in ("GET", "HEAD") and path == "/guide":
            shell = SHELLS_DIR / "guide.html"
            if shell.is_file():
                self._send_bytes(200, "text/html; charset=utf-8", shell.read_bytes(), cache="no-store")
                return

        if self.command in ("GET", "HEAD") and path == "/polish":
            shell = SHELLS_DIR / "polish.html"
            if shell.is_file():
                self._send_bytes(200, "text/html; charset=utf-8", shell.read_bytes(), cache="no-store")
                return

        if self.command in ("GET", "HEAD") and path == "/history":
            shell = SHELLS_DIR / "history.html"
            if shell.is_file():
                self._send_bytes(200, "text/html; charset=utf-8", shell.read_bytes(), cache="no-store")
                return

        if self.command in ("GET", "HEAD") and path == "/download":
            shell = SHELLS_DIR / "download.html"
            if shell.is_file():
                self._send_bytes(200, "text/html; charset=utf-8", shell.read_bytes(), cache="no-store")
                return

        if self.command in ("GET", "HEAD") and path == "/plagiarism":
            shell = SHELLS_DIR / "plagiarism.html"
            if shell.is_file():
                self._send_bytes(200, "text/html; charset=utf-8", shell.read_bytes(), cache="no-store")
                return

        if self.command in ("GET", "HEAD") and path == "/plagiarism/report":
            shell = SHELLS_DIR / "plagiarism_report.html"
            if shell.is_file():
                self._send_bytes(200, "text/html; charset=utf-8", shell.read_bytes(), cache="no-store")
                return

        if path.startswith("/api/plagiarism/"):
            self._proxy_to_upstream("127.0.0.1", 8095)
            return

        if self.command in ("GET", "HEAD") and path == "/report/local":
            shell = SHELLS_DIR / "report_local.html"
            if shell.is_file():
                self._send_bytes(200, "text/html; charset=utf-8", shell.read_bytes(), cache="no-store")
                return

        if self.command in ("GET", "HEAD") and path == "/" and self._is_local_compute_cookie():
            shell = SHELLS_DIR / "index.html"
            if shell.is_file():
                self._send_bytes(200, "text/html; charset=utf-8", shell.read_bytes(), cache="no-store")
                return

        # 4. Wake status endpoint for Server (CPU) mode
        if path == "/__wake_status":
            STATE.touch()
            if check_remote_gpu() is not None:
                self._send_json(
                    200,
                    {
                        "state": "ready",
                        "ready": True,
                        "http_ready": True,
                        "loaded": PRELOAD_TARGET,
                        "preload_target": PRELOAD_TARGET,
                        "engines_total": 27,
                        "percent": 100,
                        "elapsed": 0.0,
                        "message": "Connected to remote GPU node. Redirecting...",
                        "error": None,
                    },
                )
                return
            status = get_wake_status()
            if status["state"] == "stopped":
                trigger_container_start()
                status = get_wake_status()
            self._send_json(200, status)
            return

        # 5. Server (CPU) / Remote GPU proxying
        STATE.enter_request()
        try:
            remote_target = check_remote_gpu()
            if remote_target is not None:
                self._proxy_to_upstream(remote_target[0], remote_target[1])
                return

            if self._is_browser_html_request():
                status = get_wake_status()
                if not status["ready"]:
                    if status["state"] == "stopped":
                        trigger_container_start()
                    self._send_bytes(200, "text/html; charset=utf-8", LOADING_HTML.encode("utf-8"), cache="no-store")
                    return
            else:
                if fetch_upstream_health(timeout=1.0) is None:
                    ok = wait_for_http_ready()
                    if not ok:
                        self._send_json(503, {"error": "SlopTotal failed to wake within timeout"})
                        return

            if self.command in ("GET", "HEAD") and path == "/":
                shell = SHELLS_DIR / "index.html"
                if shell.is_file():
                    self._send_bytes(200, "text/html; charset=utf-8", shell.read_bytes(), cache="no-store")
                    return

            self._proxy_to_upstream(UPSTREAM_HOST, UPSTREAM_PORT)
        finally:
            STATE.leave_request()

    def _proxy_to_upstream(self, target_host: str, target_port: int) -> None:
        length = int(self.headers.get("Content-Length", "0") or "0")
        body = self.rfile.read(length) if length > 0 else None

        fwd_headers = {}
        for k, v in self.headers.items():
            if k.lower() not in HOP_BY_HOP:
                fwd_headers[k] = v

        conn = None
        for attempt in range(2):
            conn = http.client.HTTPConnection(target_host, target_port, timeout=600)
            try:
                conn.request(self.command, self.path, body=body, headers=fwd_headers)
                resp = conn.getresponse()
                break
            except (http.client.RemoteDisconnected, ConnectionRefusedError, ConnectionResetError) as e:
                conn.close()
                conn = None
                if attempt == 0:
                    time.sleep(1.5)
                    continue
                log.warning("Upstream connect error for %s %s: %s", self.command, self.path, e)
                try:
                    self._send_json(502, {"error": f"Upstream error: {e}"})
                except Exception:
                    pass
                return
            except Exception as e:
                conn.close()
                conn = None
                log.warning("Upstream proxy error for %s %s: %s", self.command, self.path, e)
                try:
                    self._send_json(502, {"error": f"Upstream error: {e}"})
                except Exception:
                    pass
                return

        try:

            self.send_response(resp.status, resp.reason)
            is_sse = "text/event-stream" in (resp.getheader("Content-Type") or "").lower()
            has_content_length = resp.getheader("Content-Length") is not None

            for k, v in resp.getheaders():
                if k.lower() not in HOP_BY_HOP:
                    self.send_header(k, v)

            if not has_content_length:
                self.send_header("Connection", "close")
                self.close_connection = True

            self.end_headers()

            if self.command == "HEAD":
                return

            if is_sse:
                while True:
                    chunk = resp.read1(4096) if hasattr(resp, "read1") else resp.read(1024)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
                    STATE.touch()
            else:
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as e:
            log.warning("Upstream proxy error for %s %s: %s", self.command, self.path, e)
            try:
                self._send_json(502, {"error": f"Upstream error: {e}"})
            except Exception:
                pass
        finally:
            conn.close()

    def do_GET(self) -> None:
        self._handle_request()

    def do_POST(self) -> None:
        self._handle_request()

    def do_PUT(self) -> None:
        self._handle_request()

    def do_DELETE(self) -> None:
        self._handle_request()

    def do_PATCH(self) -> None:
        self._handle_request()

    def do_HEAD(self) -> None:
        self._handle_request()

    def do_OPTIONS(self) -> None:
        self._handle_request()


def main() -> None:
    threading.Thread(target=idle_watchdog, daemon=True).start()
    server = ThreadingHTTPServer((LISTEN_HOST, LISTEN_PORT), WakeProxyHandler)
    server.daemon_threads = True
    log.info(
        "Listening on http://%s:%d -> http://%s:%d (container=%s, idle=%ds)",
        LISTEN_HOST,
        LISTEN_PORT,
        UPSTREAM_HOST,
        UPSTREAM_PORT,
        CONTAINER_NAME,
        IDLE_TIMEOUT,
    )
    server.serve_forever()


if __name__ == "__main__":
    main()
