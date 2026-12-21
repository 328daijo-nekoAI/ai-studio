# AIスタジオ Bridge（Chrome拡張）

AIスタジオ のローカルサーバーとつないで、いま開いているタブを AI が読む・操作するための拡張。

## 入れる

1. Chrome で `chrome://extensions` を開く
2. 右上の「デベロッパー モード」をON
3. 「パッケージ化されていない拡張機能を読み込む」→ この `extension` フォルダを選ぶ
4. ツールバーのアイコン → サーバーのURL（既定 `http://localhost:8787`）を入れて「保存して接続テスト」
5. AIスタジオ の左パネル「ツール」で `browser_page` などをONにする

## しくみ

- 拡張の background が `GET /api/ext/next` を長めに待ち続ける
- サーバーのツールが命令を積むと、拡張が受け取り、いまのタブで実行する
- 結果を `POST /api/ext/result` で返す。`page_text` のときは本文を `/api/ext/page` にも送る
- サーバーが落ちているときは3秒ごとに再接続を試す

## できること（ツール名）

| ツール | 動き |
|---|---|
| `browser_page` | いまのタブの本文を読む |
| `browser_click` | CSSセレクタの要素をクリック |
| `browser_type` | CSSセレクタの入力欄に文字を入れる |
| `browser_open` | 新しいタブで http(s) を開く |
| `browser_shot` | 見えている範囲をPNGで保存（AIスタジオ の「画面」に出る） |

## 注意

- `host_permissions` は `<all_urls>`。どのサイトでも動かせる権限を持つので、使わないときは拡張を無効にする
- 操作は「いまアクティブなタブ」に対して行う。`chrome://` や Chrome の内部ページは操作できない
- `browser_shot` は見えている範囲だけ（ページ全体ではない）
- セレクタはページの作りが変わると見つからなくなる
- サーバーは localhost 前提。外向けに公開したサーバーとつながない
