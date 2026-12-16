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

import { DIFY, ENV_DIFY_API_KEY, ENV_DIFY_CHAT_URL, TRIAL_ANSWER, TRIAL_STREAM } from './config';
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
  | {
      ok: true;
      mode: 'dify' | 'trial';
      stream: ReadableStream<Uint8Array>;
      /** true のときは、送られてきた会話IDが Dify で使えなかったので、新しい会話で答えた */
      conversationReset: boolean;
    }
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
    return { ok: true, mode: 'trial', stream: trialStream(conversationId), conversationReset: false };
  }
  // お試しモードのID（trial-…）は Dify には無いので、新しい会話として送る
  const difyConversationId =
    conversationId && !conversationId.startsWith('trial-') ? conversationId : null;
  return difyStream(query, difyConversationId, apiKey);
}

/**
 * Gemini の混雑など、少し待って送り直せば通りそうなエラーか。
 * 429（回数の上限）・503（混雑）・completion_request_error（Gemini の混雑を Dify が 400 で知らせる）だけ。
 * 502・504 などは、Dify が質問を受け付けたあとの可能性があり、送り直すと二重になるので送り直さない。
 */
function isRetryable(status: number, code?: unknown): boolean {
  return status === 429 || status === 503 || code === 'completion_request_error';
}

/** 決めた時間だけ待つ */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 本文（少しずつ届く答え）がある Dify の返事 */
type DifyResponse = Response & { body: ReadableStream<Uint8Array> };

/** openDify の結果。つながったら返事と「通信を止めるスイッチ」、だめなら理由 */
type Opened =
  | { ok: true; res: DifyResponse; controller: AbortController }
  | { ok: false; status: number; code?: unknown };

/**
 * ① Dify に質問を送り、返事が始まるまで待つ（つなぐだけ。中身はまだ読まない）。
 */
async function openDify(
  query: string,
  conversationId: string | null,
  apiKey: string
): Promise<Opened> {
  // 時間切れで通信を止めるための仕組み（AbortController）
  const controller = new AbortController();
  const connectTimer = setTimeout(() => controller.abort(), DIFY.CONNECT_TIMEOUT_MS);
  try {
    // 環境変数 DIFY_CHAT_URL があればそちら（自分で立てた Dify や、手元のテスト用のにせの Dify）。
    // この URL には Dify の鍵を付けて送るので、信用できる所だけを入れる
    const res = await fetch(process.env[ENV_DIFY_CHAT_URL] || DIFY.CHAT_URL, {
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
    if (!res.ok || !res.body) {
      const detail = await res.text().catch(() => '');
      console.error(`Dify がエラーを返しました: ${res.status} ${detail.slice(0, 200)}`);
      let code: unknown;
      try {
        code = JSON.parse(detail).code;
      } catch {
        // 本文が JSON でなければ、種類は分からないまま
      }
      return { ok: false, status: res.status, code };
    }
    return { ok: true, res: res as DifyResponse, controller };
  } catch (error) {
    // 通信できない・時間切れ。Vercel のログに残す（鍵は出さない）
    console.error('Dify に送れませんでした:', error instanceof Error ? error.name : error);
    return { ok: false, status: 0 };
  } finally {
    clearTimeout(connectTimer);
  }
}

/** pump の結果：完了した／Dify がエラーを知らせてきた／完了の知らせが無いまま切れた */
type PumpResult =
  | { kind: 'done' }
  | { kind: 'error'; status: number; code?: unknown }
  | { kind: 'cut' };

/**
 * ② Dify から届く "data: {...}" の行を少しずつ読み、答えの文字と完了の知らせをブラウザへ送る。
 * エラーの知らせはブラウザへ送らずに返す（送り直すかどうかを呼んだ側が決めるため）。
 *
 * @param onText  答えの文字をブラウザへ送ったときに呼ぶ（送り直してよいかの判断に使う）
 */
async function pump(
  res: DifyResponse,
  out: ReadableStreamDefaultController<Uint8Array>,
  onText: () => void
): Promise<PumpResult> {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  /** 最後に画面へ送った task_id（同じ番号を何度も送らない） */
  let lastTaskId = '';

  /** 1件分（"data: {...}" の行）を読む。終わりの知らせなら結果を返す */
  const handle = (part: string): PumpResult | null => {
    const line = part.split('\n').find((l) => l.startsWith('data:'));
    if (!line) return null; // "event: ping" などの、中身の無い知らせは飛ばす
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(line.slice(5).trim());
    } catch {
      return null;
    }
    const event = data.event;
    // 答えを作る仕事の番号（task_id）を、最初に分かった時点で画面へ送る。
    // 画面で「止める」を押したときに、この番号で Dify に「止めて」と頼む（送り直したら番号が変わるので、変わるたびに送る）
    if (typeof data.task_id === 'string' && data.task_id && data.task_id !== lastTaskId) {
      lastTaskId = data.task_id;
      out.enqueue(encodeEvent({ event: 'task', task_id: data.task_id }));
    }
    if (event === 'message' || event === 'agent_message') {
      const answer = typeof data.answer === 'string' ? data.answer : '';
      // 文字が空の知らせは送らない（送り直したときに、使わなかった会話IDが画面に届かないように）
      if (answer) {
        out.enqueue(encodeEvent({ event: 'message', answer, conversation_id: data.conversation_id }));
        onText();
      }
    } else if (event === 'message_end') {
      // 出典（市の資料の中身）などは metadata に入っているが、画面には送らない
      out.enqueue(encodeEvent({ event: 'message_end', conversation_id: data.conversation_id }));
      return { kind: 'done' };
    } else if (event === 'error') {
      console.error(
        `Dify の答えの途中でエラー: ${data.status} ${data.code} ${String(data.message).slice(0, 200)}`
      );
      const status = typeof data.status === 'number' ? data.status : 500;
      return { kind: 'error', status, code: data.code };
    }
    // workflow_started・node_finished など、ほかの知らせは使わないので飛ばす
    return null;
  };

  while (true) {
    // 次の文字が一定時間届かなければ、止まったとみなす（呼んだ側で通信を切る）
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
      const result = handle(part);
      if (result) return result;
    }
  }
  return (buffer && handle(buffer)) || { kind: 'cut' };
}

