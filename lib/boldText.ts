/**
 * ボットの答えの「太字」を整える小さな部品（react-markdown に渡す rehype プラグイン）。
 *
 * 困っていたこと：
 *   Markdown の決まりでは、「は**【小物金属】**）」のように ** のすぐ内側が記号（【）で、
 *   すぐ外側が文字（は）だと、太字にならず ** がそのまま画面に出てしまう（日本語でよく起きる）。
 *   また Dify の答えは、【分別区分】に ** が付かないことも多い。
 *
 * やっていること：
 *   Markdown を画面用の部品（木の形のデータ）に直したあとで、文字の中に残った
 *   「**…**」と「【…】」を見つけ、太字の部品（strong）に置き換える。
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

/** 太字にする部分を見つける決まり：「**…**」か「【…】」 */
const BOLD_PATTERN = /\*\*([^*\n]+?)\*\*|【[^】\n]+】/g;

/** 1つの文字の部品を、ふつうの文字と太字の部品に分ける */
function splitText(value: string): HastNode[] {
  const out: HastNode[] = [];
  let last = 0;
  BOLD_PATTERN.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BOLD_PATTERN.exec(value)) !== null) {
    const start = m.index;
    if (start > last) out.push({ type: 'text', value: value.slice(last, start) });
    // 「**…**」なら中身だけ、「【…】」ならそのまま太字にする
    const inner = m[1] ?? m[0];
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
  if (node.tagName === 'strong' || node.tagName === 'code' || node.tagName === 'pre') return;
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text' && child.value) return splitText(child.value);
    walk(child);
    return [child];
  });
}

/** react-markdown の rehypePlugins に渡す関数 */
export function rehypeBoldText() {
  return (tree: HastNode) => walk(tree);
}
