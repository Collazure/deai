"""
MySQL-backed user authentication, saved LLM API configs, and per-task compute preferences.
Credentials are loaded from environment variables (/etc/sloptotal/mysql.env).
"""

from __future__ import annotations

import hashlib
import hmac
import os
import re
import secrets
from datetime import datetime, timedelta, timezone

import pymysql
from pymysql.cursors import DictCursor

MYSQL_HOST = os.getenv("SLOPTOTAL_MYSQL_HOST", "127.0.0.1")
MYSQL_PORT = int(os.getenv("SLOPTOTAL_MYSQL_PORT", "3306"))
MYSQL_DB = os.getenv("SLOPTOTAL_MYSQL_DB", "sloptotal")
MYSQL_USER = os.getenv("SLOPTOTAL_MYSQL_USER", "sloptotal_app")
MYSQL_PASSWORD = os.getenv("SLOPTOTAL_MYSQL_PASSWORD", "")

SESSION_TTL_DAYS = 30
_USERNAME_RE = re.compile(r"^[a-zA-Z0-9_.-]{3,32}$")


def _conn():
    return pymysql.connect(
        host=MYSQL_HOST,
        port=MYSQL_PORT,
        user=MYSQL_USER,
        password=MYSQL_PASSWORD,
        database=MYSQL_DB,
        charset="utf8mb4",
        cursorclass=DictCursor,
        autocommit=True,
        connect_timeout=5,
    )


def _hash_password(password: str, salt: str) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), salt.encode("utf-8"), 200_000
    ).hex()


def register_user(username: str, password: str) -> tuple[dict, str]:
    username = (username or "").strip()
    if not _USERNAME_RE.match(username):
        raise ValueError("Username must be 3-32 characters (letters, numbers, _, ., -).")
    if not password or len(password) < 6:
        raise ValueError("Password must be at least 6 characters.")

    salt = secrets.token_hex(16)
    pw_hash = _hash_password(password, salt)
    token = secrets.token_urlsafe(48)
    expires = datetime.now(timezone.utc) + timedelta(days=SESSION_TTL_DAYS)

    with _conn() as c, c.cursor() as cur:
        cur.execute("SELECT id FROM users WHERE username = %s", (username,))
        if cur.fetchone():
            raise ValueError("Username already exists.")
        cur.execute(
            "INSERT INTO users (username, password_hash, salt) VALUES (%s, %s, %s)",
            (username, pw_hash, salt),
        )
        uid = cur.lastrowid
        cur.execute(
            "INSERT INTO sessions (token, user_id, expires_at) VALUES (%s, %s, %s)",
            (token, uid, expires.strftime("%Y-%m-%d %H:%M:%S")),
        )
        cur.execute(
            "INSERT INTO user_compute_prefs (user_id) VALUES (%s)",
            (uid,),
        )
    return {"id": uid, "username": username}, token


def login_user(username: str, password: str) -> tuple[dict, str]:
    username = (username or "").strip()
    if not username or not password:
        raise ValueError("Username and password are required.")

    with _conn() as c, c.cursor() as cur:
        cur.execute(
            "SELECT id, username, password_hash, salt FROM users WHERE username = %s",
            (username,),
        )
        row = cur.fetchone()
        if not row:
            raise ValueError("Invalid username or password.")
        expected = _hash_password(password, row["salt"])
        if not hmac.compare_digest(expected, row["password_hash"]):
            raise ValueError("Invalid username or password.")

        token = secrets.token_urlsafe(48)
        expires = datetime.now(timezone.utc) + timedelta(days=SESSION_TTL_DAYS)
        cur.execute(
            "INSERT INTO sessions (token, user_id, expires_at) VALUES (%s, %s, %s)",
            (token, row["id"], expires.strftime("%Y-%m-%d %H:%M:%S")),
        )
    return {"id": row["id"], "username": row["username"]}, token


def logout_session(token: str) -> None:
    if not token:
        return
    with _conn() as c, c.cursor() as cur:
        cur.execute("DELETE FROM sessions WHERE token = %s", (token,))


