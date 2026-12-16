# nextjs-dify-chatbot

公開 URL（合言葉が要ります）：

https://nextjs-dify-chatbot.vercel.app

Bolt.new（AI が Web アプリを作るサービス）で画面を作り、Claude Code で Dify とつないだ、スマホ向けのチャットボットです。
答えを作るのは、[Dify](https://dify.ai) で作った「ゴミ分別ボット」（品目名を入れると、ごみの分け方を答える）です。
**画面は自分で作り、答えを作る部分だけ Dify に API で頼む**、という役割分担を練習するために作りました。

<img src="docs/screenshot.jpg" alt="スマホで「スプレー缶」を聞いた画面" width="300">

画面を作るときに Bolt.new に送った指示は `docs/bolt-prompts.md`、決めたことと受け入れテストは `要件定義書.md` にあります。

## できること

- 品目名（例：スプレー缶）を送ると、ボットの答えが吹き出しで出る
- 答えは文字が少しずつ出る（ストリーミング）。待っている間は「・・・」が動く
- 「じゃあキャップは？」のような続きの質問が通じる
- 会話はスマホに残る。読み直す・閉じて開き直しても前の会話が出て、続きの質問も通じる。右上の「新しい会話」で消せる（5秒間は「元に戻す」で戻せる）
- 【分別区分】は太字、手順は箇条書きで表示
- 答えの下の「送る」で、スマホの共有の画面（LINE など）に「質問：〇〇」と答えを渡せる。太字の印（`**`）などは取り、URL は残す。共有の画面が使えないブラウザではコピーする
- 答えを待っている間・出ている間は、送信ボタンが「■ 止める」に変わる。押すとすぐ止まり、出たところまでに「（ここで止めました）」が付く。答えが出る前に止めたら、質問を入力欄に戻す
- エラーは「何が起きたか → どうすればよいか」を表示し、送った質問を入力欄に戻す
- Gemini が混み合って断られたときは、答えが出始める前なら2秒待って1回だけ自動で送り直す
- 合言葉でログイン（30日間覚える）

## 使う技術

| 項目 | 使ったもの |
|---|---|
| 言語 | TypeScript |
| Web の道具 | Next.js 13（App Router）・React・Tailwind CSS・react-markdown |
| 答えを作る AI | Dify（チャットボット＋ナレッジ）・Gemini。Dify の Chat Messages API（`response_mode: streaming`） |
| 公開先 | Vercel |
| 作り方 | Bolt.new で画面とお試しモード（指示1回）→ GitHub 連携 → Claude Code でログイン・Dify 連携・テスト |

## 仕組み

```
ブラウザ（app/page.tsx）
  │ POST /api/chat { query, conversation_id }   ← 合言葉の Cookie 付き
  ▼
関所（middleware.ts）… ログインしていない・別のサイトからの送信を止める
  ▼
API（app/api/chat/route.ts → lib/chatBackend.ts）… Dify の鍵はここだけ
  │ POST https://api.dify.ai/v1/chat-messages（streaming）
  ▼
Dify から "data: {...}" の行が少しずつ届く → 答えの文字と会話IDだけを取り出して、そのままブラウザへ流す
```

- **Dify の鍵はブラウザに置かない**：ブラウザの中身は誰でも見られるので、自分のサーバー（Next.js の API）が中継する
- **答えを少しずつ出す**：Dify（Gemini）は答えを数回にまとめて送ってくるので、画面で届いた文字をため、20ミリ秒ごとに数文字ずつ足す（`lib/config.ts` の `TYPING`）
- **太字を整える**：「は\*\*【小物金属】\*\*）」のように日本語の中の `**` は Markdown の決まりで太字にならないため、表示用の部品に直したあとで `**…**` と `【…】` を太字にする（`lib/boldText.ts`）。HTML の文字列は作らないので、答えに `<script>` などが入っても動かない
- **会話を残す**：答えが出きるたびに、吹き出しと会話のID（Dify の conversation_id）をブラウザの localStorage に保存する（`lib/chatHistory.ts`）。サーバーには保存しない。答えの途中・エラーの文は残さず、新しいほうから50件まで。保存した会話のIDが Dify で使えなくなっていたら、新しい会話で答えて一言知らせる。ログイン画面に来たら（ログインが切れたら）消す
- **答えを送る**：スマホの共有の画面はブラウザの機能（Web Share API の `navigator.share`）で開く。LINE では Markdown が太字にならないので、送る文は印を取る（`lib/shareText.ts`）。共有の画面が無いときは `navigator.clipboard` でコピーする
- **答えを止める**：止めたら画面はすぐ止め、次の質問も送れるようにする。Next.js 13.5 では画面が通信を切ってもサーバーが気づけないので、通信は裏で読み続け（最長60秒）、Dify が知らせてくる答えの仕事の番号（task_id）が届くたびに画面から `/api/chat/stop` を呼ぶ。サーバーが Dify の「止める」API（`/chat-messages/{task_id}/stop`）を呼び、Gemini が答えを作り続けないようにする。届いた文字は全部出してから「（ここで止めました）」を付ける
  - できないこと：続きの会話で答えの前に止めても、Dify は質問を受け取った時点で記録するので、Dify の会話には残る（次の答えが、消した質問を前提にすることがある）。混み合って送り直す2秒の間に止めると、サーバーは送り直す（送り直した答えは、番号が届いた時点で止める）
- **お試しモード**：`DIFY_API_KEY` が無いとき（Bolt.new のプレビュー・手元）は、決まった答えを返す。本番（Vercel）で鍵が無いときは「設定が足りません」を出す

## 事前準備

1. Node.js（18 以上）
2. Dify でチャットボットを作り、「API アクセス」で API キー（`app-` で始まる）を作る

## 秘密ファイルの用意の仕方

`.env.local` を作り、次の3つを入れます（GitHub には載りません）。

```
DIFY_API_KEY=Dify の API キー（app-…）
APP_PASSWORD=ログインの合言葉
SESSION_SECRET=ログインの印に署名する長い文字（node -e "console.log(require('crypto').randomBytes(32).toString('hex'))" で作る）
```

Vercel では、同じ名前で管理画面の環境変数に入れます。足りないときは「設定が足りません（変数名）→ Vercel の環境変数に入れてください」と出ます。

## 使い方

```
npm install
npm run dev
```

http://localhost:3000 を開き、合言葉を入れてログインします。品目名を入れて送信（PC は Enter、Shift+Enter で改行）。

## 設定を変えるとき

待ち時間の上限・文字数の上限・Dify の URL・文字を出す速さ・自動で送り直す回数は `lib/config.ts` にまとめています。

自分で立てた Dify を使うときは、環境変数 `DIFY_CHAT_URL` に「質問を送る」API の URL を丸ごと入れます（例 `https://dify.example.com/v1/chat-messages`）。この URL には Dify の鍵を付けて送るので、信用できる所だけを入れてください。
