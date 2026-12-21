# AIスタジオを「いつでも使える場所」で動かす（無料でやる方法）

結論（2026年12月に調べた内容。サービス側の条件は変わるので、始める前に公式ページで確認してください）:

| 方法 | 料金 | 24時間動く | データが残る | おすすめ度 |
|---|---|---|---|---|
| **A. 自分のPC + Tailscale** | 無料 | PCをつけている間 | ○ | ★★★ まずこれ |
| **B. Oracle Cloud Always Free（A1）** | 無料（登録にカード必要） | ○ | ○ | ★★ PCをつけたくない人向け |
| **C. alwaysdata 無料プラン** | 無料（カード確認あり） | ほぼ○（止まっても次のアクセスで起動） | ○ | ★★ 手軽。PC不要 |
| Render / Koyeb 等の無料枠 | 無料 | ✕ 眠る | ✕ ディスクなしが多い | ✕ 向かない |
| Fly.io / Railway | 従量課金になりうる | ○ | ○ | ✕ 完全無料ではない |

頭脳（AI）の費用は別です:
- **完全無料**: Groq / Gemini / OpenRouter の無料枠、または自分のPCの Ollama
- **Claude Code**: Pro 以上の契約が必要（無料プランなし）。**自分専用**にすること（他人に使わせるのは規約違反）
- 無料枠に送った内容は学習に使われることがあります。**仕事の個人情報・利用者情報は送らない**でください

## A. 自分のPC + Tailscale（いちばん簡単）

1. PCに Node.js 22 を入れる → この一式を展開 → `node server.mjs`
2. `http://localhost:8787` を開く → 左の「セキュリティ」でパスワードと二段階認証を設定
3. 外出先のスマホから使うなら Tailscale（無料）をPCとスマホに入れる。PCの Tailscale アドレスで開ける
   - 外には公開されません（Tailscale に入れた自分の端末だけ）。HTTPS 化は `tailscale serve` が使えます
4. **LINE連携だけ**は、LINE側から届く必要があるので `tailscale funnel` で webhook だけ公開します（下の「LINE」）

PCの電源が入っている間だけ動きます。

## B. Oracle Cloud Always Free（PCを切っても動かす）

1. Oracle Cloud の無料アカウントを作る（本人確認でカードが必要。課金はされない設定にできる）。リージョンは大阪か東京
2. Always Free の Ampere A1（2 OCPU / 12GB 程度）で Ubuntu を作る
3. Docker を入れて、この一式を置き、`docker-compose.yml` の `APP_PASSWORD` を強いものにする
4. `docker compose up -d --build`
5. HTTPS: Caddy などのリバースプロキシを前に置き、`TRUST_PROXY=1` と `PUBLIC_URL=https://…` を設定
6. 注意: 一定期間ほとんど使われないインスタンスは回収されることがあります（約7日の目安）。バックアップを取っておく

Claude Code を頭脳にするなら `INSTALL_CLAUDE=1` でビルドし、手元で `claude setup-token` で作ったトークンを `CLAUDE_CODE_OAUTH_TOKEN` に入れます（メモリは4GB以上推奨）。

## C. alwaysdata 無料プラン（PCを使わない・カード確認あり・0円）

2026年12月に公式ドキュメントで調べた内容です（一部のページはこちらから直接開けず、検索結果の内容で確かめました）。

**無料プランの中身**: ディスク1GB / メモリ256MB / CPU 1/4 / サーバーはパリ / バックアップ3日分。営利目的は不可（個人で使うのはOK）。
AIスタジオは待ち受け中で約55MBなので、メモリは足ります。

**できないこと・注意**
- Claude Code は使えません（メモリが足りない）。頭脳は **Groq か Gemini の無料APIキー**を使います
- PC操作ツールは使えません（`SERVER_MODE=1`）。プラグインも既定で無効
- 「ずっと動く」保証はありません。メンテナンスなどで止まることがあり、次のアクセスで自動的に起き直します（データは残ります）
- 管理画面に **120日以上ログインしない**と、アカウントが止まります（ログインすれば戻る）
- 日本から遠いので、画面の反応は国内サーバーより少し遅めです
- 無料のAIに送った内容は学習に使われることがあります。仕事の利用者情報などは送らない

**手順**
1. alwaysdata.com で無料プランに登録（カード確認あり。料金はかからないと書かれています）。アカウント名がURLになります: `https://アカウント名.alwaysdata.net`
2. 管理画面 → Remote access → SSH で、パスワードでのログインを有効にする
3. ファイルを `~/app/` に置く（server.mjs が `~/app/server.mjs` になるように）。方法は次のどれか
   - スマホのSFTPアプリで `ssh-アカウント名.alwaysdata.net` に zip を送り、ブラウザのSSHで `unzip`
   - GitHub に置いて、ブラウザのSSH（`https://ssh-アカウント名.alwaysdata.net`）で `git clone`
