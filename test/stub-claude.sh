#!/bin/sh
# テスト用の偽 claude。STUB_SLEEP 秒待ってから、標準入力の内容を含む返答を返す。
[ -n "$STUB_SLEEP" ] && sleep "$STUB_SLEEP"
INPUT=$(cat 2>/dev/null)
if [ "$STUB_JSON" = "1" ]; then
  printf '{"type":"result","result":"JSONモードの返答です。"}\n'
elif [ -n "$STUB_REPLY" ]; then
  printf '%s\n' "$STUB_REPLY"
else
  printf 'スタブの返答です: %s\n' "$INPUT"
fi
