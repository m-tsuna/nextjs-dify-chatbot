/**
 * 「答えを止める」API。
 *
 * 画面で「■ 止める」を押したときに呼ばれ、Dify に「この答えを作るのを止めて」と頼む
 * （止めないと、画面で止めても Dify と Gemini が答えを最後まで作り続け、無料枠を使う）。
 * 本文：{ "task_id": "答えを作る仕事の番号（/api/chat の task の知らせで届いたもの）" }
 * ログインと送り元（Origin）の確認は middleware.ts で済んでいる。
 */

import { NextRequest, NextResponse } from 'next/server';
import { isValidTaskId, stopAnswer } from '@/lib/chatBackend';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ message: 'リクエストの形式が正しくありません' }, { status: 400 });
  }
  const { task_id } = (body ?? {}) as { task_id?: unknown };
  if (!isValidTaskId(task_id)) {
    return NextResponse.json({ message: '止める答えの番号が正しくありません' }, { status: 400 });
  }
  const result = await stopAnswer(task_id);
  if (!result.ok) {
    return NextResponse.json({ message: result.message }, { status: result.status });
  }
  return NextResponse.json({ ok: true });
}
