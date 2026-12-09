/**
 * ボットの答えの「太字」と「リンク」を整える小さな部品（react-markdown に渡す rehype プラグイン）。
 *
 * 困っていたこと：
 *   Markdown の決まりでは、「は**【小物金属】**）」のように ** のすぐ内側が記号（【）で、
 *   すぐ外側が文字（は）だと、太字にならず ** がそのまま画面に出てしまう（日本語でよく起きる）。
 *   また Dify の答えは、【分別区分】に ** が付かないことも多い。
 *   URL も、前が空白でないと（例「」https://…」）Markdown ではリンクにならない。
 *
 * やっていること：
 *   Markdown を画面用の部品（木の形のデータ）に直したあとで、文字の中に残った
 *   「**…**」と「【…】」を見つけて太字の部品（strong）に、
 *   「http://」「https://」で始まる部分をリンクの部品（a・新しいタブで開く）に置き換える。
 *   HTML の文字列は作らないので、答えに <script> などが入っていても動かない。
 */

/** 画面用の部品（木の形のデータ）の、ここで使う分だけの形 */
type HastNode = {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  value?: string;
  children?: HastNode[];
};

/**
 * 置き換える部分を見つける決まり。
 *   1つ目：URL（英数字と URL に使う記号が続く間。日本語や空白で終わる）
 *   2つ目：「**…**」　3つ目：「【…】」
 */
const PATTERN = /(https?:\/\/[A-Za-z0-9\-._~:/?#[\]@!$&'*+,;=%]+)|\*\*([^*\n]+?)\*\*|【[^】\n]+】/g;

/** URL の最後に付いてしまった句読点やかっこ（文の終わり）は、リンクに含めない */
const URL_TRAILING = /[.,;:!?')\]]+$/;

/** 1つの文字の部品を、ふつうの文字・太字・リンクの部品に分ける */
function splitText(value: string): HastNode[] {
  const out: HastNode[] = [];
  let last = 0;
  PATTERN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = PATTERN.exec(value)) !== null) {
    const start = m.index;
    if (start > last) out.push({ type: 'text', value: value.slice(last, start) });
    if (m[1]) {
      // URL：最後の句読点は外して、リンクにする
      const url = m[1].replace(URL_TRAILING, '');
      out.push({
        type: 'element',
        tagName: 'a',
        properties: { href: url, target: '_blank', rel: ['noopener', 'noreferrer'] },
        children: [{ type: 'text', value: url }],
      });
      last = start + url.length;
      PATTERN.lastIndex = last; // 外した句読点は、ふつうの文字として次に回す
      continue;
    }
    // 「**…**」なら中身だけ、「【…】」ならそのまま太字にする
    const inner = m[2] ?? m[0];
    out.push({
      type: 'element',
      tagName: 'strong',
      properties: {},
      children: [{ type: 'text', value: inner }],
    });
    last = start + m[0].length;
  }
  if (last < value.length) out.push({ type: 'text', value: value.slice(last) });
  return out;
}

/** 木を上から順にたどり、太字の中・コードの中以外の文字を置き換える */
function walk(node: HastNode) {
  if (!node.children) return;
  if (['strong', 'a', 'code', 'pre'].includes(node.tagName ?? '')) return;
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text' && child.value) return splitText(child.value);
    walk(child);
    return [child];
  });
}

/** react-markdown の rehypePlugins に渡す関数 */
export function rehypeAnswerText() {
  return (tree: HastNode) => walk(tree);
}
