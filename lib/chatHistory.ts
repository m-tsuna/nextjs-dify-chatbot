/**
 * 会話をスマホ（ブラウザの localStorage）に残す・読み出す処理。
 *
 * - 保存するのは、答えが出きった吹き出しと、会話をつなぐためのID（conversation_id）だけ
 * - 赤いエラーの文と、そのエラーになった質問は残さない（読み直したあとに古いエラーが出ないように）
 * - 新しいほうから CHAT_HISTORY.MAX_MESSAGES 件まで残す
 * - サーバーには保存しない。会話は自分のスマホにだけ残る（ログイン画面に来たら消す）
 */

import { CHAT_HISTORY } from './config';

/** 保存する吹き出し1つ分 */
export type SavedMessage = {
  role: 'bot' | 'user';
  content: string;
  /** true のときは、答えの途中で止めた答え（読み直しても「送る」ボタンを出さない） */
  stopped?: boolean;
};

/** 保存する中身 */
export type SavedHistory = {
  messages: SavedMessage[];
  conversationId: string | null;
  /** 保存した時刻（ISO 形式）。調べるとき用 */
  savedAt: string;
};

/** 画面の吹き出し（保存するかを決めるのに要る項目だけ） */
type ScreenMessage = SavedMessage & {
  streaming?: boolean;
  isError?: boolean;
  isNotice?: boolean;
};

/**
 * 画面の吹き出しから、保存するものだけを選ぶ。
 * あいさつ（先頭の1つ）は毎回画面で足すので、保存しない。
 */
export function pickMessagesToSave(messages: ScreenMessage[]): SavedMessage[] {
  const picked: SavedMessage[] = [];
  // 先頭はあいさつなので飛ばす
  for (let i = 1; i < messages.length; i++) {
    const m = messages[i];
    if (m.streaming || m.isError || m.isNotice) continue;
    // 次の吹き出しがエラーなら、その質問も残さない（答えの無い質問だけが残らないように）。
    // 間に灰色のお知らせが挟まることがあるので、お知らせは飛ばして次を見る
    let j = i + 1;
    while (j < messages.length && messages[j].isNotice) j++;
    const next = messages[j];
    if (m.role === 'user' && next && (next.isError || next.streaming)) continue;
    picked.push(m.stopped ? { role: m.role, content: m.content, stopped: true } : { role: m.role, content: m.content });
  }
  return picked.slice(-CHAT_HISTORY.MAX_MESSAGES);
}

/** 保存した会話を読む。無い・壊れている・保存場所が使えないときは null */
export function loadHistory(): SavedHistory | null {
  try {
    const raw = localStorage.getItem(CHAT_HISTORY.STORAGE_KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<SavedHistory>;
    if (!Array.isArray(data.messages)) return null;
    // 形の合うものだけを使う（手で書き換えられていても画面が落ちないように）
    const messages = data.messages
      .filter(
        (m): m is SavedMessage =>
          !!m &&
          (m.role === 'bot' || m.role === 'user') &&
          typeof m.content === 'string'
      )
      .slice(-CHAT_HISTORY.MAX_MESSAGES)
      .map((m) => (m.stopped === true ? { role: m.role, content: m.content, stopped: true } : { role: m.role, content: m.content }));
    return {
      messages,
      conversationId: typeof data.conversationId === 'string' ? data.conversationId : null,
      savedAt: typeof data.savedAt === 'string' ? data.savedAt : '',
    };
  } catch {
    return null;
  }
}

/**
 * 会話を保存する。保存場所が使えないときは何もしない。
 * 吹き出しが無いときは、会話IDが残っていても丸ごと消す
 * （画面はあいさつだけなのに、読み直すと裏で前の会話の続きになる、を防ぐ）
 */
export function saveHistory(messages: SavedMessage[], conversationId: string | null): void {
  try {
    if (messages.length === 0) {
      localStorage.removeItem(CHAT_HISTORY.STORAGE_KEY);
      return;
    }
    const data: SavedHistory = {
      messages,
      conversationId,
      savedAt: new Date().toISOString(),
    };
    localStorage.setItem(CHAT_HISTORY.STORAGE_KEY, JSON.stringify(data));
  } catch {
    // 保存場所がいっぱい・使えない（プライベートブラウズなど）。会話はその場では使えるので、黙って続ける
  }
}
