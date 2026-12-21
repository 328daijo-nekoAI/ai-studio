# GitHub への入れ方（PCで1回だけ）

GitHub にAIスタジオを置いておくと、あとは画面の「アップデート」ボタンだけで新しい版に入れ替わります。
ここでは **ブラウザだけ**でやる方法を書きます（Git やほかのアプリは入れなくてよい）。

用意するもの: PC（Windows）、ブラウザ（Chrome か Edge）、GitHub のアカウント（`328daijo-nekoAI`）

> **すでに前の版を入れた人へ**: 新しい zip の中身を、同じように「Add file」→「Upload files」でドラッグして上書きしてください（新しく `serv00` フォルダが増えています）。

---

## 1. zip を展開する

1. `AIスタジオ一式.zip` を右クリック →「すべて展開」
2. 中にある **`ai-studio`** フォルダを開く
   - `server.mjs` `start.mjs` `public` などが並んでいればOK

## 2. GitHub に空のリポジトリを作る

1. ブラウザで https://github.com を開いてログイン
2. 右上の「＋」→「**New repository**」（「Import repository」ではありません）
3. 次のように入れる
   - Repository name: **`ai-studio`**
   - **Public（公開）** か **Private（非公開）** を選ぶ（下の「どちらにする？」）
   - 「Add a README file」などは **チェックしない**（空のまま作る）
4. 「Create repository」を押す

> **どちらにする？**
> - **Public（公開）**: いちばん簡単。コードは誰でも見られますが、パスワードやAPIキーはコードに入っていません（サーバーの設定ファイルに入れるので）
> - **Private（非公開）**: 自分だけ見られる。ただし「読み取り専用のトークン」を1つ作る手間が増えます（下の 4.）

## 3. ファイルを入れる（ドラッグするだけ）

1. 作ったばかりのリポジトリの画面に出ている **「uploading an existing file」** という青い文字を押す
   （見当たらないときは「Add file」→「Upload files」）
2. エクスプローラーで `ai-studio` フォルダの**中身**を全部選ぶ（中で `Ctrl + A`）
3. 選んだものを、ブラウザの「Drag files here」のところへ**ドラッグ**して離す
   - ⚠ `ai-studio` フォルダそのものではなく、**中身**をドラッグします
   - フォルダ（public や security など）もそのままドラッグしてOK。中身ごと入ります
4. 下の方の「Commit changes」を押す
5. 少し待つと一覧が出ます。**いちばん上の階層に `server.mjs` が見えれば成功**です
   - `ai-studio/server.mjs` のように1つ奥に入ってしまっても動きますが、できれば上の階層に

> 60ファイルほどなので、一度に入ります（GitHub のブラウザからは1回100ファイルまで）。
> `.gitignore` と `.dockerignore`（名前が「.」で始まるもの）は入らないことがありますが、無くても動きます。

## 4. （非公開のときだけ）読み取り専用のトークンを作る

1. GitHub の右上の自分のアイコン →「Settings」
2. 左のいちばん下「Developer settings」→「Personal access tokens」→「**Fine-grained tokens**」
3. 「Generate new token」
   - Token name: `ai-studio を読む`
   - Expiration: 長め（例 1年）。**切れたら作り直す**必要があります（メモしておく）
   - Repository access: **Only select repositories** → `ai-studio` を選ぶ
   - Permissions → Repository permissions → **Contents** を **Read-only**
   - それ以外は触らない
4. 「Generate token」→ 出てきた文字（`github_pat_…`）をコピー
   - ⚠ この画面を閉じると二度と見られません。チャットなどには貼らないでください
5. このトークンは、あとで Serv00 で2回使います（`git clone` のパスワードと、`setup.sh` に聞かれたとき）。
   それまで、パスワード管理アプリなど**人に見られない所**に一時的に保存してください

## 5. サーバー（Serv00）に「ここから取ってきて」と教える

Serv00 では、`setup.sh` が「アップデートの取り先」と「トークン」を聞いてくるので、答えるだけです。
手順は `はじめに読む.md`（または `DEPLOY.md` の「D. Serv00」）を見てください。

（alwaysdata など、設定画面のあるサーバーでは、環境変数 `UPDATE_REPO=328daijo-nekoAI/ai-studio` と `UPDATE_TOKEN=…` を入れます）

## 6. 動くか確かめる

1. スマホで `https://ログイン名.serv00.net` を開いてログイン
2. 左の「アップデート」カードを開く →「アップデート」ボタン
3. 最初は「いまの版: 不明」なので、新しい版として入れ直しが1回走ります（中身は同じ。数十秒つながりません）
4. 終わったら「いまの版」に日付が出ます。もう一度押して「いまの版が最新です」と出ればOK

うまくいかないとき（カードに赤い文字が出る）:
- 「リポジトリが見つかりません」→ `UPDATE_REPO` の綴り、非公開ならトークン
- 「GitHub に断られました（401/403）」→ トークンの期限・権限（Contents: Read-only）
- 「試しに起動したら止まりました」→ その版は入れずに止めています（いまの版のまま動きます）

---

## これからの更新のしかた

**A. Claude に頼む（おすすめ）**
Claude のチャットで GitHub（`328daijo-nekoAI/ai-studio`）につないでもらえば、直したものを Claude が GitHub に入れます。
あなたは画面の「アップデート」ボタンを押すだけ。

**B. 自分で入れる**
新しい zip をもらったら、上の 1. と同じように展開 → GitHub のリポジトリで「Add file」→「Upload files」→ 中身をドラッグ →「Commit changes」。
同じ名前のファイルは上書きされます。
（消えたファイルがある場合は、GitHub 上で手で消す必要があります。B のときは Claude に「消すファイル」も聞いてください）

そのあとスマホで「アップデート」ボタン。
