# AIスタジオ（ローカルAI方式）

ブラウザ（スマホ可）から使う自分専用チャット。頭脳（エンジン）を差し替えられて、機能はファイルを足すだけで増える。
APIキーなしで Claude Code（サブスク）も、無料の Groq / Gemini / OpenRouter / Ollama も使える。

## できること（一覧）

- **頭脳の切り替え**: Claude Code / Ollama / LM Studio(OpenAI互換) / Groq / Gemini / OpenRouter
- **作業（ジョブ）**: 同時に1〜4件まで並行して動かせる。順番待ち・途中で止める・完了通知
- **セキュリティ**: パスワード（scrypt）+ 二段階認証（TOTP、QRコード、バックアップコード10個）、端末を記憶、ログイン中の端末一覧と遠隔ログアウト、失敗ロック、危ない操作の再確認、操作ログ、通知（Slack/Discord/ntfy/LINE/Webhook）
- **LINE連携**: LINEで話しかけると答える。自分専用（他人・グループは無視）
- **用語集**: 知らない言葉をWikipediaで調べて、自分の用語集に覚える。会話に自動で使う
- **自動応答**: 「もし〇〇と来たら、△△と答える」をモデルを使わずに返す
- **テンプレート**: よく使う依頼をワンタップで
- **ノート / 記憶 / 返答ルール / 学習**
- **PWA**: スマホのホーム画面に追加できる。完了通知はブラウザ通知でも届く
- **拡張機能**: Chromeのタブを読む・操作する（任意）
- **アップデート**: GitHub に新しい版を置いてボタンを押すと、バックアップ→確認→入れ替え→起動し直しまで自動。壊れていたら前の版に戻す（DEPLOY.md）
- **バックアップ**: 1日1回とアップデート前に自動保存。一覧からダウンロード・その時点に戻す


## 構成

```
public/            画面（HTML / CSS / JS）
server.mjs         HTTPサーバー・記憶・機能の合成
engines/           頭脳。1ファイル1エンジン
  claude-code.mjs  claude -p を呼ぶ（サブスク、API課金なし）
  ollama.mjs       ローカルのOllama
  openai-compat.mjs LM Studio / llama.cpp などOpenAI互換
tools/             ツール。モデルが自分で呼べる道具
  builtin.mjs      calc / wikipedia / fetch_url / weather / note / lookup_term
  meta.mjs         create_tool（モデルが新しいツールを作る）
  pc.mjs           画面 / 画面の構成 / マウス / キーボード
  browser.mjs      Chrome拡張経由でページを読む・操作する
extension/         Chrome拡張（AIスタジオ Bridge）
Dockerfile         サーバー用（PCに入れずに動かす）
docker-compose.yml サーバー用の起動設定
DEPLOY.md          無料でいつでも使える場所に置く方法・LINE設定・環境変数
TODO.md            まだ入っていない機能
reset-security.mjs ログインできなくなったときの復旧
serv00/            Serv00 用の設定・起動・停止スクリプト
jobs.mjs           作業の待ち行列（並列・中止）
updater.mjs        アップデート（GitHubから取って確かめて入れ替える）
start.mjs          起動役（アップデート後の起動し直し・失敗時に前の版へ戻す）
backups.mjs        バックアップ（自動・手動・戻す）
line.mjs           LINE連携
extras.mjs         用語集・自動応答・テンプレート
security/          TOTP・QR・操作ログ・通知・端末判定
lib/               JSONの安全な読み書き・中止用の小道具
paths.mjs          データの置き場（DATA_DIR）
auth.mjs           ログイン・二段階認証・端末・確認（step-up）
learn/             サーバー側の学習
  store.mjs        手順の記録・似た手順の提示・学習データの書き出し
plugins/loader.mjs 読み込み役（消さない）。プラグイン本体は data/plugins/ に置かれる
features/          機能。1ファイル1機能。置くだけで読み込まれる
  memory.mjs       一言メモと返答ルールを毎回プロンプトに差し込む
  clock.mjs        現在時刻を渡す
  persona.mjs      口調の切り替え（設定UI付きの見本）
  autonote.mjs     返答後にメモを自動追加（既定オフ）
data/              メモ・ルール・会話ログ・設定（JSON）
```

