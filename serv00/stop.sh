#!/bin/sh
# Serv00 用: AIスタジオを止める（cron が5分以内にまた起動するので、ずっと止めたいときは crontab からも消す）
DIR=$(cd "$(dirname "$0")/.." && pwd)
PIDFILE="$DIR/data/app.pid"
if [ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null; then
  kill "$(cat "$PIDFILE")" && echo "止めました"
else
  echo "動いていません"
fi
rm -f "$PIDFILE"
