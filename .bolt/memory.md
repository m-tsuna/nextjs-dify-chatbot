# Project memory

## Product intent & audience

- モバイル向け日本語チャットボット「ゴミ分別ボット」：品目名を入力するとゴミの分別方法を答える。
- 単一画面（app/page.tsx）の Next.js App Router + TypeScript + Tailwind 構成。
- 現在は「お試しモード」（決まった答えをストリーミング返信）。将来 Dify API に接続する前提で、API は Dify 互換の SSE 形式（message / message_end / error イベント）で実装済み。
- 回答は Markdown（太字・箇条書き）で表示。HTML は無効。

## Brand personality & voice

- 親しみやすい丁寧な日本語（あいさつ：「こんにちは！ごみの分け方をお答えします…」）。
- ひらがな入力にも対応する案内トーン。

## Visual design & UX direction

- 固定ヘッダー「ゴミ分別ボット」、必要時のみ「お試しモード」の小さな帯をヘッダー直下に表示（x-chat-mode: trial ヘッダーで判定）。
- 吹き出しレイアウト：ボット=左・白・ロボットアイコン、ユーザー=右・緑。
- 下部固定の入力欄＋送信ボタン（高さ44px以上）。100dvh でスマホのキーボード表示時も入力欄が隠れない設計。
- 待機中はボット吹き出しに「・・・」の動くアニメーション。
- エラーは赤い文で表示（吹き出しの代わり）。
- 自動下端スクロールで新着吹き出しを表示。

## Decisions, constraints & rationale

- ストリーミング：POST /api/chat に { query, conversation_id }、fetch の ReadableStream で SSE を1行ずつ解析。
- conversation_id は初回受信時に保持し以降の質問に付与。リロードで新しい会話。
- 入力バリデーション：前後の空白をトリム、空/空白のみ/201文字以上は送信不可。
- 送信中はボタン無効化。PC は Enter 送信・Shift+Enter 改行、モバイル改行キーで送信。
- 通信エラー・非 200 のときは赤文表示（JSON の message があれば優先）し、送信した質問を入力欄に復帰。
- API 構成：
  - `lib/config.ts` … 待ち時間（30ms/2文字）や文字数上限などの設定値を集約。
  - `lib/chatBackend.ts` … `streamAnswer(query, conversationId)` に Dify 接続予定の回答生成処理を集約。route.ts は呼び出すだけ。
  - 試験応答：「【小物金属】\n- 中身を使い切ってから出してください\n- 袋に入れずそのまま、朝8時までに資源物集積所へ」を 30ms ごとに2文字ずつ送信。conversation_id は "trial-" + ランダム文字列。
- react-markdown を使用（`.bolt/prompt` の最小インストール方針に基づく必要最小限の追加）。
- コードコメントは日本語で初学者向けに記述。

## Open questions & assumptions

- Dify 接続時も同じエンドポイント `/api/chat` と SSE 形式を維持する想定（`streamAnswer` 内を差し替えるだけの構造）。
- x-chat-mode ヘッダーは Dify 接続後も trial 判定に使われるか未確認。
- 会話履歴の保持はクライアントのメモリのみ。リロードで消失する仕様が妥当かは未確認。