## 起動

1. Node.js 18 以上
2. 使うエンジンを用意する（どれか1つでOK）

   - **Claude Code**: `claude -p "こんにちは"` が返る状態にする
   - **Ollama**: 起動して `ollama pull qwen3` などでモデルを取得
   - **LM Studio**: ローカルサーバーを起動（OpenAI互換、既定 `http://127.0.0.1:1234/v1`）

3. 起動

   ```
   node start.mjs
   ```

   （`node server.mjs` でも動きます。`start.mjs` は自動アップデートのあと勝手に起動し直す役）

4. `http://localhost:8787` を開く。左の「頭脳」でエンジンを選ぶ（緑の点が接続済み）

## 画面

- 左パネル: 頭脳の選択 / 機能のON・OFF / ツールのON・OFF / 画面（PC） / プラグイン / 学習 / 記憶 / 返答ルール
- 右: 会話。スマホでは左上の「≡」で左パネルが開く
- 機能を切り替えると、次の返答から効く
- ツールを使うと、返答の下に「使ったツール: calc」のように出る
- 学習は「手順 n件 / 記録 n件」で見える。同じ質問をすると、モデルなしで手順だけ実行することがある（そのときは engine が replay になる）

## 機能を足す

`features/` に `.mjs` を置いて、サーバーを再起動するだけ。

```js
// features/sample.mjs
export default {
  id: 'sample',
  name: 'あいさつ',
  description: '毎回あいさつを促す（見本）',
  defaultEnabled: false,

  // 設定UIを出したいとき（省略可）
  config: [
    {
      key: 'level',
      label: '強さ',
      type: 'select',
      default: 'normal',
      options: [
        { value: 'normal', label: 'ふつう' },
        { value: 'strong', label: '強め' },
      ],
    },
  ],

  // プロンプトに足す文を返す
  async context({ text, values, store }) {
    return '## あいさつ\n最初に短くあいさつする。';
  },

  // 返答のあとに走る処理（任意）
  async afterReply({ text, reply, values, store, llm }) {
    // llm({ system, user }) でもう1回モデルを呼べる
  },
};
```

使えるもの: `store.memos()` / `store.rules()` / `store.addMemo()` / `store.log()` / `llm()`。

## ツールを足す

ツールは「モデルが自分で呼ぶ道具」。機能（プロンプトに文を足すだけ）とは別物。

`tools/` に置くか、画面の「プラグイン」から保存する。形は同じ。

```js
export default {
  id: 'echo',
  name: 'エコー',
  description: '受け取った文字を返す（モデルが読む説明）',
  params: { text: '文字' },   // 引数の説明。ここを見てモデルが入れる
  defaultEnabled: false,
  async run(args, ctx) {
    return 'echo:' + args.text;   // 返り値がモデルに渡る
  },
};
```

- 呼び出しはプロンプト内のJSON `{"tool":"echo","args":{"text":"hi"}}` で行う。関数呼び出しAPIが無いモデルでも動く。
- 1回の返答で最大3回までツールを呼び、そのあと必ずツール無しで最終回答させす。
- `ctx` は `{ store, dataDir }`。`store.addMemo()` などが使える。
- ツール内で例外を投げると、エラー文がモデルに渡る（会話は止まらない）。

## プラグイン（画面からコードを貼る）

左の「プラグイン」→「コードを書いて追加」→ id とコードを入れて保存。再起動なしで、次の返答から使える。

- 保存先は `data/plugins/<id>.mjs`（Dockerでもボリュームに残る）。サーバーモードでは既定で無効（`ALLOW_PLUGINS=1` で有効）。壊れたコードは保存時にエラーが出て、そのプラグインだけ読み込まれない（他は動く）。
- 画面の「ツール」に出るので、ONにするとモデルが呼べる。
- `context` / `afterReply` を書けば、機能としても動く（`features/` の見本と同じ形）。
- 削除は一覧の「削除」。

注意: プラグインのコードは**サーバーのプロセス内でそのまま実行**される。自分が書いた（または中身を理解した）コードだけを貼る。他人のコードを貼ると、そのPCのファイルを読んだり消したりできる。

## 機能を自動で足す（create_tool）

ツール一覧の `create_tool` をONにすると、モデルが足りない道具を自分で作りに行ける。

