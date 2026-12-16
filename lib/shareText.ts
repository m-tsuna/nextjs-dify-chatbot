/**
 * ボットの答えを、家族に送る（LINE などに貼る）ための文に直す。
 *
 * LINE では Markdown の印（**太字** や [文字](URL)）が太字やリンクにならず、そのまま出てしまう。
 * そこで印を取って、読める文にする。URL は文字のまま残す（LINE が自分でリンクにする）。
 */

/** Markdown の答えから、印を取った文を作る */
export function toPlainText(markdown: string): string {
  return (
    markdown
      // [文字](URL) → 文字 URL（URL は残す）
      .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 $2')
      // 太字・斜体の印（** と __）を取る
      .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
      .replace(/__([^_\n]+?)__/g, '$1')
      // 見出しの印（# ）を取る
      .replace(/^#{1,6}\s+/gm, '')
      // 箇条書きの印（- や * ）を「・」にする
      .replace(/^\s*[-*+]\s+/gm, '・')
      // 残った ** を取る（閉じていない印など）
      .replace(/\*\*/g, '')
      // 空行が続くときは1つにまとめる
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

/** 送る文：「質問：〇〇」と答え（印を取ったもの） */
export function buildShareText(question: string | null, answer: string): string {
  const plain = toPlainText(answer);
  return question ? `質問：${question}\n答え：\n${plain}` : plain;
}