4. 管理画面 → Web → Sites → Add a site
   - Type: **Node.js** / Address: `アカウント名.alwaysdata.net`
   - Command: `node /home/アカウント名/app/start.mjs`（start.mjs で起動すると、アップデート後に自動で起動し直します）
   - Working directory: `app` / Node.js version: **22**
   - Environment（スペース区切りで `名前=値`）:
     `SERVER_MODE=1 TRUST_PROXY=1 APP_PASSWORD=強いパスワード GROQ_API_KEY=キー DEFAULT_ENGINE=groq UPDATE_REPO=持ち主/リポジトリ名`
     （非公開リポジトリなら `UPDATE_TOKEN=トークン` も。下の「自動アップデート」）
     （パスワードにスペースや記号 `"` `'` を入れない）
   - Advanced: Idle time を **0**、「HTTPをHTTPSに転送」をON
5. `https://アカウント名.alwaysdata.net` を開いてログイン → 左の「セキュリティ」で二段階認証をON
6. LINEを使うなら、Webhook URL を `https://アカウント名.alwaysdata.net/line/webhook` にする（LINE の値も Environment に足す）
7. 動かないときは `~/admin/logs/sites/` のログを見る

待ち受け先（`IP` と `PORT`）は alwaysdata が渡してくるので、設定は不要です。

## アップデート（新しい版を取り込み直さなくてよい仕組み）

新しい版を GitHub のリポジトリに置いて、画面の **「アップデート」ボタン**を押すと、AIスタジオが自分で取りに行って入れ替わります（勝手には見に行きません）。

ボタンを押すと:
1. GitHub を見に行き、新しい版があるか確かめる（無ければ「最新です」）
2. 新しい版があれば確認を出す → OKで、まず**データのバックアップ**を取る
3. 新しい版を取ってきて、**全ファイルの文法を確かめ**、**別の場所で試しに起動**してみる
4. 動いている作業が終わるのを待ってから入れ替え、**自動で起動し直す**（数十秒つながらない）
5. 入れ替えたあと30秒以内に落ちたら、**自動で前の版に戻す**
6. データ（data/）は入れ替えない。古い版は1つ残り、「前の版に戻す」でいつでも戻せる

更新・戻す操作には🔒の確認が必要です。GitHub への置き方は `GitHubへの入れ方.md` を見てください。

**設定**（環境変数）

| 変数 | 内容 |
|---|---|
| `UPDATE_REPO` | 取り先のリポジトリ（例 `328daijo-nekoAI/ai-studio`）。これが無いとボタンは使えない |
| `UPDATE_BRANCH` | ブランチ（既定 `main`） |
| `UPDATE_TOKEN` | 非公開リポジトリのときだけ。読み取り専用のトークン（作り方は `GitHubへの入れ方.md`） |

- 起動は **`node start.mjs`**（Docker は最初からこれ）。`node server.mjs` で起動している場合は、入れ替えまではして「起動し直してください」と出ます
- 取り先は環境変数だけで決まり、画面からは変えられません（乗っ取られても別のコードを入れられないように）
- Docker では、コンテナを作り直すとイメージの版に戻ります（もう一度ボタンを押せば最新になります）

## バックアップ

- **自動**: 1日1回と、アップデートの前に、サーバーの `data/backups/` に保存（新しい20個まで）
- **手動**: 画面の「バックアップ → 今すぐ保存」
- 一覧の ⬇ でスマホ・PCにダウンロード、↩ でその時点に戻す（戻す前のいまの状態も自動で保存）
- ダウンロードしたファイルは「ファイルから戻す」で戻せる
- 入るもの: 記憶・ルール・ノート・設定・用語集・自動応答・テンプレート・会話。**入らないもの**: パスワード・二段階認証・ログイン情報（`security.json`）
- ダウンロードと戻す操作には🔒の確認が必要
- alwaysdata の無料プラン自体にも、サーバー全体のバックアップが3日分あります

## Docker の手順

```
docker compose up -d --build
```
`http://127.0.0.1:8787` を開く。データは `ai-studio-data` に入るので、作り直しても消えません。

Dockerなしなら:
```
APP_PASSWORD=強いパスワード SERVER_MODE=1 HOST=0.0.0.0 node server.mjs
```
外から届くアドレスで、パスワードが無い・弱いときは**起動しません**（わざと）。

## LINE につなぐ

1. LINE Developers で Messaging API のチャネルを作る（無料のコミュニケーションプラン）
   - 「LINE Notify」は2025年3月に終了しています。Messaging API を使います