1. まず `wikipedia` や `fetch_url` で材料を集める
2. ツールのコードを書いて `create_tool` に渡す
3. まず `data/plugins/pending/<id>.txt` に**文字として**保存されるだけ（まだ実行されない）
4. 画面の「プラグイン → 承認待ち」で中身を読んで「承認」すると有効になる（確認済みの端末だけ）

モデルが書いたコードはサーバーのプロセス内で動くので、人が中身を見て承認する関門を必ず通す。

- 保存時に読み込みテストをして、壊れていれば保存を取り消してエラーを返す
- id はファイル名と `default.id` が一致していないと弾く
- 追加したツールは普通のプラグインと同じ扱い（削除も画面から）

注意: 一般的なGoogle検索そのものは入っていない。使えるのは `wikipedia` と `fetch_url`（URLを直接読む）。検索エンジンを scraping する実装は入れていない。

## サーバー側の学習

モデルの重みは変えない。サーバーが覚えるのは次の2つ。

1. 手順（procedures）: ツールを使って成功した往復の「質問 → ツールの順番と引数」。`data/learn/procedures.json`
2. 記録（records）: 1往復ごとの `text / tools / tool_calls / reply / engine`。`data/learn/train.jsonl`

使い道は3つ。

- 似た質問のとき、過去の手順をシステムプロンプトに「参考」として渡す（Claude 以外の頭脳でも同じ順番をたどりやすい）
- まったく同じ質問のとき、手順だけで実行する（モデル呼び出しなし、engine は `replay`）。ツールのどれかがOFFなら普通にモデルへ回す
- `train.jsonl` を書き出して、ローカルモデルのファインチューニング用データとして使う（このアプリ自身は学習しない）

制限:

- `replay` は質問文が一致したときだけ。引数も前回のまま使うので、数値などが変わると役に立たない
- 意味の近さは文字2つ組の重なりで見ている。言い換えには弱い
- 学習データは追記のみ。画面からの全消去は無い（`data/learn/` を消せばリセット）

## PC操作（画面・マウス・キーボード）

ツールは既定OFF。ONにしたものだけ、このPCの上で動く。

| ツール | 動き | 必要なもの |
|---|---|---|
| `screen` | 画面をPNGで `data/screens/` に保存 | mac: `screencapture` / win: PowerShell / linux: grim, gnome-screenshot, ImageMagick, scrot のどれか |
| `screen_info` | ディスプレイの数と解像度 | mac: `system_profiler` / win: PowerShell / linux: `xrandr` |
| `mouse` | 移動・クリック・スクロール | mac: `cliclick`（brew） / win: PowerShell / linux: `xdotool` |
| `keyboard` | 文字入力・ショートカット | mac: `osascript` / win: PowerShell（文字はクリップボード経由） / linux: `xdotool` |

- 取った画面は左の「画面（PC）」に出る。「画面を取る」ボタンでも取れる
- 「モデルに画面を渡す」をONにすると、最新の画面がモデルに渡る。Ollama は画像つき（vision対応モデルのとき）、それ以外の頭脳には画像のパスをプロンプトに書くだけなので、見えるかはモデルしだい
- OSの判定は `process.platform`。テスト用に `AI_STUDIO_OS=mac|win|linux` で上書きできる
- 座標は画面のピクセル。マルチディスプレイの座標系はOSによって違う

注意: クリックとキー入力は本物の操作。大事な画面で試すときは、まず `screen` だけで確認する。

## Chrome拡張（ブラウザ操作）

`extension/` が Chrome 用の拡張（Manifest V3）。入れると、開いているタブをAIが読む・操作できる。

1. `chrome://extensions` → デベロッパーモード → 「パッケージ化されていない拡張機能を読み込む」→ `extension/` を選ぶ
2. アイコン → サーバーのURLを入れて「保存して接続テスト」
3. AIスタジオ の「ツール」で `browser_page` / `browser_click` / `browser_type` / `browser_open` / `browser_shot` をON

しくみはポーリング。拡張が `GET /api/ext/next` を待ち、サーバーのツールが積んだ命令を実行して `POST /api/ext/result` で返す。`GET /api/ext/status` で接続が見える（左の「画面（PC）」に「Chrome拡張: 接続中」と出る）。

