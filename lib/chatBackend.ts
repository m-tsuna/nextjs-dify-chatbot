/**
 * チャットの「答えを返す」処理をまとめたファイル。
 *
 * - 環境変数 DIFY_API_KEY があるとき：Dify のゴミ分別ボットに質問を中継し、
 *   届いた答えを少しずつ（SSE 形式で）ブラウザへ流す。
 * - 無いとき（Bolt.new のプレビュー・手元のお試し）：決まった答えを返す「お試しモード」。
 *   ただし本番（Vercel）で鍵が無いときは、お試しにせず「設定が足りません」を返す。
 *
 * 処理の流れ（Dify のとき）：
 *   ブラウザ → route.ts → streamAnswer → Dify（https://api.dify.ai/v1/chat-messages）
 *   Dify から "data: {JSON}" の行が少しずつ届く → 必要なものだけ取り出して、
 *   同じ形の行にしてブラウザへ流す（全部ためてから返さない）
 *
 * Dify の鍵はこのファイル（サーバー側）でだけ使い、ブラウザには送らない。
 */

import { DIFY, ENV_DIFY_API_KEY, TRIAL_ANSWER, TRIAL_STREAM } from './config';
import { missingMessage } from './auth';

/** 画面に出すエラーの文（何が起きたか → どうすればよいか）。鍵や URL は書かない */
export const ERROR_TEXT = {
  BAD_KEY: 'ボットにつながりません（鍵が違います）→ Vercel の DIFY_API_KEY を確かめてください',
  BUSY: 'いまボットが混み合っています → 少し時間をおいて、もう一度送ってください',
  NETWORK: '送れませんでした（通信エラー）→ 電波の良い所でもう一度送ってください',
  OTHER: 'ボットが答えられませんでした → もう一度送ってください',
} as const;

/** streamAnswer の結果。成功なら流す中身、失敗なら画面に出す文と HTTP の番号 */
export type ChatResult =
  | { ok: true; mode: 'dify' | 'trial'; stream: ReadableStream<Uint8Array> }
  | { ok: false; status: number; message: string };

/** ランダムな文字列を作る（お試しモードの会話のIDの一部に使う） */
function randomId(): string {
  return Math.random().toString(36).slice(2, 10);
}

