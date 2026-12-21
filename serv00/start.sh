#!/bin/sh
# Serv00 用: AIスタジオが動いていなければ起動する。
# cron から何度呼んでも大丈夫（動いていれば何もしない）。
#   sh ~/ai-studio/serv00/start.sh
DIR=$(cd "$(dirname "$0")/.." && pwd)
DATA="$DIR/data"
PIDFILE="$DATA/app.pid"
LOG="$DATA/app.log"
mkdir -p "$DATA"

if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  exit 0
fi

# ログが 5MB を超えたら1つ前に回す
if [ -f "$LOG" ] && [ "$(wc -c < "$LOG")" -gt 5000000 ]; then
  mv -f "$LOG" "$LOG.old"
fi

NODE=/usr/local/bin/node22
[ -x "$NODE" ] || NODE=$(command -v node)

cd "$DIR" || exit 1
nohup "$NODE" start.mjs >> "$LOG" 2>&1 &
echo $! > "$PIDFILE"
echo "AIスタジオを起動しました（PID $(cat "$PIDFILE")）。ログ: $LOG"
