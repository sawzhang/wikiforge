#!/usr/bin/env bash
# Control script for the self-managing knowledge-base daemon.
# The daemon detaches and supervises itself in code (crash auto-restart) — no
# launchd/nohup involved. This script is a thin convenience wrapper.
# Usage: bash scripts/daemonctl.sh {start|stop|restart|status|logs|foreground}

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PID_FILE="$ROOT/daemon.pid"
LOG_DIR="$ROOT/logs"
NODE_BIN="$(command -v node)"
PORT="$(node -e "console.log((require('$ROOT/config/daemon.json').health||{}).port||'')" 2>/dev/null || true)"

mkdir -p "$LOG_DIR"

is_running() {
  [ -f "$PID_FILE" ] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null
}

XHS_DIR="~/xiaohongshu-mcp"
XHS_HEALTH="http://localhost:18060/health"

# Ensure xiaohongshu-mcp is up before the daemon runs (cycle.js gates on its health).
# Starts it headless if down; a non-empty /health body means healthy. Note: it must
# be logged in (scan QR once via `go run . -headless false`) for searches to return data.
ensure_xhs_mcp() {
  local body
  body="$(curl -s --max-time 4 "$XHS_HEALTH" 2>/dev/null || true)"
  if [ -n "$body" ]; then echo "xiaohongshu-mcp: healthy"; return 0; fi
  if [ ! -d "$XHS_DIR" ]; then echo "xiaohongshu-mcp: dir not found ($XHS_DIR), skipping"; return 0; fi
  echo "xiaohongshu-mcp: down → starting (go run . -port :18060 -headless true)"
  ( cd "$XHS_DIR" && nohup go run . -port :18060 -headless true >> "$LOG_DIR/xhs-mcp.log" 2>&1 & )
  for _ in $(seq 1 18); do
    sleep 5
    body="$(curl -s --max-time 4 "$XHS_HEALTH" 2>/dev/null || true)"
    [ -n "$body" ] && { echo "xiaohongshu-mcp: up"; return 0; }
  done
  echo "xiaohongshu-mcp: WARN still not healthy after 90s (see $LOG_DIR/xhs-mcp.log) — cycle will skip XHS"
}

case "${1:-}" in
  start)
    # bring up xiaohongshu-mcp first so the XHS extra has a healthy backend.
    ensure_xhs_mcp
    # daemon.js self-detaches a supervisor and writes its own pid file.
    cd "$ROOT"
    "$NODE_BIN" scripts/daemon.js
    ;;
  stop)
    if is_running; then
      PID="$(cat "$PID_FILE")"
      kill -TERM "$PID" 2>/dev/null || true   # supervisor forwards to worker, drains, exits
      for _ in $(seq 1 80); do kill -0 "$PID" 2>/dev/null || break; sleep 0.5; done
      echo "stopped"
    else echo "not running"; fi
    rm -f "$PID_FILE"
    ;;
  restart)
    bash "$0" stop || true
    sleep 1
    bash "$0" start
    ;;
  status)
    if is_running; then
      echo "running (supervisor pid $(cat "$PID_FILE"))"
      [ -n "$PORT" ] && curl -s "http://127.0.0.1:$PORT/health" 2>/dev/null || true
    else echo "not running"; fi
    ;;
  logs)
    tail -n 60 -f "$LOG_DIR/daemon-$(date +%F).log" 2>/dev/null || tail -n 60 -f "$LOG_DIR/daemon-stdout.log"
    ;;
  foreground)
    cd "$ROOT"
    exec "$NODE_BIN" scripts/daemon.js --foreground
    ;;
  *)
    echo "Usage: bash scripts/daemonctl.sh {start|stop|restart|status|logs|foreground}"
    exit 1
    ;;
esac
