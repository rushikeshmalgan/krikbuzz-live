import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Session } from './api';
import { askNotice, askQuestion, questionLength, QUESTION_MAX } from './ask-client';
import { singleFlight } from './single-flight';
import { useVoiceSupported, VoiceButton } from './voice-button';

type Exchange = { id: number; userId: string; question: string; answer: string; askedAt: number };

// Questions a fan can tap. The server works out score and target questions from the match data;
// open ones (who has bowled best, how the last over went) go to the grounded AI.
const SUGGESTIONS = [
  'What’s the score?',
  'How many do they need?',
  'Who has bowled best?',
  'How did the last over go?',
];

const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

// The Ask state lives above the tabs (page.tsx), so the answers and a rate-limit wait survive
// switching tabs. Both belong to the fan who asked: another sign-in sees neither.
export function useAsk(session: Session | null) {
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState<{
    userId: string;
    until: number;
    seconds: number;
    // The whole wait, as it began: read out once (askNotice), unlike the countdown.
    total: number;
  }>();
  // A double tap asks once: the second tap comes before `pending` re-renders.
  const [once] = useState(singleFlight);
  const nextId = useRef(1);
  const userId = session?.user.id;

  useEffect(() => {
    if (!limit) return;
    const timer = setTimeout(() => {
      const seconds = Math.ceil((limit.until - Date.now()) / 1000);
      setLimit(seconds > 0 ? { ...limit, seconds } : undefined);
    }, 1000);
    return () => clearTimeout(timer);
  }, [limit]);

  const own = limit && limit.userId === userId ? limit : undefined;
  const wait = own?.seconds ?? 0;

  // True when an answer came back, so the caller can clear the box.
  async function ask(question: string): Promise<boolean> {
    const text = question.trim();
    const length = questionLength(text);
    if (!session || pending || wait > 0 || length === 0 || length > QUESTION_MAX) return false;
    let answered = false;
    await once(async () => {
      setPending(true);
      setError('');
      const outcome = await askQuestion(session, text);
      setPending(false);
      if (outcome.kind === 'answer') {
        const exchange = {
          id: nextId.current++,
          userId: session.user.id,
          question: text,
          answer: outcome.answer,
          askedAt: Date.now(),
        };
        // Newest first; a short history is enough for a match centre.
        setExchanges((list) => [exchange, ...list].slice(0, 20));
        answered = true;
      } else if (outcome.kind === 'wait') {
        const until = Date.now() + outcome.seconds * 1000;
        setLimit({
          userId: session.user.id,
          until,
          seconds: outcome.seconds,
          total: outcome.seconds,
        });
      } else if (outcome.kind === 'error') {
        setError(outcome.message);
      }
      // 'signed-out': api() has told the account, which shows Sign in again.
    });
    return answered;
  }

  return {
    exchanges: exchanges.filter((exchange) => exchange.userId === userId),
    pending,
    error,
    wait,
    waitTotal: own?.total ?? 0,
    ask,
    clearError: () => setError(''),
  };
}

type AskProps = {
  session: Session | null;
  onSignIn: () => void;
  state: ReturnType<typeof useAsk>;
};

export function Ask({ session, onSignIn, state }: AskProps) {
  const [draft, setDraft] = useState('');
  // Why voice input stopped early (microphone blocked, nothing heard), until the fan acts.
  const [voiceProblem, setVoiceProblem] = useState('');
  const voice = useVoiceSupported();
  const box = useRef<HTMLTextAreaElement>(null);
  const { exchanges, pending, error, wait, waitTotal } = state;
  const count = questionLength(draft);
  const tooLong = count > QUESTION_MAX;
  const busy = pending || wait > 0;
  // One short status line: what is happening now, or why nothing can happen yet.
  const notice = askNotice({
    pending,
    wait,
    total: waitTotal,
    error: error || voiceProblem,
    tooLong,
  });

  async function submit(question: string) {
    if (!session) return onSignIn();
    setVoiceProblem('');
    if (await state.ask(question)) setDraft('');
    box.current?.focus();
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void submit(draft);
  }

  return (
    <section className="ask-panel" aria-label="Ask the match">
      <p className="ask-intro">
        Answers come only from this match’s data: the score, the balls bowled and the players’
        figures. No predictions.
        {voice &&
          ' The microphone uses your browser’s speech recognition (Chrome and Edge send the audio to their own speech service); you can check the words before you ask.'}
      </p>
      <form className="chat-composer ask-composer" onSubmit={onSubmit} aria-label="Ask a question">
        <label htmlFor="ask-question" className="ask-label">
          Your question
        </label>
        <div className="composer-row">
          <textarea
            id="ask-question"
            ref={box}
            aria-describedby="ask-count ask-notice"
            aria-invalid={tooLong}
            placeholder="e.g. Who has bowled best?"
            rows={2}
            readOnly={pending}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              state.clearError();
              setVoiceProblem('');
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          {session && (
            <VoiceButton
              disabled={busy}
              onText={(text, final) => {
                setDraft(text);
                state.clearError();
                // Back to the box, where Enter asks and the words can be corrected first.
                if (final) box.current?.focus();
              }}
              onProblem={setVoiceProblem}
            />
          )}
          <button
            className="chat-send"
            type="submit"
            aria-haspopup={session ? undefined : 'dialog'}
            disabled={!!session && (count === 0 || tooLong || busy)}
          >
            {!session ? 'Sign in' : pending ? 'Asking…' : 'Ask'}
          </button>
        </div>
        <div className="composer-meta">
          <span id="ask-notice" className="composer-notice">
            <span aria-hidden="true">{notice.shown}</span>
            <span className="sr-only" role="status">
              {notice.spoken}
            </span>
          </span>
          <span id="ask-count" className="chat-count" data-over={tooLong}>
            {count}/{QUESTION_MAX}
          </span>
        </div>
      </form>
      <div className="ask-suggestions" role="group" aria-label="Suggested questions">
        {SUGGESTIONS.map((question) => (
          <button
            key={question}
            type="button"
            className="ask-chip"
            aria-haspopup={session ? undefined : 'dialog'}
            disabled={!!session && busy}
            onClick={() => void submit(question)}
          >
            {question}
          </button>
        ))}
      </div>
      {/* A log: each new answer is read out once when it arrives, nothing else. */}
      <div className="ask-answers" role="log" aria-label="Answers">
        {exchanges.length === 0 ? (
          <p className="chat-state">
            {session ? 'Your answers will appear here.' : 'Sign in to ask about the match.'}
          </p>
        ) : (
          <ol className="ask-list">
            {exchanges.map(({ id, question, answer, askedAt }) => (
              <li key={id} className="ask-card">
                <p className="ask-question">
                  <span className="sr-only">You asked: </span>
                  {question}
                </p>
                <p className="ask-answer">
                  <span className="sr-only">Answer: </span>
                  {answer}
                </p>
                <time dateTime={new Date(askedAt).toISOString()}>{time.format(askedAt)}</time>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}
