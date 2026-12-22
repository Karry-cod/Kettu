#!/usr/bin/env python3
"""Naiwa dashboard relay v2 (single file, stdlib only).

Two directions over one HTTPS endpoint:
  Kettu plugin (Xiaoxu's PC) -> POST /events          lifecycle summaries
  Karry                      -> POST /commands        dispatch a coding task
  Kettu plugin               -> GET  /commands/pending  pull dispatches
  Kettu plugin               -> POST /commands/<id>/ack    started/failed
  Kettu plugin               -> POST /commands/<id>/result turn outcome
  Karry                      -> GET  /commands        list + states
  Karry                      -> GET  /events?since=N  increments for dashboard

Auth: one shared Bearer token (NAIWA_RELAY_TOKEN). The token lives in the
plugin's secret setting, in Karry's Secure Vault, and in this process env.
Commands carry an expiry (default 30 min) and are single-delivery: once
acked they never reappear in /pending. Prompt text is stored only in
commands.json on this machine so the plugin can fetch it; it is never
echoed into events or the dashboard.

Env:
  NAIWA_RELAY_TOKEN     required shared secret
  NAIWA_RELAY_PORT      default 8787
  NAIWA_RELAY_LOG       default ./events.jsonl
  NAIWA_RELAY_COMMANDS  default ./commands.json
"""
import hmac
import json
import os
import re
import threading
import time
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

TOKEN = os.environ.get("NAIWA_RELAY_TOKEN", "")
PORT = int(os.environ.get("NAIWA_RELAY_PORT", "8787"))
LOG = Path(os.environ.get("NAIWA_RELAY_LOG", "events.jsonl"))
CMDS = Path(os.environ.get("NAIWA_RELAY_COMMANDS", "commands.json"))
VALID_STAGES = {"received", "dispatched", "working", "handoff", "qc",
                "rework", "waiting_user", "delivered", "failed", "heartbeat"}
LOCK = threading.Lock()
SAFE = re.compile(r"[^\w.\- ]+", re.UNICODE)


def clean(value, limit):
    return SAFE.sub("", str(value or "")).strip()[:limit]


def sanitize(raw: dict) -> dict:
    stage = str(raw.get("stage", "working"))
    if stage not in VALID_STAGES:
        stage = "working"
    session_hash = clean(raw.get("session_hash", "no-session"), 32) or "no-session"
    return {
        "event_id": clean(raw.get("event_id"), 80) or f"kettu-{uuid.uuid4().hex}",
        "source": clean(raw.get("source", "kettu"), 30) or "kettu",
        "task_id": clean(raw.get("task_id"), 80) or f"kettu-{session_hash}",
        "stage": stage,
        "title": clean(raw.get("title", "Kettu 任务"), 80) or "Kettu 任务",
        "detail": clean(raw.get("detail", ""), 160),
        "project": clean(raw.get("project", "unknown-project"), 60) or "unknown-project",
        "agent": clean(raw.get("agent", ""), 40),
        "command_id": clean(raw.get("command_id", ""), 64),
        "occurred_at": clean(raw.get("occurred_at"), 40)
                       or datetime.now(timezone.utc).isoformat(),
    }


def read_events():
    if not LOG.exists():
        return []
    events = []
    for line in LOG.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line:
            try:
                events.append(json.loads(line))
            except json.JSONDecodeError:
                continue
    return events