/** SSE の形式（「data: {JSON}」+ 空行）に整えて、バイト列に変換する */
function encodeEvent(obj: unknown): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(obj)}\n\n`);
}

/**
 * Dify の HTTP の番号（とエラーの種類）から、画面に出す文を決める。
 * Gemini が混み合っているときは、Dify は 400 の completion_request_error として知らせてくるので、
 * これも「混み合っています」にする。
 */
function messageForStatus(status: number, code?: unknown): string {
  if (status === 401 || status === 403) return ERROR_TEXT.BAD_KEY;
  if (status === 429 || status >= 500 || code === 'completion_request_error') return ERROR_TEXT.BUSY;
  return ERROR_TEXT.OTHER;
}

/**
 * 質問を受け取り、答えを SSE 形式で少しずつ返す。
 *
 * @param query           入力された品目名（前後の空白は route.ts で取り済み）
 * @param conversationId  会話をつなぐためのID。null のときは新しい会話
 */
export async function streamAnswer(
  query: string,
  conversationId: string | null
): Promise<ChatResult> {
  const apiKey = process.env[ENV_DIFY_API_KEY];
  if (!apiKey) {
    if (process.env.NODE_ENV === 'production') {
      return { ok: false, status: 500, message: missingMessage(ENV_DIFY_API_KEY) };
    }
    return { ok: true, mode: 'trial', stream: trialStream(conversationId) };
  }
  // お試しモードのID（trial-…）は Dify には無いので、新しい会話として送る
  const difyConversationId =
    conversationId && !conversationId.startsWith('trial-') ? conversationId : null;
  return difyStream(query, difyConversationId, apiKey);
}

/**
 * Dify に質問を送り、返事を少しずつ読みながらブラウザ向けの形に直して流す。
 */
async function difyStream(
  query: string,
  conversationId: string | null,
  apiKey: string
): Promise<ChatResult> {
  // 時間切れで通信を止めるための仕組み（AbortController）
  const controller = new AbortController();
  const connectTimer = setTimeout(() => controller.abort(), DIFY.CONNECT_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(DIFY.CHAT_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        inputs: {},
        query,
        response_mode: 'streaming', // できた分から少しずつ送ってもらう
        conversation_id: conversationId ?? '', // 空なら新しい会話
        user: DIFY.USER, // Dify のログで Web からの質問と分かるように
      }),
      signal: controller.signal,
      cache: 'no-store',
    });
  } catch (error) {
    clearTimeout(connectTimer);
    // Vercel のログに残す（鍵は出さない）
    console.error('Dify に送れませんでした:', error instanceof Error ? error.name : error);
    return { ok: false, status: 502, message: ERROR_TEXT.NETWORK };
  }
  clearTimeout(connectTimer);

  if (!res.ok || !res.body) {
    const detail = await res.text().catch(() => '');
    console.error(`Dify がエラーを返しました: ${res.status} ${detail.slice(0, 200)}`);
    // 会話のIDが Dify に無い（古い・消えた）ときは、新しい会話としてもう一度だけ送る
    if (res.status === 404 && conversationId) {
      return difyStream(query, null, apiKey);
    }
    return { ok: false, status: 502, message: messageForStatus(res.status) };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(out) {
      let buffer = '';
      let finished = false; // message_end か error を送ったら true

      /** 1件分（"data: {...}" の行）を読んで、必要ならブラウザへ送る */
      const handle = (part: string) => {
        const line = part.split('\n').find((l) => l.startsWith('data:'));
        if (!line) return; // "event: ping" などの、中身の無い知らせは飛ばす
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(line.slice(5).trim());
        } catch {
          return;
        }
        const event = data.event;
        if (event === 'message' || event === 'agent_message') {
          out.enqueue(
            encodeEvent({
              event: 'message',
              answer: typeof data.answer === 'string' ? data.answer : '',
              conversation_id: data.conversation_id,
            })
          );
        } else if (event === 'message_end') {
          // 出典（市の資料の中身）などは metadata に入っているが、画面には送らない
          out.enqueue(encodeEvent({ event: 'message_end', conversation_id: data.conversation_id }));
          finished = true;
        } else if (event === 'error') {
          console.error(
            `Dify の答えの途中でエラー: ${data.status} ${data.code} ${String(data.message).slice(0, 200)}`
          );
          const status = typeof data.status === 'number' ? data.status : 500;
          out.enqueue(encodeEvent({ event: 'error', message: messageForStatus(status, data.code) }));
          finished = true;
        }
        // workflow_started・node_finished など、ほかの知らせは使わないので飛ばす
      };

      try {
        while (!finished) {
          // 次の文字が一定時間届かなければ、止まったとみなして通信を切る
          let idleTimer: ReturnType<typeof setTimeout> | undefined;
          const timeout = new Promise<never>((_, reject) => {
            idleTimer = setTimeout(() => reject(new Error('idle-timeout')), DIFY.IDLE_TIMEOUT_MS);
          });
          const { done, value } = await Promise.race([reader.read(), timeout]).finally(() =>
            clearTimeout(idleTimer)
          );
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          // 空行で区切られた1件分ずつに分ける（最後の書きかけは次に回す）
          const parts = buffer.split('\n\n');
          buffer = parts.pop() ?? '';
          for (const part of parts) {
            handle(part);
            if (finished) break;
          }
        }
        if (!finished && buffer) handle(buffer);
        // 完了の知らせが来ないまま切れたら、通信エラーとして知らせる
        if (!finished) out.enqueue(encodeEvent({ event: 'error', message: ERROR_TEXT.NETWORK }));
      } catch (error) {
        console.error('Dify の答えを読めませんでした:', error instanceof Error ? error.message : error);
        out.enqueue(encodeEvent({ event: 'error', message: ERROR_TEXT.NETWORK }));
        controller.abort();
      } finally {
        out.close();
      }
    },
    // ブラウザが途中で閉じられたら、Dify との通信も止める（無駄に無料枠を使わない）
    cancel() {
      controller.abort();
    },
  });

  return { ok: true, mode: 'dify', stream };
}

/**
 * お試しモード：決まった答えを、決めた文字数ずつ少しずつ返す（Dify と同じ形）。
 */
function trialStream(conversationId: string | null): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        // 1回目のやりとりで会話IDを作り、以降は同じIDを使い回す
        const id = conversationId ?? `trial-${randomId()}`;
        for (let i = 0; i < TRIAL_ANSWER.length; i += TRIAL_STREAM.CHUNK_SIZE) {
          const chunk = TRIAL_ANSWER.slice(i, i + TRIAL_STREAM.CHUNK_SIZE);
          controller.enqueue(encodeEvent({ event: 'message', answer: chunk, conversation_id: id }));
          await new Promise((resolve) => setTimeout(resolve, TRIAL_STREAM.INTERVAL_MS));
        }
        controller.enqueue(encodeEvent({ event: 'message_end', conversation_id: id }));
      } finally {
        controller.close();
      }
    },
  });
}