これは自分のサイトでも他のサイトでも同じように動く（AIスタジオ 自身の画面のボタンを押すこともできる）。ただし:

- `host_permissions` は `<all_urls>`。使わないときは拡張を無効にする
- 操作するのは「いまアクティブなタブ」。`chrome://` などの内部ページは不可
- `browser_shot` は見えている範囲だけ
- セレクタはページの作りが変わると外れる
- 実機の Chrome では未検証（この環境にChromeが無い）。偽の拡張クライアントで配線だけ確認した

## サーバーで動かす（PCには入れない）

アプリ本体・機能・ツール・プラグインは全部サーバー側で動く。PCに入れるのは任意の Chrome 拡張だけ。
一度立ち上げれば、あとは URL を開くだけ（Docker の `restart: unless-stopped` で自動再起動）。

```
docker compose up -d --build
```

- 外から届くアドレスで、パスワードが無い・弱いときは起動しない。家の中だけなら `ALLOW_NO_AUTH=1`
- パスワードは画面の「セキュリティ」からも設定できる（保存はscrypt）
- `SERVER_MODE=1` で、そのサーバー機の画面・マウス・キーボードのツールは一覧から消える（サーバーの画面を触っても意味がないため）
- データは `DATA_DIR`（compose では `/data` のボリューム）に置く
- Chrome拡張は専用トークンを送る。画面の「セキュリティ → 拡張用トークン」で作って、拡張のポップアップに貼る

詳しい手順と注意は `DEPLOY.md` を見る。

注意: サーバーに置くと、自分のPCの画面やマウスは操作できない。自分のPCを操作したいときは、ローカルモード（`SERVER_MODE` なし）で自分のPC上で動かす。

## 環境変数

`DEPLOY.md` の表にまとめています（ここでは省略）。

## 注意（Claude Code を使う場合）

- これは **自分ひとりが自分のPCで使う** 前提。公開URLにして他人に使わせるのは規約上NG。Anthropic は、製品として Claude を使う場合は APIキー認証を求めており、サブスクの認証情報で他人のリクエストを中継することは許可していない。
- 返答1回ごとに `claude` を起動するので数秒かかる。ストリーミングは無い。
- アカウントの利用制限は通常の Claude Code と共通で消費する。

## わかっている制限

- ローカルモデルはPCの性能しだい。大きいモデルはメモリ不足になる。
- 機能（features/）のホットリロードは無い（追加したら再起動）。プラグインは再起動なしで反映。
- 会話履歴は直近6往復だけプロンプトに入る。古い話はメモに残す前提。
- `wikipedia` / `fetch_url` / `weather` はネット接続が要る。落ちる場合はエラー文がモデルに渡る。
- プラグインはプロセス内実行。サンドボックスではない。`create_tool` でモデルが書いたコードも同じ（だから既定OFF）。
- `replay` は同じ質問のみ。似た質問への自動実行はしない（誤爆を避けるため）。
- 学習はプロンプト注入と手順の再利用まで。モデル自体の再学習（ファインチューニング）はこのアプリではやらない。
- PC操作とブラウザ操作は、この環境では実機確認できていない（画面の無いLinuxと、Chromeの無い環境のため）。コマンド組み立てと配線だけ確認した。
- 拡張は Chrome のみ。Firefox / Safari 版は無い。
- `screen` は Wayland だと grim などが必要。`mouse` / `keyboard` は X11 の xdotool 前提。
- Dockerfile と docker-compose は、この環境に Docker が無いためビルド未確認。
- サーバーでの `claude` のログインは自動化していない（環境ごとに手順が違う）。
- ログインは「自分ひとり」前提（ユーザー管理は無い）。パスキー（指紋）は未対応。`TODO.md` を見る。

## テスト

```
node test/run.mjs
node test/update-test.mjs   # 自動アップデート（偽のGitHubで、更新・拒否・自動で戻すを確認）
```

偽の頭脳（`test/stub-claude.sh`）で、二段階認証・ログイン・確認・並列作業・LINE署名・SSRF・バックアップなど約110項目を自動で確かめる（約20秒）。実機のClaude・Chrome・LINE・Docker では確かめていない部分があることに注意（上の「わかっている制限」）。
