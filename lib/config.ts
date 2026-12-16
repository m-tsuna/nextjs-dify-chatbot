/**
 * チャット（ゴミ分別ボット）で使う設定値をまとめたファイル。
 * 待ち時間や文字数の上限などを変えたいときは、ここを修正する。
 */

/** 入力の文字数に関する設定 */
export const INPUT_LIMITS = {
  /** 最小文字数（前後の空白を除いたあとの長さ） */
  MIN_LENGTH: 1,
  /** 最大文字数（これを超えると送信できない） */
  MAX_LENGTH: 200,
} as const;

/** お試しモードで、決まった答えを少しずつ送るときの設定 */
export const TRIAL_STREAM = {
  /** 1回に送る文字数（ミリ秒ごとの間隔で少しずつ送る） */
  CHUNK_SIZE: 2,
  /** 次の文字を送るまでの待ち時間（ミリ秒） */
  INTERVAL_MS: 30,
} as const;

/** お試しモードで返す、決まった答え */
export const TRIAL_ANSWER = [
  '【小物金属】',
  '- 中身を使い切ってから出してください',
  '- 袋に入れずそのまま、朝8時までに資源物集積所へ',
].join('\n');

/** Dify（答えを作るボット）とのつなぎの設定 */
export const DIFY = {
  /** Dify の「質問を送る」API の URL（クラウド版） */
  CHAT_URL: 'https://api.dify.ai/v1/chat-messages',
  /** Dify の返事が始まるまで待つ上限（ミリ秒）。これを過ぎたら通信エラーにする */
  CONNECT_TIMEOUT_MS: 30_000,
  /** 答えが途中で止まったとき、次の文字を待つ上限（ミリ秒） */
  IDLE_TIMEOUT_MS: 30_000,
  /**
   * Gemini が混み合っているなどで断られたとき、自動で送り直す回数。
   * 答えの文字がまだ1つも届いていないときだけ送り直す（途中まで出た答えが二重にならないように）
   */
  RETRY_COUNT: 1,
  /** 送り直す前に待つ時間（ミリ秒）。混雑が少し落ち着くのを待つ */
  RETRY_DELAY_MS: 2_000,
  /**
   * 質問を受けてからこの時間（ミリ秒）を過ぎていたら、送り直さない。
   * Vercel はこの API を最長60秒で止める（route.ts の maxDuration）ので、送り直した答えが間に合うように
   */
  RETRY_DEADLINE_MS: 20_000,
  /** Dify のログで「Web から来た質問」と分かるように付ける名前 */
  USER: 'web-owner',
  /** 「答えを止めて」と Dify に頼むとき、返事を待つ上限（ミリ秒） */
  STOP_TIMEOUT_MS: 5_000,
} as const;

/**
 * 会話を残す（スマホの localStorage に保存する）設定。
 * 答えが出きるたびに、会話と会話のID（conversation_id）を保存し、読み直しても続きから使えるようにする。
 */
export const CHAT_HISTORY = {
  /** 保存の名前（形を変えたら v2 にして、古い形を読まないようにする） */
  STORAGE_KEY: 'chat_history_v1',
  /** 残す吹き出しの数（新しいほうから。スマホの保存場所を使いすぎない） */
  MAX_MESSAGES: 50,
  /** 「新しい会話」を押したあと、「元に戻す」を出しておく時間（ミリ秒） */
  UNDO_MS: 5_000,
} as const;

/** 答えを家族に送る（共有の画面・コピー）設定 */
export const SHARE = {
  /** 「コピーしました」などのお知らせを出しておく時間（ミリ秒） */
  TOAST_MS: 2_500,
  /** 送れなかったときのお知らせを出しておく時間（ミリ秒。読めるように長め） */
  ERROR_TOAST_MS: 5_000,
  /** 送ったあと、ボタンを「送りました ✓」にしておく時間（ミリ秒） */
  DONE_MS: 2_000,
  /** 「送る」を押してからこの時間（ミリ秒）は、続けて押されても無視する（2回押しで二重に開かない） */
  TAP_GUARD_MS: 1_000,
} as const;

/** 答えを途中で止める設定 */
export const STOP = {
  /**
   * 送ってからこの時間（ミリ秒）は「止める」を押しても無視する。
   * 送信ボタンを2回押したとき、2回目が同じ場所に出た「止める」を押してしまわないように
   */
  TAP_GUARD_MS: 500,
  /**
   * 止めたあと、Dify に「止めて」と頼むために裏で通信を読み続ける上限（ミリ秒）。
   * 仕事の番号（task_id）が届くのを待つため。Vercel はこの API を最長60秒で止める
   */
  DRAIN_MS: 60_000,
} as const;

/** 環境変数の名前（値は .env.local と Vercel の管理画面にだけ置く） */
export const ENV_DIFY_API_KEY = 'DIFY_API_KEY'; // Dify の鍵
export const ENV_DIFY_CHAT_URL = 'DIFY_CHAT_URL'; // Dify の「質問を送る」API の URL を丸ごと変えるとき（…/v1/chat-messages まで。無ければ DIFY.CHAT_URL）
export const ENV_PASSWORD = 'APP_PASSWORD'; // ログインの合言葉
export const ENV_SESSION_SECRET = 'SESSION_SECRET'; // Cookie の署名に使う鍵

/** ログインの Cookie */
export const SESSION_COOKIE = 'chat_session'; // Cookie の名前
export const SESSION_DAYS = 30; // Cookie の有効期間（日）

/**
 * 画面で答えを少しずつ出す設定。
 * Dify（Gemini）は答えを数回にまとめて送ってくるので、届いた文字を一度ためて、
 * 決まった間隔で少しずつ吹き出しに足す（1文字ずつ出ているように見せる）。
 */
export const TYPING = {
  /** 文字を足す間隔（ミリ秒） */
  INTERVAL_MS: 20,
  /** 1回に足す最少の文字数 */
  MIN_CHARS: 2,
  /** たまった文字を、だいたい何回で出し切るか（長い答えでも待たせすぎない） */
  CATCH_UP_STEPS: 60,
} as const;