def get_user_by_session(token: str) -> dict | None:
    if not token:
        return None
    now_str = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S")
    with _conn() as c, c.cursor() as cur:
        cur.execute(
            """
            SELECT u.id, u.username
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.token = %s AND s.expires_at > %s
            """,
            (token, now_str),
        )
        return cur.fetchone()


def get_user_bundle(user_id: int) -> dict:
    with _conn() as c, c.cursor() as cur:
        cur.execute(
            """
            SELECT id, name, base_url, api_key, model_name, is_default
            FROM user_llm_apis
            WHERE user_id = %s
            ORDER BY is_default DESC, id ASC
            """,
            (user_id,),
        )
        apis = cur.fetchall()
        for a in apis:
            a["is_default"] = bool(a["is_default"])

        cur.execute(
            """
            SELECT detect_backend, polish_backend, polish_api_id, local_gpu_url
            FROM user_compute_prefs
            WHERE user_id = %s
            """,
            (user_id,),
        )
        prefs = cur.fetchone() or {
            "detect_backend": "auto",
            "polish_backend": "auto",
            "polish_api_id": None,
            "local_gpu_url": "http://127.0.0.1:8090",
        }
    return {"apis": apis, "prefs": prefs}


def add_llm_api(
    user_id: int,
    name: str,
    base_url: str,
    api_key: str,
    model_name: str,
    is_default: bool = False,
) -> dict:
    name = (name or "").strip()[:80]
    base_url = (base_url or "").strip().rstrip("/")[:512]
    api_key = (api_key or "").strip()[:512]
    model_name = (model_name or "").strip()[:128]
    if not name or not base_url or not model_name:
        raise ValueError("Name, Base URL, and Model Name are required.")
    if not re.match(r"^https?://", base_url, re.I):
        raise ValueError("Base URL must start with http:// or https://")

    with _conn() as c, c.cursor() as cur:
        cur.execute("SELECT COUNT(*) AS cnt FROM user_llm_apis WHERE user_id = %s", (user_id,))
        cnt = cur.fetchone()["cnt"]
        if cnt == 0:
            is_default = True
        if is_default:
            cur.execute("UPDATE user_llm_apis SET is_default = 0 WHERE user_id = %s", (user_id,))
        cur.execute(
            """
            INSERT INTO user_llm_apis (user_id, name, base_url, api_key, model_name, is_default)
            VALUES (%s, %s, %s, %s, %s, %s)
            """,
            (user_id, name, base_url, api_key, model_name, 1 if is_default else 0),
        )
        aid = cur.lastrowid
    return {
        "id": aid,
        "name": name,
        "base_url": base_url,
        "api_key": api_key,
        "model_name": model_name,
        "is_default": is_default,
    }


def update_llm_api(
    user_id: int,
    api_id: int,
    name: str,
    base_url: str,
    api_key: str | None,
    model_name: str,
    is_default: bool = False,
) -> dict:
    name = (name or "").strip()[:80]
    base_url = (base_url or "").strip().rstrip("/")[:512]
    model_name = (model_name or "").strip()[:128]
    if not name or not base_url or not model_name:
        raise ValueError("Name, Base URL, and Model Name are required.")
    if not re.match(r"^https?://", base_url, re.I):
        raise ValueError("Base URL must start with http:// or https://")

    with _conn() as c, c.cursor() as cur:
        cur.execute(
            "SELECT id, api_key FROM user_llm_apis WHERE id = %s AND user_id = %s",
            (api_id, user_id),
        )
        existing = cur.fetchone()
        if not existing:
            raise ValueError("API entry not found.")
        final_key = (api_key if api_key is not None and api_key.strip() != "" else existing["api_key"])[:512]
        if is_default:
            cur.execute("UPDATE user_llm_apis SET is_default = 0 WHERE user_id = %s", (user_id,))
        cur.execute(
            """
            UPDATE user_llm_apis
            SET name = %s, base_url = %s, api_key = %s, model_name = %s, is_default = %s
            WHERE id = %s AND user_id = %s
            """,
            (name, base_url, final_key, model_name, 1 if is_default else 0, api_id, user_id),
        )
    return {
        "id": api_id,
        "name": name,
        "base_url": base_url,
        "api_key": final_key,
        "model_name": model_name,
        "is_default": is_default,
    }


