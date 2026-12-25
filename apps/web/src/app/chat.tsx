import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, type Session } from './api';
import { chatNotice, mergeMessages, messageLength, type ChatMessage } from './chat-messages';
import { singleFlight } from './single-flight';
import { useSnapshot } from './use-snapshot';

type ChatProps = {
  session: Session | null;
  onSignIn: () => void;
  incoming: ChatMessage[];
  cooldown: ReturnType<typeof useChatCooldown>;
};

const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

// The limit belongs to the sender and survives switching match tabs.
export function useChatCooldown(userId?: string) {
  const [limit, setLimit] = useState<{
    userId: string;
    until: number;
    seconds: number;
    // The whole wait, as it began: read out once (chatNotice), unlike the countdown.
    total: number;
  }>();
  useEffect(() => {
    if (!limit) return;
    const timer = setTimeout(() => {
      const seconds = Math.ceil((limit.until - Date.now()) / 1000);
      setLimit(seconds > 0 ? { ...limit, seconds } : undefined);
    }, 1000);
    return () => clearTimeout(timer);
  }, [limit]);
  const own = limit && limit.userId === userId ? limit : undefined;
  return {
    wait: own?.seconds ?? 0,
    waitTotal: own?.total ?? 0,
    start(seconds: number) {
      if (userId) setLimit({ userId, until: Date.now() + seconds * 1000, seconds, total: seconds });
    },
  };
}

export function Chat({ session, onSignIn, incoming, cooldown }: ChatProps) {
  const history = useSnapshot<{ messages: ChatMessage[] }>('/api/matches/demo/chat?limit=50');
  const [sent, setSent] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  // A double tap on Send posts one message: the second tap comes before `pending` re-renders.
  const [once] = useState(singleFlight);
  const [error, setError] = useState('');
  const { wait, waitTotal } = cooldown;
  const log = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const messages = useMemo(
    () => mergeMessages(history.data?.messages ?? [], [...incoming, ...sent]),
    [history.data, incoming, sent],
  );
  const count = messageLength(draft);
  const valid = count > 0 && count <= 280 && !draft.includes('\0');
  const notice = chatNotice({ wait, total: waitTotal, error, tooLong: count > 280 });
  // The history arrives in one piece (up to 50 messages): read out, it would drown everything
  // else. The log turns live only after the history is on screen, so only new messages are read.
  const settled = !history.loading;
  const [live, setLive] = useState(false);

  useEffect(() => {
    if (log.current && follow.current) log.current.scrollTop = log.current.scrollHeight;
  }, [messages]);

  useEffect(() => {
    // A timer, not a direct set: the attribute must change in a later render than the history.
    const timer = setTimeout(() => setLive(settled), 0);
    return () => clearTimeout(timer);
  }, [settled]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!session) return onSignIn();
    if (pending || wait || !valid) return;
    await once(() => post(session, draft.trim()));
  }

  async function post(session: Session, text: string) {
    setPending(true);
    setError('');
    try {
      const { message } = await api<{ message: ChatMessage }>('/api/matches/demo/chat', {
        token: session.token,
        body: { text },
      });
      follow.current = true;
      setSent((items) => mergeMessages(items, [message]));
      setDraft('');
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      if (err instanceof ApiError && err.status === 429) {
        cooldown.start(err.retryAfter ?? 10);
      } else if (err instanceof ApiError && err.status === 422 && err.code === 'MESSAGE_BLOCKED') {
        setError('Message blocked');
      } else {
        setError('Couldn’t send. Try again.');
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="chat-panel" aria-label="Fan chat">
      <div
        className="chat-log"
        ref={log}
        tabIndex={0}
        aria-label="Chat history"
        role="log"
        aria-live={live ? 'polite' : 'off'}
        aria-relevant="additions"
        onScroll={({ currentTarget: el }) => {
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
      >
        {history.failed ? (
          <div className="chat-state">
            <p role="alert">Couldn’t load chat history.</p>
            <button type="button" onClick={history.retry}>
              Retry
            </button>
          </div>
        ) : (
          !messages.length && (
            <p className="chat-state" role="status">
              {history.loading ? 'Loading messages…' : 'No messages yet. Start the conversation.'}
            </p>
          )
        )}
        <ol className="chat-list" aria-label="Chat messages">
          {messages.map(({ id, user, text, createdAt }) => {
            const own = user.id === session?.user.id;
            return (
              <li key={id} data-own={own}>
                <span className="chat-avatar" aria-hidden="true">
                  {Array.from(user.name)[0]?.toUpperCase()}
                </span>
                <div className="chat-body">
                  <div className="chat-meta">
                    <strong>{own ? 'You' : user.name}</strong>
                    <time dateTime={createdAt}>{time.format(new Date(createdAt))}</time>
                  </div>
                  <p>{text}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </div>
      <form className="chat-composer" onSubmit={send} aria-label="Send a message">
        <div className="composer-row">
          <textarea
            aria-label="Message"
            aria-describedby="chat-count chat-notice"
            aria-invalid={count > 280}
            placeholder="Write a message…"
            rows={1}
            readOnly={pending}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setError('');
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <button
            className="chat-send"
            type="submit"
            aria-haspopup={session ? undefined : 'dialog'}
            disabled={!!session && (!valid || pending || wait > 0)}
          >
            {!session ? 'Sign in' : pending ? 'Sending…' : 'Send'}
          </button>
        </div>
        <div className="composer-meta">
          <span id="chat-notice" className="composer-notice">
            <span aria-hidden="true">{notice.shown}</span>
            <span className="sr-only" role="status">
              {notice.spoken}
            </span>
          </span>
          <span id="chat-count" className="chat-count" data-over={count > 280}>
            {count}/280
          </span>
        </div>
      </form>
    </section>
  );
}
