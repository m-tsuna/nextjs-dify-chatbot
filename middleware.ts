// 画面に入る前に「ログインしているか」を確かめる関所のようなファイルです（7-3① と同じ作り）。
// - ログインしていないで画面（/）を見ようとしたら /login へ飛ばします。
// - チャットの API（/api/chat）をログインなしで呼ぶと 401 を返します。
// - さらに、API への呼び出しが「自分のサイトから」かどうかも Origin ヘッダーで
//   確かめ、違うサイトからなら 403 を返します（他人のサイトから無料枠を使われないため）。
//
// 注意: middleware は Edge という軽い環境で動くため、Node の crypto が使えません。
// そこで署名の確かめには Web Crypto（crypto.subtle）を使っています。

import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIE } from '@/lib/config';
import { getAuthConfig, missingMessage } from '@/lib/auth';

/** ログインが切れたときに画面に出す文 */
const SESSION_EXPIRED_TEXT = 'ログインが切れました → 合言葉をもう一度入れてください';

// 署名を確かめます（「値.署名」の形を app/api/login と同じやり方で照合します）。
async function isValidSession(cookieValue: string | undefined, secret: string): Promise<boolean> {
  if (!cookieValue) return false;
  const idx = cookieValue.lastIndexOf('.');
  if (idx === -1) return false;
  const value = cookieValue.slice(0, idx);
  const sig = cookieValue.slice(idx + 1);
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign']
    );
    const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value));
    const expected = Array.from(new Uint8Array(mac))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
    // いつでも同じ時間で比べます（timingSafeEqual の代わり）。
    if (sig.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < expected.length; i++) {
      diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
    }
    return diff === 0;
  } catch {
    return false;
  }
}

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // ログイン画面とログイン API は、ログインなしでも使えます。
  if (pathname === '/login' || pathname === '/api/login') {
    return NextResponse.next();
  }

  const isApi = pathname.startsWith('/api/chat');

  // --- Origin チェック（API のみ）---
  if (isApi) {
    const origin = req.headers.get('origin');
    if (origin) {
      const allowed = `${req.nextUrl.protocol}//${req.nextUrl.host}`;
      if (origin !== allowed) {
        return NextResponse.json({ message: '別のサイトからの送信は受け付けません' }, { status: 403 });
      }
    }
  }

  // --- ログイン確認 ---
  const auth = getAuthConfig();
  if (!auth.ok) {
    // 本番で設定が足りないとき：API は理由を返し、画面はログイン画面で理由を見せます。
    if (isApi) return NextResponse.json({ message: missingMessage(auth.missing) }, { status: 500 });
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    return NextResponse.redirect(url);
  }
  const loggedIn = await isValidSession(req.cookies.get(SESSION_COOKIE)?.value, auth.secret);

  if (loggedIn) return NextResponse.next();

  if (isApi) {
    // API は画面に飛ばさず、401 と「ログインし直してください」の文を返します。
    return NextResponse.json({ message: SESSION_EXPIRED_TEXT }, { status: 401 });
  }

  // 画面はログイン画面へ飛ばします。
  const url = req.nextUrl.clone();
  url.pathname = '/login';
  return NextResponse.redirect(url);
}

// この関所を通る道を決めています。
// 「答えを止める」API（/api/chat/stop）も、ログインと送り元の確認を通す
export const config = {
  matcher: ['/', '/api/chat', '/api/chat/stop'],
};