def delete_llm_api(user_id: int, api_id: int) -> None:
    with _conn() as c, c.cursor() as cur:
        cur.execute("DELETE FROM user_llm_apis WHERE id = %s AND user_id = %s", (api_id, user_id))
        cur.execute(
            "UPDATE user_compute_prefs SET polish_api_id = NULL WHERE user_id = %s AND polish_api_id = %s",
            (user_id, api_id),
        )


def save_compute_prefs(
    user_id: int,
    detect_backend: str,
    polish_backend: str,
    polish_api_id: int | None,
    local_gpu_url: str,
) -> dict:
    if detect_backend not in ("auto", "server", "local"):
        detect_backend = "auto"
    if polish_backend not in ("auto", "local", "llm_api"):
        polish_backend = "auto"
    local_gpu_url = (local_gpu_url or "http://127.0.0.1:8090").strip().rstrip("/")[:256]

    with _conn() as c, c.cursor() as cur:
        cur.execute(
            """
            INSERT INTO user_compute_prefs (user_id, detect_backend, polish_backend, polish_api_id, local_gpu_url)
            VALUES (%s, %s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE
              detect_backend = VALUES(detect_backend),
              polish_backend = VALUES(polish_backend),
              polish_api_id = VALUES(polish_api_id),
              local_gpu_url = VALUES(local_gpu_url)
            """,
            (user_id, detect_backend, polish_backend, polish_api_id, local_gpu_url),
        )
    return {
        "detect_backend": detect_backend,
        "polish_backend": polish_backend,
        "polish_api_id": polish_api_id,
        "local_gpu_url": local_gpu_url,
    }

_HISTORY_TABLE_READY = False


def _ensure_history_table(cur) -> None:
    global _HISTORY_TABLE_READY
    if _HISTORY_TABLE_READY:
        return
    cur.execute(
        """
        CREATE TABLE IF NOT EXISTS user_history (
          user_id INT NOT NULL,
          entry_id VARCHAR(128) NOT NULL,
          entry_type VARCHAR(32) NOT NULL,
          status VARCHAR(32) NOT NULL DEFAULT 'completed',
          created_at BIGINT NOT NULL,
          updated_at BIGINT NOT NULL,
          payload_json LONGTEXT NOT NULL,
          PRIMARY KEY (user_id, entry_id),
          INDEX idx_user_history_updated (user_id, updated_at DESC)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        """
    )
    _HISTORY_TABLE_READY = True


def _normalize_history_entry(entry: dict) -> dict | None:
    if not isinstance(entry, dict):
        return None
    entry_id = str(entry.get("id") or "").strip()[:128]
    entry_type = str(entry.get("type") or "").strip()[:32]
    if not entry_id or not entry_type:
        return None
    status = str(entry.get("status") or "completed").strip()[:32]
    now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    try:
        created_at = int(entry.get("createdAt") or now_ms)
    except (TypeError, ValueError):
        created_at = now_ms
    try:
        updated_at = int(entry.get("updatedAt") or created_at or now_ms)
    except (TypeError, ValueError):
        updated_at = now_ms
    normalized = dict(entry)
    normalized["id"] = entry_id
    normalized["type"] = entry_type
    normalized["status"] = status
    normalized["createdAt"] = created_at
    normalized["updatedAt"] = updated_at
    return normalized


def list_user_history(user_id: int, limit: int = 200) -> list[dict]:
    import json as _json
    lim = max(1, min(int(limit or 200), 500))
    with _conn() as c, c.cursor() as cur:
        _ensure_history_table(cur)
        cur.execute(
            """
            SELECT payload_json
            FROM user_history
            WHERE user_id = %s
            ORDER BY updated_at DESC
            LIMIT %s
            """,
            (user_id, lim),
        )
        rows = cur.fetchall()
    items: list[dict] = []
    for row in rows:
        try:
            obj = _json.loads(row["payload_json"])
            if isinstance(obj, dict):
                items.append(obj)
        except Exception:
            continue
    return items


