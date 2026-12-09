/**
 * チャットの「答えを返す」処理をまとめたファイル。
 *
 * 今はお試しモードとして、決まった答えを少しずつ（SSE 形式で）返している。
 * あとで Dify の API につなぎ替えるときは、この streamAnswer の中身だけを
 * 書き換えればよい。route.ts 側は変更不要。
 */

import { TRIAL_ANSWER, TRIAL_STREAM } from './config';

/** ランダムな文字列を作る（会話のIDの一部に使う） */
function randomId(): string {
  return Math.random().toString(36).slice(2, 10);
}

/** SSE の形式（「data: {JSON}」+ 空行）に整えて、バイト列に変換する */
function encodeEvent(obj: unknown): Uint8Array {
  const line = `data: ${JSON.stringify(obj)}\n\n`;
  return new TextEncoder().encode(line);
}

/**
 * 質問を受け取り、答えを SSE（Server-Sent Events）形式で少しずつ返す。
 *
 * @param query           ユーザーが入力した品目名（前後の空白は route.ts で取り済み）
 * @param conversationId  会話をつなぐためのID。null のときは新しい会話として新規に作る
 * @returns               SSE 用の ReadableStream
 */
export function streamAnswer(
  query: string,
  conversationId: string | null
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        // 1回目のやりとりで会話IDを作り、以降は同じIDを使い回す
        const id = conversationId ?? `trial-${randomId()}`;

        // 決まった答えを、決められた文字数ずつ区切って送る
        for (
          let i = 0;
          i < TRIAL_ANSWER.length;
          i += TRIAL_STREAM.CHUNK_SIZE
        ) {
          const chunk = TRIAL_ANSWER.slice(i, i + TRIAL_STREAM.CHUNK_SIZE);
          controller.enqueue(
            encodeEvent({
              event: 'message',
              answer: chunk,
              conversation_id: id,
            })
          );
          // 次の文字を送る前には、決まった時間だけ待つ
          await new Promise((resolve) =>
            setTimeout(resolve, TRIAL_STREAM.INTERVAL_MS)
          );
        }

        // 答えをすべて送り終えたら完了イベントを送る
        controller.enqueue(
          encodeEvent({ event: 'message_end', conversation_id: id })
        );
      } finally {
        controller.close();
      }
    },
  });
}