/**
 * Dify に質問を送り、返事を少しずつ読みながらブラウザ向けの形に直して流す。
 * Gemini の混雑などで断られたときは、答えの文字がまだ届いていなければ、
 * 少し待って決めた回数（DIFY.RETRY_COUNT）だけ自動で送り直す。
 */
async function difyStream(
  query: string,
  conversationId: string | null,
  apiKey: string
): Promise<ChatResult> {
  let retriesLeft: number = DIFY.RETRY_COUNT;
  const startedAt = Date.now();
  /** まだ送り直してよいか（回数が残っていて、時間にも余裕がある） */
  const canRetry = () => retriesLeft > 0 && Date.now() - startedAt < DIFY.RETRY_DEADLINE_MS;

  // --- つなぐ（返事が始まる前のエラーは、ここで送り直すか決める）---
  let opened = await openDify(query, conversationId, apiKey);
  // 会話のIDが Dify に無い（古い・消えた）ときは、新しい会話として送る。
  // 画面には「前の会話の続きは使えなくなった」と知らせる（保存した会話を読み直したあとに起きる）
  let conversationReset = false;
  if (!opened.ok && opened.status === 404 && conversationId) {
    conversationId = null;
    conversationReset = true;
    opened = await openDify(query, null, apiKey);
  }
  while (!opened.ok && isRetryable(opened.status, opened.code) && canRetry()) {
    retriesLeft--;
    console.error('混み合っているので、少し待って送り直します');
    await sleep(DIFY.RETRY_DELAY_MS);
    opened = await openDify(query, conversationId, apiKey);
  }
  if (!opened.ok) {
    const message = opened.status === 0 ? ERROR_TEXT.NETWORK : messageForStatus(opened.status, opened.code);
    return { ok: false, status: 502, message };
  }

  // いま読んでいる Dify との通信（送り直したら入れ替わる）
  let current = opened;

  let cancelled = false; // ブラウザが途中で閉じられたら true

  const stream = new ReadableStream<Uint8Array>({
    async start(out) {
      let sentText = false; // 答えの文字を1つでもブラウザへ送ったか
      /** ブラウザへ知らせを送る（閉じられたあとは送らない） */
      const send = (obj: unknown) => {
        if (!cancelled) out.enqueue(encodeEvent(obj));
      };
      try {
        while (true) {
          const result = await pump(current.res, out, () => {
            sentText = true;
          });
          if (result.kind === 'done') break;
          if (result.kind === 'cut') {
            // 完了の知らせが来ないまま切れたら、通信エラーとして知らせる
            send({ event: 'error', message: ERROR_TEXT.NETWORK });
            break;
          }
          // --- 答えの途中でエラー（Gemini の混雑はここに来ることが多い）---
          // 前の通信は使わないので止める（2本つながったままにしない）
          current.controller.abort();
          if (!sentText && isRetryable(result.status, result.code) && canRetry() && !cancelled) {
            retriesLeft--;
            console.error('混み合っているので、少し待って送り直します');
            await sleep(DIFY.RETRY_DELAY_MS);
            if (cancelled) break; // 待っている間に閉じられたら、送り直さない
            const again = await openDify(query, conversationId, apiKey);
            if (cancelled) {
              // つないでいる間に閉じられたら、すぐ止める（だれも見ない答えに無料枠を使わない）
              if (again.ok) again.controller.abort();
              break;
            }
            if (again.ok) {
              current = again;
              continue; // 新しい返事を最初から読む
            }
            const message =
              again.status === 0 ? ERROR_TEXT.NETWORK : messageForStatus(again.status, again.code);
            send({ event: 'error', message });
            break;
          }
          send({ event: 'error', message: messageForStatus(result.status, result.code) });
          break;
        }
      } catch (error) {
        if (!cancelled) {
          console.error('Dify の答えを読めませんでした:', error instanceof Error ? error.message : error);
        }
        send({ event: 'error', message: ERROR_TEXT.NETWORK });
        current.controller.abort();
      } finally {
        if (!cancelled) out.close();
      }
    },
    // ブラウザが途中で閉じられたら、Dify との通信も止める（無駄に無料枠を使わない）。
    // 注意：いまの Next.js 13.5 では、ブラウザが閉じてもここが呼ばれないことを手元で確かめた
    // （request.signal も中止にならない）。そのため、送り直しを待つ2秒の間に閉じられると、
    // 送り直しの1回分はむだになる。Next.js を新しくすれば、ここがそのまま効く。
    cancel() {
      cancelled = true;
      current.controller.abort();
    },
  });

  return { ok: true, mode: 'dify', stream, conversationReset };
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

/** task_id として受け付ける形（英数字とハイフンだけ。URL に入れるので、ほかの文字は断る） */
const TASK_ID_PATTERN = /^[A-Za-z0-9-]{1,100}$/;

/** task_id の形が正しいか */
export function isValidTaskId(taskId: unknown): taskId is string {
  return typeof taskId === 'string' && TASK_ID_PATTERN.test(taskId);
}

/**
 * 画面で「止める」を押したとき、Dify に「この答えを作るのを止めて」と頼む。
 * 画面が通信を切っても、Dify と Gemini は答えを最後まで作り続けて無料枠を使うため。
 * （Next.js 13.5 では、画面が切ったことにサーバーが気づけないので、画面から明示的に頼んでもらう）
 *
 * Dify の API：POST {質問を送る URL}/{task_id}/stop　本文 {"user": "web-owner"}
 *
 * @returns 頼めたら ok: true。お試しモード（鍵が無い・本番以外）は何もしないで ok: true
 */
export async function stopAnswer(
  taskId: string
): Promise<{ ok: true } | { ok: false; status: number; message: string }> {
  const apiKey = process.env[ENV_DIFY_API_KEY];
  if (!apiKey) {
    if (process.env.NODE_ENV === 'production') {
      return { ok: false, status: 500, message: missingMessage(ENV_DIFY_API_KEY) };
    }
    return { ok: true }; // お試しモードには止める相手がいない
  }
  const chatUrl = process.env[ENV_DIFY_CHAT_URL] || DIFY.CHAT_URL;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DIFY.STOP_TIMEOUT_MS);
  try {
    const res = await fetch(`${chatUrl.replace(/\/+$/, '')}/${taskId}/stop`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user: DIFY.USER }),
      signal: controller.signal,
      cache: 'no-store',
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      console.error(`Dify が「止める」を断りました: ${res.status} ${detail.slice(0, 200)}`);
      return { ok: false, status: 502, message: messageForStatus(res.status) };
    }
    return { ok: true };
  } catch (error) {
    console.error('Dify に「止める」を送れませんでした:', error instanceof Error ? error.name : error);
    return { ok: false, status: 502, message: ERROR_TEXT.NETWORK };
  } finally {
    clearTimeout(timer);
  }
}
