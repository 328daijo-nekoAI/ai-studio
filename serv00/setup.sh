#!/bin/sh
# Serv00 で AIスタジオを使えるようにする設定スクリプト（最初に1回だけ）
#   sh ~/ai-studio/serv00/setup.sh
#
# やること:
#   1. 自作アプリの実行を許可（devil binexec on）
#   2. ポートを2つ使う（本番用・アップデートの試し起動用）
#   3. パスワードやキーを data/config.env に保存（自分だけ読める）
#   4. https://ログイン名.serv00.net を AIスタジオにつなぐ（HTTPS も）
#   5. 自動で起動する設定（cron）
#   6. 起動して確かめる
#
# 途中で失敗しても、もう一度実行すればやり直せます。

DIR=$(cd "$(dirname "$0")/.." && pwd)
DATA="$DIR/data"
CONF="$DATA/config.env"
USER_NAME=$(whoami)
DOMAIN="$USER_NAME.serv00.net"
NODE=/usr/local/bin/node22
[ -x "$NODE" ] || NODE=$(command -v node)

say() { printf '\n== %s\n' "$1"; }
ask() { printf '%s' "$1"; read -r REPLY; }
ask_secret() {
  printf '%s' "$1"
  stty -echo 2>/dev/null
  read -r REPLY
  stty echo 2>/dev/null
  printf '\n'
}

say "AIスタジオの設定を始めます（場所: $DIR / アドレス: https://$DOMAIN）"
if [ -z "$NODE" ]; then
  echo "Node.js が見つかりません。中止します。"
  exit 1
fi
echo "Node.js: $NODE ($("$NODE" -v))"

say "1. 自作アプリの実行を許可します"
devil binexec on || echo "（すでにONか、うまくいきませんでした。続けます）"

say "2. ポート"
devil port list
echo
echo "ポートを2つ使います（本番用と、アップデートの試し起動用）。"
echo "上の一覧に tcp のポートが2つ無いときは、Enter だけ押すと新しく予約します。"
ask "本番用のポート番号: "
P1=$REPLY
if [ -z "$P1" ]; then
  devil port add tcp random
  devil port add tcp random
  devil port list
  ask "本番用のポート番号（上の一覧から）: "
  P1=$REPLY
fi
ask "試し起動用のポート番号（本番用とは別のもの）: "
P2=$REPLY
case "$P1$P2" in
  *[!0-9]* | "") echo "ポート番号は数字で入れてください。もう一度実行してください。"; exit 1 ;;
esac
if [ "$P1" = "$P2" ]; then
  echo "2つは別の番号にしてください。もう一度実行してください。"
  exit 1
fi

say "3. パスワードとキー（入力しても画面には出ません）"
KEEP=n
if [ -f "$CONF" ]; then
  ask "前に保存した設定があります。パスワードやキーはそのまま使いますか？ [y/n]: "
  KEEP=$REPLY
fi
if [ "$KEEP" != "y" ]; then
  while :; do
    ask_secret "AIスタジオのログインパスワード（8文字以上）: "
    PW=$REPLY
    ask_secret "もう一度: "
    if [ "$PW" != "$REPLY" ]; then echo "2回の入力が違います。"; continue; fi
    if [ ${#PW} -lt 8 ]; then echo "8文字以上にしてください。"; continue; fi
    break
  done
  ask_secret "Groq の APIキー（無ければ Enter）: "
  GROQ=$REPLY
  ask_secret "Gemini の APIキー（無ければ Enter）: "
  GEMINI=$REPLY
  ask "アップデートの取り先 [328daijo-nekoAI/ai-studio]: "
  REPO=${REPLY:-328daijo-nekoAI/ai-studio}
  ask_secret "GitHub の読み取り専用トークン（公開リポジトリなら Enter）: "
  TOKEN=$REPLY
  ENGINE=groq
  [ -z "$GROQ" ] && [ -n "$GEMINI" ] && ENGINE=gemini

  mkdir -p "$DATA"
  OLD_UMASK=$(umask)
  umask 077
  {
    echo "# AIスタジオの設定（setup.sh が作成。自分だけ読めるファイル。人に見せない）"
    echo "APP_PASSWORD=$PW"
    [ -n "$GROQ" ] && echo "GROQ_API_KEY=$GROQ"
    [ -n "$GEMINI" ] && echo "GEMINI_API_KEY=$GEMINI"
    echo "DEFAULT_ENGINE=$ENGINE"
    echo "UPDATE_REPO=$REPO"
    [ -n "$TOKEN" ] && echo "UPDATE_TOKEN=$TOKEN"
  } > "$CONF.new"
  umask "$OLD_UMASK"
  PW=""; GROQ=""; GEMINI=""; TOKEN=""
else
  # 前の設定から、ポートなど以外を引き継ぐ
  grep -v -E '^(PORT|HOST|SERVER_MODE|TRUST_PROXY|PUBLIC_URL|UPDATE_TEST_PORT)=' "$CONF" > "$CONF.new"
fi
{
  echo "PORT=$P1"
  echo "HOST=127.0.0.1"
  echo "SERVER_MODE=1"
  echo "TRUST_PROXY=1"
  echo "PUBLIC_URL=https://$DOMAIN"
  echo "UPDATE_TEST_PORT=$P2"
} >> "$CONF.new"
chmod 600 "$CONF.new"
mv -f "$CONF.new" "$CONF"
echo "保存しました: $CONF（自分だけ読めます）"

say "4. https://$DOMAIN を AIスタジオにつなぎます"
echo "いまのサイトの一覧:"
devil www list
ask "$DOMAIN をいったん消して、AIスタジオ用に作り直します。よいですか？（中のファイルが消えることがあります） [y/n]: "
if [ "$REPLY" = "y" ]; then
  devil www del "$DOMAIN"
  devil www add "$DOMAIN" proxy localhost "$P1"
else
  echo "サイトはそのままにします。あとでパネルの WWW で「proxy / localhost / $P1」にしてください。"
fi

echo
echo "HTTPS（Let's Encrypt）の設定。Web用のIPアドレス:"
devil vhost list public
ask "上の一覧のIPアドレス（$DOMAIN のもの）: "
IP=$REPLY
if [ -n "$IP" ]; then
  devil ssl www add "$IP" le le "$DOMAIN" || echo "（証明書の追加に失敗。すでにあるか、あとでパネルの SSL から追加してください）"
  devil www options "$DOMAIN" sslonly on || true
fi

say "5. 自動で起動する設定（cron）"
START="sh $DIR/serv00/start.sh"
( crontab -l 2>/dev/null | grep -v 'serv00/start.sh' ; echo "@reboot $START" ; echo "*/5 * * * * $START >/dev/null 2>&1" ) | crontab -
crontab -l | grep 'serv00/start.sh'

say "6. 起動します"
sh "$DIR/serv00/stop.sh" >/dev/null 2>&1
sh "$DIR/serv00/start.sh"
sleep 5
if "$NODE" -e "fetch('http://127.0.0.1:$P1/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"; then
  echo "動いています。"
  echo
  echo "スマホで https://$DOMAIN を開いてログインしてください。"
  echo "そのあと「セキュリティ」で二段階認証をONにしてください。"
else
  echo "まだ応答がありません。少し待ってから次で確かめてください:"
  echo "  tail -50 $DATA/app.log"
fi
echo
echo "メモ: 90日ログインしないとアカウントが消えるので、月1回は Serv00 のパネルにログインしてください。"
