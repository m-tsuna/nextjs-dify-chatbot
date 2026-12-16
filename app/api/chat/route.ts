/**
 * 「ゴミ分別ボット」のチャットAPI。
 *
 * ブラウザから質問を受け取り、答えを少しずつ SSE（Server-Sent Events）形式で返す。
 * 答えを作る部分（Dify への中継・お試しモード）は lib/chatBackend.ts の streamAnswer。
 * ログインと送り元（Origin）の確認は middleware.ts で済んでいる。
 */

import { NextRequest, NextResponse } from 'next/server';
import { INPUT_LIMITS } from '@/lib/config';
import { streamAnswer } from '@/lib/chatBackend';

export const dynamic = 'force-dynamic';
// Vercel でこの API を動かしてよい最長の秒数（Dify の答えが長くても途中で切られないように）
export const maxDuration = 60;

export async function POST(request: NextRequest) {
  // 送られてきた JSON から質問（query）と会話IDを取り出す
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { message: 'リクエストの形式が正しくありません' },
      { status: 400 }
    );
  }

  const { query, conversation_id } = (body ?? {}) as {
    query?: unknown;
    conversation_id?: unknown;
  };

  if (typeof query !== 'string') {
    return NextResponse.json(
      { message: '品目名を1〜200文字で入れてください' },
      { status: 400 }
    );
  }

  // 前後の空白を取り除いてから、文字数をチェックする
  const trimmedQuery = query.trim();
  if (
    trimmedQuery.length < INPUT_LIMITS.MIN_LENGTH ||
    trimmedQuery.length > INPUT_LIMITS.MAX_LENGTH
  ) {
    return NextResponse.json(
      { message: '品目名を1〜200文字で入れてください' },
      { status: 400 }
    );
  }

  // 会話IDは文字列のときだけ使う（無効な場合は新しい会話として扱う）
  const conversationId =
    typeof conversation_id === 'string' && conversation_id.length > 0
      ? conversation_id
      : null;

  // 答えを用意する。Dify につながらないときは、画面に出す文を JSON で返す
  const result = await streamAnswer(trimmedQuery, conversationId);
  if (!result.ok) {
    return NextResponse.json({ message: result.message }, { status: result.status });
  }

  // 答えを SSE 形式のストリームとして返す
  return new NextResponse(result.stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      // dify か trial（お試しモード）か。trial のときだけ画面に小さな帯を出す
      'x-chat-mode': result.mode,
      // 1 のときは、前の会話の続きが使えなかったので新しい会話で答えた（画面に一言出す）
      'x-conversation-reset': result.conversationReset ? '1' : '0',
    },
  });
}