2. チャネルシークレットとアクセストークンを環境変数 `LINE_CHANNEL_SECRET` `LINE_CHANNEL_ACCESS_TOKEN` に入れて起動
3. Webhook URL に `https://（公開URL）/line/webhook` を設定し、Webhook を「利用する」にする
4. 公式アカウントを友だち追加 → LINEで `/id` と送ると自分のユーザーIDが返る → `LINE_OWNER_USER_ID` に入れて再起動
5. 以後は自分だけが使えます。`/ヘルプ` で一覧が出ます

仕組みと制限:
- 自分以外・グループは無視します。署名が合わない要求は断ります
- 返信（Reply）は無料枠に数えられません。時間がかかる作業の完了通知（Push）は **月200通まで**なので、1日の上限（`LINE_PUSH_DAILY_MAX`、既定5）を設けています
- LINEからの作業では、PC操作・ブラウザ操作・プラグインなど**危ないツールは使えません**

## 環境変数

| 変数 | 用途 | 既定 |
|---|---|---|
| `APP_PASSWORD` | ログインのパスワード（8文字以上）。画面から設定するとそちらが優先 | なし |
| `APP_NAME` | 画面の名前 | AIスタジオ |
| `PORT` / `HOST`（または `IP`） | 待受 | 8787 / 127.0.0.1 |
| `DATA_DIR` | データの置き場 | ./data |
| `SERVER_MODE` | `1` でPC操作を無効にし、プラグインも既定で無効 | なし |
| `ALLOW_PLUGINS` | `1`/`0` でプラグイン（create_tool含む）の有効・無効 | ローカル=1 / サーバー=0 |
| `TRUST_PROXY` | `1` でリバースプロキシの `X-Forwarded-*` を信じる | なし |
| `PUBLIC_URL` / `ALLOWED_HOSTS` | 使ってよいホスト名（認証なしのとき必須。カンマ区切り） | localhost |
| `ALLOW_NO_AUTH` | `1` で、外向きアドレスでもパスワードなしを許す（家の中だけのとき） | なし |
| `EXT_TOKEN` | 拡張用トークンを環境変数で固定 | 画面で作る |
| `SESSION_HOURS` | ログインの有効時間 | 24 |
| `AUTH_LOCK_MAX` / `AUTH_LOCK_MINUTES` | 何回失敗でロック / 何分 | 5 / 15 |
| `DEFAULT_ENGINE` | 最初に使う頭脳 | claude-code |
| `GROQ_API_KEY` `GROQ_MODEL` | Groq（無料枠） | gpt-oss-120b |
| `GEMINI_API_KEY` `GEMINI_MODEL` | Gemini（無料枠） | gemini-2.5-flash |
| `OPENROUTER_API_KEY` `OPENROUTER_MODEL` | OpenRouter（`:free` モデル） | |
| `OPENAI_BASE_URL` `OPENAI_API_KEY` `OPENAI_MODEL` | LM Studio など OpenAI互換 | |
| `OLLAMA_URL` `OLLAMA_MODEL` | Ollama | 127.0.0.1:11434 |
| `CLAUDE_BIN` `CLAUDE_TIMEOUT_MS` `CLAUDE_EXTRA_ARGS` | Claude Code の呼び出し | claude |
| `CLAUDE_ALLOW_API_KEY` | `1` でAPIキー課金を許す（既定は外してサブスク優先） | なし |
| `LINE_*` | LINE連携（上記） | |
| `FETCH_ALLOW_PRIVATE` | `1` で fetch_url が社内アドレスにも届く（非推奨） | なし |
| `AI_STUDIO_OS` | PC操作の対象OSを固定（windows/mac/linux） | 自動 |

## 公開するときの注意

- パスワード + 二段階認証を必ず設定する（左の「セキュリティ」）
- HTTPS にする。`TRUST_PROXY=1` のとき Cookie は `Secure` になる
- 危ない操作（プラグイン保存、PC/ブラウザ操作ツールのON など）は、確認を済ませた端末だけができます
- ログイン失敗が続くとロックされ、ログは「操作ログ」に残ります。通知（Slack/Discord/ntfy/LINE）も設定できます
- Claude Code（サブスク）を他人に使わせない
- 拡張の `host_permissions` は全サイト。使わないときは無効にする

## 困ったとき

- 二段階認証の端末をなくした → バックアップコード（XXXX-XXXX）が1回ずつ使えます
- それも無い → サーバーを止めて `node reset-security.mjs`（二段階認証と端末を全消去。パスワードも消すなら `--password`）
- 壊れたJSONは `data/*.broken-日時` に退避されます（黙って消えません）

## できないこと

- サーバーに置くと、そのサーバー機の画面・マウス・キーボードは操作できません。自分のPCを操作したいときはローカルモード（`SERVER_MODE` なし）で自分のPC上で動かす