def upsert_user_history(user_id: int, entry: dict) -> dict:
    import json as _json
    norm = _normalize_history_entry(entry)
    if not norm:
        raise ValueError("Invalid history entry: id and type are required.")
    payload = _json.dumps(norm, ensure_ascii=False)
    with _conn() as c, c.cursor() as cur:
        _ensure_history_table(cur)
        cur.execute(
            """
            INSERT INTO user_history (user_id, entry_id, entry_type, status, created_at, updated_at, payload_json)
            VALUES (%s, %s, %s, %s, %s, %s, %s)
            ON DUPLICATE KEY UPDATE
              entry_type = IF(VALUES(updated_at) >= updated_at, VALUES(entry_type), entry_type),
              status = IF(VALUES(updated_at) >= updated_at, VALUES(status), status),
              created_at = LEAST(created_at, VALUES(created_at)),
              updated_at = GREATEST(updated_at, VALUES(updated_at)),
              payload_json = IF(VALUES(updated_at) >= updated_at, VALUES(payload_json), payload_json)
            """,
            (
                user_id,
                norm["id"],
                norm["type"],
                norm["status"],
                norm["createdAt"],
                norm["updatedAt"],
                payload,
            ),
        )
    return norm


def sync_user_history(user_id: int, entries: list[dict], limit: int = 200) -> list[dict]:
    import json as _json
    lim = max(1, min(int(limit or 200), 500))
    with _conn() as c, c.cursor() as cur:
        _ensure_history_table(cur)
        if isinstance(entries, list):
            for raw in entries[:lim]:
                norm = _normalize_history_entry(raw)
                if not norm:
                    continue
                payload = _json.dumps(norm, ensure_ascii=False)
                cur.execute(
                    """
                    INSERT INTO user_history (user_id, entry_id, entry_type, status, created_at, updated_at, payload_json)
                    VALUES (%s, %s, %s, %s, %s, %s, %s)
                    ON DUPLICATE KEY UPDATE
                      entry_type = IF(VALUES(updated_at) >= updated_at, VALUES(entry_type), entry_type),
                      status = IF(VALUES(updated_at) >= updated_at, VALUES(status), status),
                      created_at = LEAST(created_at, VALUES(created_at)),
                      updated_at = GREATEST(updated_at, VALUES(updated_at)),
                      payload_json = IF(VALUES(updated_at) >= updated_at, VALUES(payload_json), payload_json)
                    """,
                    (
                        user_id,
                        norm["id"],
                        norm["type"],
                        norm["status"],
                        norm["createdAt"],
                        norm["updatedAt"],
                        payload,
                    ),
                )
        cur.execute(
            """
            SELECT payload_json
            FROM user_history
            WHERE user_id = %s
            ORDER BY updated_at DESC
            LIMIT %s
            """,
            (user_id, lim),
        )
        rows = cur.fetchall()
    items: list[dict] = []
    for row in rows:
        try:
            obj = _json.loads(row["payload_json"])
            if isinstance(obj, dict):
                items.append(obj)
        except Exception:
            continue
    return items


def delete_user_history(user_id: int, entry_id: str) -> bool:
    eid = str(entry_id or "").strip()[:128]
    if not eid:
        return False
    with _conn() as c, c.cursor() as cur:
        _ensure_history_table(cur)
        cur.execute(
            "DELETE FROM user_history WHERE user_id = %s AND entry_id = %s",
            (user_id, eid),
        )
        return cur.rowcount > 0


def clear_user_history(user_id: int) -> int:
    with _conn() as c, c.cursor() as cur:
        _ensure_history_table(cur)
        cur.execute("DELETE FROM user_history WHERE user_id = %s", (user_id,))
        return int(cur.rowcount or 0)
