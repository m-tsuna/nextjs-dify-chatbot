/**
 * 「ゴミ分別ボット」のチャットAPI（お試しモード）。
 *
 * ブラウザから質問を受け取り、決まった答えを少しずつ
 * SSE（Server-Sent Events）形式で返す。
 * あとで Dify の API につなぎ替えるときは、lib/chatBackend.ts の
 * streamAnswer の中身を差し替える。
 */

import { NextRequest, NextResponse } from 'next/server';
import { INPUT_LIMITS } from '@/lib/config';
import { streamAnswer } from '@/lib/chatBackend';

export const dynamic = 'force-dynamic';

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

  // 答えを SSE 形式のストリームとして返す
  return new NextResponse(streamAnswer(trimmedQuery, conversationId), {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      // お試しモードであることを示す目印（画面に小さな帯を出すのに使う）
      'x-chat-mode': 'trial',
    },
  });
}
