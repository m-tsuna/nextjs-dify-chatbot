'use client';

import { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { Bot, Check, MessageSquarePlus, Send, Share2, Square } from 'lucide-react';
import { CHAT_HISTORY, INPUT_LIMITS, SHARE, STOP, TYPING } from '@/lib/config';
import { buildShareText } from '@/lib/shareText';
import { loadHistory, pickMessagesToSave, saveHistory } from '@/lib/chatHistory';
import { rehypeAnswerText } from '@/lib/answerText';

/** チャットの1件分のやりとり */
type ChatMessage = {
  /** bot または user。エラー文は bot 吹き出しの代わりに赤い文として出す */
  role: 'bot' | 'user';
  /** 表示する本文（bot は Markdown として表示する） */
  content: string;
  /** true のときは、まだ答えが途中（「・・・」のアニメーションを出す） */
  streaming?: boolean;
  /** true のときは、赤い文（エラー）として出す */
  isError?: boolean;
  /** true のときは、灰色の小さなお知らせとして出す（保存しない） */
  isNotice?: boolean;
  /** true のときは、答えの途中で「止める」を押した答え（「送る」ボタンを出さない） */
  stopped?: boolean;
};

/** 「新しい会話」を押す前の会話（「元に戻す」で戻すために取っておく） */
type UndoSnapshot = {
  messages: ChatMessage[];
  conversationId: string | null;
};

/** 通信エラーのときに画面に出す文 */
const NETWORK_ERROR_TEXT =
  '送れませんでした（通信エラー）→ 電波の良い所でもう一度送ってください';

/**
 * 画面にそのまま出してよいエラー（サーバーが返した日本語の文）。
 * これ以外のエラー（ブラウザの英語の「Failed to fetch」など）は、通信エラーの文に置き換える。
 */
class ShownError extends Error {}

/** ログインが切れたとき、ログイン画面へ移るまでの待ち時間（ミリ秒）。文を読めるように少し待つ */
const LOGIN_REDIRECT_DELAY_MS = 2500;

/** 開いた直後にボットが出すあいさつ */
const GREETING =
  'こんにちは！ごみの分け方をお答えします。捨てたい物の名前を入れてください（ひらがなでもOK）。';

/** あいさつの吹き出し（会話の先頭にいつも置く） */
const GREETING_MESSAGE: ChatMessage = { role: 'bot', content: GREETING };

/** 答えを送るときに出す文 */
const SHARE_TEXT = {
  COPIED: 'コピーしました → LINE などに貼り付けてください',
  SHARE_REFUSED: '共有の画面を開けませんでした',
  FAILED: '送れませんでした → 答えを長押ししてコピーしてください',
} as const;

/** 画面の下に少しのあいだ出すお知らせ。action があると、右にボタンを出す */
type Toast = {
  text: string;
  isError: boolean;
  action?: { label: string; onClick: () => void };
};

/** 答えの途中で止めたとき、止めたところまでの答えの後ろに付ける文 */
const STOPPED_SUFFIX = '（ここで止めました）';

/** 答えが出る前に止めたときに出すお知らせ */
const STOPPED_BEFORE_ANSWER_TEXT = '答えが出る前に止めました（質問を入力欄に戻しました）';

/** いま答えを待っている質問。「止める」で止めるための手がかり */
type ActiveRequest = {
  /** 送った時刻（すぐあとの「止める」は無視する） */
  startedAt: number;
  /** この質問の答えを止める */
  stop: () => void;
};

/** 保存した会話の続きが Dify で使えなかったときに出す文 */
const CONVERSATION_RESET_TEXT =
  '前の会話の続きは使えなくなったので、新しい会話で答えました';

export default function Home() {
  /** 会話の履歴 */
  const [messages, setMessages] = useState<ChatMessage[]>([GREETING_MESSAGE]);
  /** スマホに保存した会話を読み終えたら true（読む前に保存して、前の会話を消さないため） */
  const [historyLoaded, setHistoryLoaded] = useState(false);
  /** 「新しい会話」を押した直後だけ入る（「元に戻す」のため） */
  const [undo, setUndo] = useState<UndoSnapshot | null>(null);
  /** 画面の下に少しのあいだ出すお知らせ（「コピーしました」など） */
  const [toast, setToast] = useState<Toast | null>(null);
  /** 送ったばかりの答えの番号（ボタンを少しのあいだ「送りました ✓」にする） */
  const [sharedIndex, setSharedIndex] = useState<number | null>(null);
  /** いま答えを待っている質問（答えを待っていないときは null） */
  const activeRef = useRef<ActiveRequest | null>(null);
  /** 「止める」を押せるようになったら true（送ってすぐは押せない見た目にする） */
  const [stopArmed, setStopArmed] = useState(false);
  /**
   * 最後に「送る」を押した時刻。すぐあとに続けて押されたら無視する（二重に開かない）。
   * 「共有の画面を閉じるまで」にしないのは、iPhone では閉じ方によって閉じた知らせが来ず、
   * ずっと押せなくなることがあるため
   */
  const lastShareAtRef = useRef(0);
  /** 入力欄の中身 */
  const [input, setInput] = useState('');
  /** 答えを待っている間は true（送信ボタンを押せなくする） */
  const [sending, setSending] = useState(false);
  /** お試しモードの帯を出すかどうか */
  const [trialMode, setTrialMode] = useState(false);
  /** 会話をつなぐためのID（読み直すと null に戻る＝新しい会話になる） */
  const conversationIdRef = useRef<string | null>(null);
  /** 一番下へ自動でスクロールするための目印 */
  const scrollBottomRef = useRef<HTMLDivElement | null>(null);

  // 前後の空白を取った入力
  const trimmed = input.trim();
  // 空でも空白だけでも、200文字を超えても送れない
  const canSend =
    !sending &&
    trimmed.length >= INPUT_LIMITS.MIN_LENGTH &&
    trimmed.length <= INPUT_LIMITS.MAX_LENGTH;

  // 開いたとき、スマホに保存した会話を読み出して続きから使えるようにする
  useEffect(() => {
    const saved = loadHistory();
    if (saved) {
      setMessages([GREETING_MESSAGE, ...saved.messages]);
      conversationIdRef.current = saved.conversationId;
    }
    setHistoryLoaded(true);
  }, []);

  // 答えが出きるたびに（送っている途中は保存しない）、会話をスマホに保存する。
  // 「新しい会話」の「元に戻す」が出ている間も保存しない（その間に閉じても、前の会話が消えないように）。
  // 「元に戻す」が消えたら、もう一度ここが動いて保存する
  useEffect(() => {
    if (!historyLoaded || sending || undo) return;
    saveHistory(pickMessagesToSave(messages), conversationIdRef.current);
  }, [messages, sending, historyLoaded, undo]);

  // 「元に戻す」は決めた時間だけ出して、消す
  useEffect(() => {
    if (!undo) return;
    const timer = setTimeout(() => setUndo(null), CHAT_HISTORY.UNDO_MS);
    return () => clearTimeout(timer);
  }, [undo]);

  // お知らせは決めた時間だけ出して、消す
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(
      () => setToast(null),
      toast.isError || toast.action ? SHARE.ERROR_TOAST_MS : SHARE.TOAST_MS
    );
    return () => clearTimeout(timer);
  }, [toast]);

  // 「送りました ✓」は決めた時間だけ出して、元の「送る」に戻す
  useEffect(() => {
    if (sharedIndex === null) return;
    const timer = setTimeout(() => setSharedIndex(null), SHARE.DONE_MS);
    return () => clearTimeout(timer);
  }, [sharedIndex]);

  /** その答えの前にある自分の質問を探す（間のお知らせは飛ばす） */
  const questionBefore = (index: number): string | null => {
    for (let i = index - 1; i >= 0; i--) {
      if (messages[i].role === 'user') return messages[i].content;
      if (!messages[i].isNotice) return null;
    }
    return null;
  };

  /**
   * 答えを家族に送る。スマホの共有の画面（LINE などを選ぶ画面）を開く。
   * 共有の画面が使えないブラウザでは、文をコピーする。
   */
  const shareAnswer = async (index: number) => {
    // 押した直後に続けて押されたら、何もしない
    const now = Date.now();
    if (now - lastShareAtRef.current < SHARE.TAP_GUARD_MS) return;
    lastShareAtRef.current = now;
    const text = buildShareText(questionBefore(index), messages[index].content);
    /**
     * コピーする。iPhone の Safari は、押した直後でないとコピーさせないので、
     * 必ずボタンを押したその場で呼ぶ（ほかの処理を待ったあとに呼ばない）
     */
    const copy = async () => {
      try {
        await navigator.clipboard.writeText(text);
        setSharedIndex(index);
        setToast({ text: SHARE_TEXT.COPIED, isError: false });
      } catch {
        setToast({ text: SHARE_TEXT.FAILED, isError: true });
      }
    };
    // 共有の画面が無いブラウザでは、その場でコピーする
    if (typeof navigator.share !== 'function') {
      await copy();
      return;
    }
    // iPhone の Safari は、押した直後でないと共有の画面を開かせないので、待たずにすぐ呼ぶ
    try {
      await navigator.share({ text });
      setSharedIndex(index);
    } catch (error) {
      // 共有の画面で「キャンセル」したときは、何も出さない
      if ((error as { name?: unknown } | null)?.name === 'AbortError') return;
      // それ以外（アプリの中のブラウザで断られたなど、理由は何でも）は、「コピーする」ボタンを出す。
      // もう一度押してもらえば、その場でコピーできる（iPhone は押した直後でないとコピーさせないため）
      setToast({
        text: SHARE_TEXT.SHARE_REFUSED,
        isError: false,
        action: {
          label: 'コピーする',
          onClick: () => {
            setToast(null);
            copy();
          },
        },
      });
    }
  };

  /** 会話を消して、あいさつだけにする（しばらく「元に戻す」で戻せる） */
  const startNewConversation = () => {
    if (sending) return;
    setUndo({ messages, conversationId: conversationIdRef.current });
    conversationIdRef.current = null;
    setMessages([GREETING_MESSAGE]);
  };

  /** 「新しい会話」を取り消して、前の会話に戻す */
  const undoNewConversation = () => {
    if (!undo) return;
    conversationIdRef.current = undo.conversationId;
    setMessages(undo.messages);
    setUndo(null);
  };

  // 新しい吹き出しが見えるように、常に一番下までスクロールする
  useEffect(() => {
    scrollBottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  /**
   * チャットを送信する。エラーのときは質問を入力欄に戻す。
   */
  const sendMessage = async () => {
    if (!canSend) return;

    const query = trimmed;
    setInput('');
    setSending(true);
    // 新しく質問したら、「新しい会話」の取り消しはもうできない
    setUndo(null);

    // --- 「止める」の準備（この質問だけの変数にする。止めたあとに次の質問を送っても混ざらない）---
    // 通信を止めるスイッチ
    const controller = new AbortController();
    // 「止める」が押されたら true
    let stopped = false;
    // いま答えを作っている Dify の仕事の番号（送り直すと変わる）
    let taskId: string | null = null;
    // 「止めて」と頼んだ番号（同じ番号で2回頼まない）
    const stopSentFor = new Set<string>();
    // 止めたあと、裏で読むのを打ち切るタイマー
    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    /** Dify に「この番号の答えを作るのを止めて」と頼む（結果は待たない） */
    const requestStop = (id: string) => {
      if (stopSentFor.has(id)) return;
      stopSentFor.add(id);
      fetch('/api/chat/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ task_id: id }),
        keepalive: true, // すぐページを閉じても、この知らせは送りきる
      }).catch(() => {
        // 頼めなくても画面ではもう止まっているので、知らせない
      });
    };

    // 自分の吹き出しと、 bot の「待ち状態」の吹き出しを追加する
    setMessages((prev) => [
      ...prev,
      { role: 'user', content: query },
      { role: 'bot', content: '', streaming: true },
    ]);

    // 届いたけれど、まだ画面に出していない文字（少しずつ出すためにためておく）
    let pending = '';
    let typingTimer: ReturnType<typeof setInterval> | undefined;
    // 答えの文字を1つでも画面に出したか（止めたときに、どちらの止め方にするかを決める）
    let shownAny = false;

    /**
     * 「止める」が押されたあとの片付け。
     * - 答えの文字が1つでも届いていたら：届いた文字を全部出してから「（ここで止めました）」を付けて確定する
     *   （まだ出していない文字も捨てない。Dify が覚えている答えと、画面の答えをなるべくそろえるため）
     * - 1つも届いていなければ：質問と「・・・」の吹き出しを消し、お知らせを出して、質問を入力欄に戻す（打ち間違いをすぐ直せる）。
     *   新しい会話なら、会話の番号は答えの文字と一緒に届くので、番号も進んでいない（次の質問は新しい会話になる）。
     *   ただし続きの会話では、Dify は質問を受け取った時点で記録するので、画面から消しても Dify の会話には残る
     *   （次の答えが、消した質問を前提にすることがある。アプリからは消せない）
     */
    const finishStopped = () => {
      clearInterval(typingTimer);
      const rest = pending;
      pending = '';
      if (shownAny || rest) {
        setMessages((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last && last.role === 'bot' && last.streaming) {
            next[next.length - 1] = {
              role: 'bot',
              content: `${last.content}${rest}\n\n${STOPPED_SUFFIX}`,
              stopped: true,
            };
          }
          return next;
        });
        return;
      }
      setMessages((prev) => {
        // 「・・・」の吹き出しが無ければ（エラーの文に変わったあとなど）、何もしない
        if (!prev.length || !prev[prev.length - 1].streaming) return prev;
        const next = [...prev];
        // 「・・・」の吹き出しを消す
        next.pop();
        // その前のお知らせ（前の会話が使えなかった、など）と、送った質問を消す
        while (next.length && next[next.length - 1].isNotice) next.pop();
        if (next.length && next[next.length - 1].role === 'user') next.pop();
        return [...next, { role: 'bot', content: STOPPED_BEFORE_ANSWER_TEXT, isNotice: true }];
      });
      setInput(query);
    };

    /**
     * 「止める」が押されたとき。
     * 画面はすぐ止めて、次の質問を送れるようにする。通信は切らずに裏で読み続け、
     * 仕事の番号（task_id）が届いたらその場で Dify に「止めて」と頼む
     * （「・・・」の間や、混み合って送り直す間に止めても、Dify が答えを作り続けないように）
     */
    const handle: ActiveRequest = {
      startedAt: Date.now(),
      stop: () => {
        if (stopped) return;
        stopped = true;
        finishStopped();
        if (taskId) requestStop(taskId);
        if (activeRef.current === handle) {
          activeRef.current = null;
          setSending(false);
        }
        // 長くかかるときは、裏で読むのを打ち切る
        drainTimer = setTimeout(() => controller.abort(), STOP.DRAIN_MS);
      },
    };
    activeRef.current = handle;
    // 送ってすぐは「止める」を灰色にしておき、少したってから押せるようにする（2回押しで止めないため）
    setStopArmed(false);
    const armTimer = setTimeout(() => {
      if (activeRef.current === handle) setStopArmed(true);
    }, STOP.TAP_GUARD_MS);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query,
          conversation_id: conversationIdRef.current,
        }),
        signal: controller.signal, // 「止める」で通信を止められるように
      });

      // 200 以外は、画面に出す文を取り出してエラー表示にする
      if (!response.ok) {
        // ログインが切れた（401）ときは、文を見せてからログイン画面へ移る
        if (response.status === 401) {
          setTimeout(() => window.location.assign('/login'), LOGIN_REDIRECT_DELAY_MS);
        }
        const data = await response.json().catch(() => null);
        throw new ShownError(
          data && typeof data.message === 'string'
            ? data.message
            : NETWORK_ERROR_TEXT
        );
      }

      // 最初の返事のヘッダーで、お試しモードかどうかを調べる
      if (response.headers.get('x-chat-mode') === 'trial') {
        setTrialMode(true);
      }

      // 保存していた会話の続きが使えなかったときは、答えの前に一言出す（止めたあとは出さない）
      if (!stopped && response.headers.get('x-conversation-reset') === '1') {
        setMessages((prev) => [
          ...prev.slice(0, -1),
          { role: 'bot', content: CONVERSATION_RESET_TEXT, isNotice: true },
          ...prev.slice(-1),
        ]);
      }

      // SSE（1行ずつ "data: {JSON}" が届く形）を読む
      const reader = response.body?.getReader();
      if (!reader) throw new ShownError(NETWORK_ERROR_TEXT);

      const decoder = new TextDecoder();
      let buffer = '';
      // 答えの文字が届いたか・エラーが届いたか（最後に「空のまま終わった」かを見るため）
      let receivedText = false;
      let receivedError = false;

      // ためた文字を、決まった間隔で少しずつ吹き出しに足していく
      typingTimer = setInterval(() => {
        if (!pending) return;
        const size = Math.max(TYPING.MIN_CHARS, Math.ceil(pending.length / TYPING.CATCH_UP_STEPS));
        const piece = pending.slice(0, size);
        pending = pending.slice(size);
        shownAny = true;
        setMessages((prev) => {
          const next = [...prev];
          const last = next[next.length - 1];
          if (last && last.role === 'bot' && last.streaming) {
            next[next.length - 1] = { ...last, content: last.content + piece };
          }
          return next;
        });
      }, TYPING.INTERVAL_MS);

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        // 空行で区切られた1件分ずつに分けて処理する
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';

        for (const part of parts) {
          // "data: " で始まる行だけを取り出す
          const line = part
            .split('\n')
            .find((l) => l.startsWith('data: '));
          if (!line) continue;

          let data: {
            event: string;
            answer?: string;
            conversation_id?: string;
            message?: string;
            task_id?: string;
          };
          try {
            data = JSON.parse(line.slice(6));
          } catch {
            continue; // 読めない行は飛ばす
          }

          if (data.event === 'task') {
            // 答えを作る仕事の番号。止めたあとに届いたら、すぐ「止めて」と頼む
            if (data.task_id) {
              taskId = data.task_id;
              if (stopped) requestStop(data.task_id);
            }
          } else if (stopped) {
            // 止めたあとは、答えの文字・会話ID・エラーを画面に使わない（番号だけ見る）
            continue;
          } else if (data.event === 'message') {
            // 届いた文字を吹き出しに足していく。会話IDも覚える
            if (data.conversation_id) {
              conversationIdRef.current = data.conversation_id;
            }
            if (data.answer) receivedText = true;
            // すぐには出さず、ためておく（上のタイマーが少しずつ出す）
            pending += data.answer ?? '';
          } else if (data.event === 'error') {
            // エラーは bot 吹き出しの代わりに赤い文で出す（まだ出していない文字は捨てる）
            pending = '';
            setMessages((prev) => {
              const next = [...prev];
              const last = next[next.length - 1];
              if (last && last.role === 'bot' && last.streaming) {
                next[next.length - 1] = {
                  role: 'bot',
                  content: data.message ?? NETWORK_ERROR_TEXT,
                  isError: true,
                };
              }
              return next;
            });
            receivedError = true;
            // 送った質問を入力欄に戻す（打ち直さなくてよい）
            setInput(query);
          }
        }
      }

      // 届いた文字を全部出し終わるまで待ってから、吹き出しを確定させる（message_end の後）
      while (pending && !stopped) {
        await new Promise((resolve) => setTimeout(resolve, TYPING.INTERVAL_MS));
      }
      clearInterval(typingTimer);
      // 止めたときの片付けは、押したときに済んでいる
      if (stopped) return;

      // 最後まで読んでも待ち状態が残っている場合は、ここで解除する。
      // 答えが1文字も届いていなければ、通信エラーとして質問を入力欄に戻す
      const emptyAnswer = !receivedText && !receivedError;
      setMessages((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last && last.role === 'bot' && last.streaming) {
          next[next.length - 1] = emptyAnswer
            ? { role: 'bot', content: NETWORK_ERROR_TEXT, isError: true }
            : { ...last, streaming: false };
        }
        return next;
      });
      if (emptyAnswer) setInput(query);
    } catch (error) {
      // 止めたあとの通信の失敗・打ち切りは、エラーにしない（片付けは押したときに済んでいる）
      if (stopped) return;
      // 失敗：待ち状態の吹き出しを、赤い文（エラー）に置き換える
      const text =
        error instanceof ShownError && error.message ? error.message : NETWORK_ERROR_TEXT;
      setMessages((prev) => {
        const next = [...prev];
        const last = next[next.length - 1];
        if (last && last.role === 'bot' && last.streaming) {
          next[next.length - 1] = {
            role: 'bot',
            content: text,
            isError: true,
          };
        }
        return next;
      });
      // 送った質問を入力欄に戻す
      setInput(query);
    } finally {
      clearInterval(typingTimer);
      clearTimeout(drainTimer);
      clearTimeout(armTimer);
      // 止めたあとに次の質問を送っていたら、そちらの状態は触らない
      if (activeRef.current === handle) {
        activeRef.current = null;
        setSending(false);
      }
    }
  };

  /**
   * 「■ 止める」を押したとき。送った直後（STOP.TAP_GUARD_MS 以内）は、送信ボタンの2回押しとみなして無視する。
   * 画面の片付けと Dify への「止めて」は、sendMessage の中の handle.stop が行う。
   */
  const stopAnswer = () => {
    const active = activeRef.current;
    if (!active) return;
    if (Date.now() - active.startedAt < STOP.TAP_GUARD_MS) return;
    active.stop();
  };

  /**
   * PC では Enter で送信・Shift+Enter で改行。
   * スマホのキーボードの改行キー（Enter として届く）でも送信する。
   */
  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  };

  return (
    <div className="flex h-dvh flex-col bg-gray-100">
      {/* 上に固定のヘッダー */}
      <header className="shrink-0 border-b bg-white px-4 py-3 shadow-sm">
        <div className="flex min-h-11 items-center justify-between gap-2">
          <h1 className="flex items-center gap-2 text-lg font-bold">
            <Bot className="size-5 text-emerald-600" aria-hidden />
            ゴミ分別ボット
          </h1>
          {/* 会話があるときだけ出す（あいさつだけのときは使わないので出さない） */}
          {messages.length > 1 && (
            <button
              type="button"
              onClick={startNewConversation}
              disabled={sending}
              className="flex min-h-11 items-center gap-1 rounded-full border border-gray-300 px-3 text-sm text-gray-700 transition disabled:cursor-not-allowed disabled:opacity-40 hover:not-disabled:bg-gray-50 active:not-disabled:scale-95 active:not-disabled:bg-gray-100"
            >
              <MessageSquarePlus className="size-4" aria-hidden />
              新しい会話
            </button>
          )}
        </div>
        {/* お試しモードの帯（API の返事の mode が trial のときだけ出す） */}
        {trialMode && (
          <p className="mt-2 rounded-full bg-emerald-50 px-3 py-1 text-xs text-emerald-700">
            お試しモード（決まった答えを返します）
          </p>
        )}
      </header>

      {/* 会話の部分。ここだけスクロールする */}
      <main className="flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex max-w-md flex-col gap-3">
          {messages.map((msg, i) =>
            msg.isNotice ? (
              <p key={i} className="text-center text-xs text-gray-500">
                {msg.content}
              </p>
            ) : msg.role === 'bot' ? (
              <BotMessage
                key={i}
                message={msg}
                // 送れるのは、出きった答えだけ（あいさつ・答えの途中・エラーには出さない）
                // 送れるのは、出きった答えだけ（途中で止めた答えも送らない）
                canShare={
                  i > 0 && !msg.streaming && !msg.isError && !msg.stopped && msg.content !== ''
                }
                shared={sharedIndex === i}
                onShare={() => shareAnswer(i)}
              />
            ) : (
              <UserMessage key={i} message={msg} />
            )
          )}
          {/* 一番下へ自動でスクロールするための目印 */}
          <div ref={scrollBottomRef} />
        </div>
      </main>

      {/* 下に固定の入力欄 */}
      <footer className="shrink-0 border-t bg-white px-3 py-2">
        {/* 「コピーしました」などのお知らせ */}
        {toast && (
          <div
            role="status"
            className={`mx-auto mb-2 flex max-w-md items-center justify-between gap-2 rounded-xl px-4 py-2.5 text-sm ${
              toast.isError ? 'bg-red-50 text-red-700' : 'bg-gray-800 text-white'
            }`}
          >
            <span>{toast.text}</span>
            {toast.action && (
              <button
                type="button"
                onClick={toast.action.onClick}
                className="min-h-11 shrink-0 px-2 font-bold text-emerald-300 active:scale-95"
              >
                {toast.action.label}
              </button>
            )}
          </div>
        )}
        {/* 「新しい会話」を押した直後だけ出す */}
        {undo && (
          <div
            role="status"
            className="mx-auto mb-2 flex max-w-md items-center justify-between rounded-xl bg-gray-800 px-4 py-2 text-sm text-white"
          >
            <span>会話を消しました</span>
            <button
              type="button"
              onClick={undoNewConversation}
              className="min-h-11 px-2 font-bold text-emerald-300 active:scale-95"
            >
              元に戻す
            </button>
          </div>
        )}
        <div className="mx-auto flex max-w-md items-end gap-2">
          <textarea
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="品目名を入力（例：スプレー缶）"
            rows={1}
            maxLength={300}
            inputMode="text"
            className="min-h-11 flex-1 resize-none rounded-xl border border-gray-300 px-3 py-2.5 text-base leading-6 outline-none placeholder:text-gray-400 focus:border-emerald-500"
          />
          {/* 答えを待っている間・出ている間は「■ 止める」、それ以外は送信ボタン */}
          {sending ? (
            <button
              type="button"
              onClick={stopAnswer}
              disabled={!stopArmed}
              aria-label="止める"
              className="flex h-11 shrink-0 items-center justify-center gap-1 rounded-full bg-gray-800 px-3 text-sm font-bold text-white transition disabled:cursor-not-allowed disabled:bg-gray-300 hover:not-disabled:bg-gray-700 active:not-disabled:scale-95 active:not-disabled:bg-red-600"
            >
              <Square className="size-4 fill-current" aria-hidden />
              止める
            </button>
          ) : (
            <button
              type="button"
              onClick={sendMessage}
              disabled={!canSend}
              aria-label="送信"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white transition disabled:cursor-not-allowed disabled:bg-gray-300 hover:not-disabled:bg-emerald-700 active:not-disabled:scale-95"
            >
              <Send className="size-5" aria-hidden />
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}

/**
 * ボットの吹き出し（左側・白い吹き出し・ロボットのアイコン）。
 * 答えは Markdown として表示する（HTML は表示しない）。
 * 答えを待っている間は「・・・」が動くアニメーションを出す。
 */
function BotMessage({
  message,
  canShare = false,
  shared = false,
  onShare,
}: {
  message: ChatMessage;
  /** 「送る」ボタンを出すか */
  canShare?: boolean;
  /** 送ったばかりか（ボタンを「送りました ✓」にする） */
  shared?: boolean;
  /** 「送る」を押したとき */
  onShare?: () => void;
}) {
  if (message.isError) {
    return (
      <div className="flex items-start gap-2">
        <BotAvatar />
        <p className="mt-1 rounded-xl bg-white px-3 py-2 text-sm text-red-600 shadow-sm">
          {message.content}
        </p>
      </div>
    );
  }

  return (
    <div className="flex items-start gap-2">
      <BotAvatar />
      <div className="flex min-w-0 max-w-[80%] flex-col items-start gap-1">
        {/* min-w-0 と overflow-wrap:anywhere で、長い URL も吹き出しの中で折り返す */}
        <div className="min-w-0 max-w-full rounded-2xl rounded-tl-sm bg-white px-4 py-2.5 text-sm leading-6 shadow-sm [overflow-wrap:anywhere] [&_a]:text-emerald-700 [&_a]:underline [&_strong]:font-bold [&_ul]:list-disc [&_ul]:pl-5">
          {message.streaming && message.content === '' ? (
            <TypingDots />
          ) : (
            <ReactMarkdown
              /* HTML は表示しない（react-markdown の標準の安全な動作を使う） */
              disallowedElements={['script', 'style']}
              /* 【分別区分】・日本語で崩れやすい **太字**・URL のリンクを整える（lib/answerText.ts） */
              rehypePlugins={[rehypeAnswerText]}
              components={{
                /* 余計なHTML属性を付けないようにする */
                a: ({ node, ...props }) => (
                  <a {...props} target="_blank" rel="noopener noreferrer" />
                ),
              }}
            >
              {message.content}
            </ReactMarkdown>
          )}
        </div>
        {/* 答えを家族に送るボタン。押した瞬間に色が変わり、送ったら少しのあいだ「送りました ✓」 */}
        {canShare && (
          <button
            type="button"
            onClick={onShare}
            className={`flex min-h-11 items-center gap-1 rounded-full px-3 text-sm transition active:scale-95 active:bg-emerald-100 ${
              shared ? 'text-emerald-700' : 'text-gray-500 hover:bg-white'
            }`}
          >
            {shared ? (
              <>
                <Check className="size-4" aria-hidden />
                送りました
              </>
            ) : (
              <>
                <Share2 className="size-4" aria-hidden />
                送る
              </>
            )}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * 自分の吹き出し（右側・緑）。
 */
function UserMessage({ message }: { message: ChatMessage }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-emerald-600 px-4 py-2.5 text-sm leading-6 text-white shadow-sm">
        {message.content}
      </div>
    </div>
  );
}

function BotAvatar() {
  return (
    <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700 shadow-sm">
      <Bot className="size-5" aria-hidden />
    </div>
  );
}

/** 「・・・」が動くアニメーション（答えの最初の文字が届くまで出す） */
function TypingDots() {
  return (
    <span className="inline-flex gap-1" aria-label="入力中">
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className="size-2 animate-pulse rounded-full bg-gray-400"
          style={{ animationDelay: `${i * 150}ms` }}
        />
      ))}
    </span>
  );
}
