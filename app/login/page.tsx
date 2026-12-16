'use client';

import { useEffect, useState } from 'react';
import { Bot } from 'lucide-react';
import { CHAT_HISTORY } from '@/lib/config';

/** 通信できないときに出す文 */
const NETWORK_ERROR_TEXT =
  'ログインできませんでした（通信エラー）→ 電波の良い所でもう一度お試しください';

// 合言葉を入れてログインする画面です（7-3① と同じ作り。色はチャット画面に合わせた緑）。
// 合言葉が合えば、チャットの画面（/）へ進みます。
export default function LoginPage() {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // ログイン画面に来た＝ログインしていない（切れた）ので、スマホに残した会話を消す。
  // ログインしていない人に、前の会話を見せないため
  useEffect(() => {
    try {
      localStorage.removeItem(CHAT_HISTORY.STORAGE_KEY);
    } catch {
      // 保存場所が使えないブラウザでは、もともと何も残っていない
    }
  }, []);

  const submit = async () => {
    if (!password || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (res.status === 401) {
        setError('合言葉が違います');
        return;
      }
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.message === 'string' ? data.message : NETWORK_ERROR_TEXT);
        return;
      }
      // ログインできたらチャットの画面へ（Cookie を確実に使うため、ページごと開き直す）
      window.location.replace('/');
    } catch {
      setError(NETWORK_ERROR_TEXT);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center bg-gray-100 px-4">
      <div className="rounded-2xl bg-white p-6 shadow-sm">
        <h1 className="flex items-center gap-2 text-xl font-bold">
          <Bot className="size-6 text-emerald-600" aria-hidden />
          ゴミ分別ボット
        </h1>
        <p className="mt-1 text-sm text-gray-500">合言葉を入れてください。</p>

        {error && (
          <div
            role="alert"
            className="mt-4 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700"
          >
            {error}
          </div>
        )}

        <label htmlFor="password" className="mt-4 block text-sm font-medium">
          合言葉
        </label>
        <input
          id="password"
          type="password"
          value={password}
          autoComplete="current-password"
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) void submit();
          }}
          placeholder="合言葉"
          className="mt-1.5 h-11 w-full rounded-xl border border-gray-300 px-3 text-base outline-none focus:border-emerald-500"
        />

        <button
          type="button"
          disabled={!password || submitting}
          onClick={() => void submit()}
          className="mt-5 h-12 w-full rounded-xl bg-emerald-600 text-base font-bold text-white transition hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-gray-300"
        >
          {submitting ? '確認中…' : 'ログインする'}
        </button>
      </div>
    </main>
  );
}