def read_commands():
    if not CMDS.exists():
        return []
    try:
        data = json.loads(CMDS.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (json.JSONDecodeError, OSError):
        return []


def write_commands(commands):
    CMDS.parent.mkdir(parents=True, exist_ok=True)
    tmp = CMDS.with_suffix(".tmp")
    tmp.write_text(json.dumps(commands, ensure_ascii=False), encoding="utf-8")
    tmp.replace(CMDS)


def public_command(cmd, with_prompt=False):
    out = {k: cmd.get(k) for k in
           ("id", "title", "project", "agent", "mode", "state",
            "created_at", "expires_at", "acked_at", "finished_at",
            "session_hash", "detail", "report")}
    if with_prompt:
        out["prompt"] = cmd.get("prompt", "")
    return out


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _authorized(self):
        header = self.headers.get("Authorization", "")
        return bool(TOKEN) and hmac.compare_digest(header, f"Bearer {TOKEN}")

    def _body(self, limit=262144):
        length = min(int(self.headers.get("Content-Length", "0")), limit)
        raw = json.loads(self.rfile.read(length) or b"{}")
        if not isinstance(raw, dict):
            raise ValueError
        return raw

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            with LOCK:
                count = len(read_events())
                pending = sum(1 for c in read_commands() if c["state"] == "pending")
            return self._send(200, {"ok": True, "count": count, "pending": pending, "v": 2})
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        if parsed.path == "/events":
            try:
                since = int(parse_qs(parsed.query).get("since", ["0"])[0])
            except ValueError:
                since = 0
            with LOCK:
                events = read_events()
            fresh = [e for e in events if e.get("seq", 0) > since]
            nxt = fresh[-1]["seq"] if fresh else since
            return self._send(200, {"events": fresh, "next": nxt})
        if parsed.path == "/commands/pending":
            now = time.time()
            with LOCK:
                commands = read_commands()
                changed = False
                for c in commands:
                    if c["state"] == "pending" and c["expires_at"] < now:
                        c["state"] = "expired"
                        changed = True
                if changed:
                    write_commands(commands)
                pending = [public_command(c, with_prompt=True)
                           for c in commands if c["state"] == "pending"]
            return self._send(200, {"commands": pending})
        if parsed.path == "/commands":
            with LOCK:
                commands = read_commands()
            return self._send(200, {"commands": [public_command(c) for c in commands[-50:]]})
        return self._send(404, {"error": "not found"})

    def do_POST(self):
        path = urlparse(self.path).path
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        try:
            raw = self._body()
        except Exception:
            return self._send(400, {"error": "bad json"})

        if path == "/events":
            event = sanitize(raw)
            with LOCK:
                events = read_events()
                if any(e.get("event_id") == event["event_id"] for e in events):
                    return self._send(200, {"ok": True, "duplicate": True})
                event["seq"] = (events[-1]["seq"] + 1) if events else 1
                LOG.parent.mkdir(parents=True, exist_ok=True)
                with LOG.open("a", encoding="utf-8") as fh:
                    fh.write(json.dumps(event, ensure_ascii=False) + "\n")
            return self._send(201, {"ok": True, "seq": event["seq"]})

        if path == "/commands":
            prompt = str(raw.get("prompt", "")).strip()
            if not prompt or len(prompt) > 60000:
                return self._send(400, {"error": "prompt required (<=60000 chars)"})
            ttl = raw.get("ttl_minutes", 30)
            ttl = ttl if isinstance(ttl, (int, float)) and 1 <= ttl <= 1440 else 30
            now = time.time()
            cmd = {
                "id": clean(raw.get("id"), 64) or f"cmd-{uuid.uuid4().hex[:16]}",
                "title": clean(raw.get("title", "Karry 派单"), 80) or "Karry 派单",
                "prompt": prompt,
                "project": re.sub(r"[\x00-\x1f\x7f]", "", str(raw.get("project", ""))).strip()[:200],
                "agent": clean(raw.get("agent", ""), 40),
                "mode": clean(raw.get("mode", "auto"), 20) or "auto",
                "state": "pending",
                "created_at": now,
                "expires_at": now + ttl * 60,
                "acked_at": None,
                "finished_at": None,
                "session_hash": "",
                "detail": "",
            }
            with LOCK:
                commands = read_commands()
                if any(c["id"] == cmd["id"] for c in commands):
                    return self._send(200, {"ok": True, "duplicate": True, "id": cmd["id"]})
                commands.append(cmd)
                write_commands(commands[-200:])
            return self._send(201, {"ok": True, "id": cmd["id"]})

        m = re.fullmatch(r"/commands/([\w.\-]+)/(ack|result)", path)
        if m:
            cmd_id, kind = m.group(1), m.group(2)
            with LOCK:
                commands = read_commands()
                cmd = next((c for c in commands if c["id"] == cmd_id), None)
                if cmd is None:
                    return self._send(404, {"error": "no such command"})
                if kind == "ack":
                    if cmd["state"] != "pending":
                        return self._send(200, {"ok": True, "state": cmd["state"], "duplicate": True})
                    state = str(raw.get("state", "started"))
                    cmd["state"] = "running" if state == "started" else "failed"
                    cmd["acked_at"] = time.time()
                    cmd["session_hash"] = clean(raw.get("session_hash", ""), 32)
                    cmd["detail"] = clean(raw.get("detail", ""), 200)
                    if cmd["state"] == "failed":
                        cmd["finished_at"] = time.time()
                else:
                    state = str(raw.get("state", "delivered"))
                    cmd["state"] = "delivered" if state == "delivered" else "failed"
                    cmd["finished_at"] = time.time()
                    cmd["detail"] = clean(raw.get("detail", ""), 200)
                    # v2.2: dispatched session's final report (plugin-truncated)
                    cmd["report"] = str(raw.get("report", ""))[:12000]
                write_commands(commands)
            return self._send(200, {"ok": True, "id": cmd_id, "state": cmd["state"]})

        return self._send(404, {"error": "not found"})

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    if not TOKEN:
        raise SystemExit("NAIWA_RELAY_TOKEN is required")
    print(f"naiwa relay v2 on :{PORT}, log={LOG}, commands={CMDS}")
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
