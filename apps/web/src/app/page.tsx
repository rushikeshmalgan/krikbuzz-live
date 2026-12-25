'use client';

import { useEffect, useState } from 'react';
import { useAccount } from './account';
import { isAdmin } from './admin';
import { AdminBar } from './admin-bar';
import { Ask, useAsk } from './ask';
import { AuthSheet } from './auth-sheet';
import { breakNotice } from './break-notice';
import { Chat, useChatCooldown } from './chat';
import { initialFeed, reconnecting, subscribe } from './feed';
import { Brand, TabIcon, TeamFlag } from './icons';
import {
  type Ball,
  type Match,
  chase,
  deliveryLabel,
  deliveryWords,
  highlight,
  latestAnnouncement,
  thisOver,
} from './match';
import { usePickHistory } from './pick-history';
import { Predict } from './predict';
import { Stadium } from './stadium';

const tabs = ['Live', 'Predict', 'Chat', 'Ask'] as const;
type Tab = (typeof tabs)[number];

// The time, once a second while `active` (a break's countdown); null until the first tick.
function useNow(active: boolean) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    if (!active) return;
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [active]);
  return active ? now : null;
}

function ThemeToggle() {
  function toggle() {
    const root = document.documentElement;
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark';
    root.dataset.theme = next;
    try {
      localStorage.setItem('krikbuzz.theme', next);
    } catch {
      // The selection still applies to this page.
    }
  }

  return (
    <button type="button" className="theme-toggle" onClick={toggle}>
      <span className="to-dark" title="Switch to dark mode">
        <span className="sr-only">Switch to dark mode</span>
        <svg aria-hidden="true" viewBox="0 0 24 24">
          <path d="M20.9 13.3A9 9 0 0 1 10.7 3.1a9 9 0 1 0 10.2 10.2Z" />
        </svg>
      </span>
      <span className="to-light" title="Switch to light mode">
        <span className="sr-only">Switch to light mode</span>
        <svg aria-hidden="true" viewBox="0 0 24 24">
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.4 1.4m11.2 11.2L19 19M5 19l1.4-1.4M17.6 6.4 19 5" />
        </svg>
      </span>
    </button>
  );
}

function Score({ match, balls, compact }: { match: Match; balls: Ball[]; compact: boolean }) {
  const last = balls.at(-1);
  if (!last) return <p className="waiting">Waiting for the first ball</p>;

  // The summary describes the next delivery. Keep the team and score together
  // on the last ball of an innings, until the new side actually bats.
  const [team, opponent] =
    last.innings === 1 ? [match.teamA, match.teamB] : [match.teamB, match.teamA];
  const { runs, wickets, overs, runRate } = last.score;
  const target = chase(balls);

  return (
    <section className={compact ? 'scorebar' : 'scoreboard'} aria-label="Score">
      {!compact && <Stadium />}
      <div className="team">
        <TeamFlag name={team} />
        {compact ? (
          // aria-label is ignored on a plain span: the full name is read instead of "IND".
          <>
            <span aria-hidden="true">{team.slice(0, 3).toUpperCase()}</span>
            <span className="sr-only">{team}</span>
          </>
        ) : (
          <>
            {team} <span>vs {opponent}</span>
          </>
        )}
      </div>
      {/* Not a live region: the score changes every ball, so it is read on request; the
          Announcer reads wickets and the end of each over. "27 for 2", not "27 slash 2". */}
      <div className="figures">
        <strong>
          <span aria-hidden="true">
            {runs}/{wickets}
          </span>
          <span className="sr-only">
            {runs} for {wickets}
          </span>
        </strong>
        <span className="overs">
          <b>{overs}</b> <span aria-hidden="true">ov</span>
          <span className="sr-only">overs</span>
        </span>
      </div>
      {target && (
        <p className="chase">
          {!compact && 'Need '}
          <b>{target.needed}</b> off <b>{target.remaining}</b>
          {!compact && (target.remaining === 1 ? ' ball' : ' balls')}
        </p>
      )}
      {!compact && (
        <div className="rates">
          <span>
            Run rate <b>{runRate?.toFixed(2) ?? '–'}</b>
          </span>
          {target && (
            <span>
              Required rate <b>{target.requiredRate.toFixed(2)}</b>
            </span>
          )}
        </div>
      )}
    </section>
  );
}

function Over({ balls }: { balls: Ball[] }) {
  const { deliveries, empty, runs } = thisOver(balls);
  return (
    <section className="over" aria-labelledby="over-title">
      <div className="over-heading">
        <h2 id="over-title">This over</h2>
        <span>
          <b>{runs}</b> {runs === 1 ? 'run' : 'runs'}
        </span>
      </div>
      <ol className="strip">
        {deliveries.map((ball) => (
          <li
            key={ball.seq}
            data-event={highlight(ball)}
            data-extra={ball.extraType}
            data-legal={ball.legal}
          >
            <span aria-hidden="true">{deliveryLabel(ball)}</span>
            <span className="sr-only">{deliveryWords(ball)}</span>
          </li>
        ))}
        {Array.from({ length: empty }, (_, i) => (
          <li key={`empty-${i}`} className="unbowled" aria-hidden="true" />
        ))}
      </ol>
    </section>
  );
}

// The Live panel's one live region. A ball comes every 2.5 s, so screen readers hear only the
// moments that matter: a wicket, the end of an over, all out, a won chase (latestAnnouncement).
// Balls bowled before the panel opened are never read out.
function Announcer({ match, balls }: { match: Match; balls: Ball[] }) {
  const [openedAfter] = useState(() => balls.at(-1)?.seq ?? 0);
  return (
    <p className="sr-only" role="status">
      {latestAnnouncement(balls, match, openedAfter)}
    </p>
  );
}

function Commentary({ balls }: { balls: Ball[] }) {
  return (
    <section className="commentary" aria-labelledby="commentary-title">
      <h2 id="commentary-title">Commentary</h2>
      <ol>
        {balls.toReversed().map((ball) => {
          const tag = highlight(ball);
          return (
            <li key={ball.seq}>
              <b className="position">
                {ball.over - 1}.{ball.ballInOver}
              </b>
              <p>
                {tag && (
                  <span className="tag" data-event={tag}>
                    {tag}
                  </span>
                )}
                {ball.commentarySource === 'ai' && (
                  // The line was written by the LLM from this ball's facts (template lines have none).
                  <span className="tag ai" title="Written by AI from this ball's facts">
                    <span aria-hidden="true">AI</span>
                    <span className="sr-only">AI commentary:</span>
                  </span>
                )}
                {ball.commentary ?? `${ball.bowler} to ${ball.batter}, ${deliveryLabel(ball)}`}
              </p>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Loading() {
  // A sleeping free-plan server can take up to a minute to answer (feed.ts retries meanwhile):
  // after a few seconds, say so instead of leaving a silent skeleton.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 4000);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div className="skeleton" role="status">
      <span className="sr-only">Loading match</span>
      {slow && <p className="waking">Waking up the live server. This can take up to a minute.</p>}
      <div>
        <i />
        <i />
        <i />
      </div>
      <div>
        {Array.from({ length: 6 }, (_, i) => (
          <i key={i} />
        ))}
      </div>
      <div>
        <i />
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}

export default function HomePage() {
  const account = useAccount();
  const { session, signIn } = account;
  const [tab, setTab] = useState<Tab>('Live');
  const [feed, setFeed] = useState(initialFeed);
  const [attempt, setAttempt] = useState(0);
  const { match, balls, banner, error } = feed;
  const { picks, remember } = usePickHistory(session?.user.id, feed.scores, feed.balls);
  const cooldown = useChatCooldown(session?.user.id);
  const asking = useAsk(session);
  const live = tab === 'Live';
  // An admin stop (match_status, or the list); a live ball after the replay clears it (feed.ts).
  const stopped = match?.status === 'stopped';
  const now = useNow(Boolean(match?.resumesAt));
  const notice = match && !error && now !== null ? breakNotice(match, balls, now) : null;

  useEffect(() => subscribe(setFeed), [attempt]);
  useEffect(() => {
    function switchTab() {
      setTab(tabs.find((item) => location.hash === '#' + item.toLowerCase()) ?? 'Live');
      window.scrollTo(0, 0);
    }
    switchTab();
    window.addEventListener('hashchange', switchTab);
    return () => window.removeEventListener('hashchange', switchTab);
  }, []);

  function retry() {
    setFeed(initialFeed);
    setAttempt((value) => value + 1);
  }

  const accountButton = session ? (
    <button
      type="button"
      className="account-button"
      onClick={account.signOut}
      aria-label={`Sign out ${session.user.name}`}
    >
      <span aria-hidden="true">{Array.from(session.user.name)[0]?.toUpperCase()}</span>
      Sign out
    </button>
  ) : (
    <button type="button" className="account-button" onClick={signIn} aria-haspopup="dialog">
      Sign in
    </button>
  );

  return (
    <>
      {(live || !match || error) && (
        <header>
          <h1>
            <Brand />
            Krikbuzz
          </h1>
          <div className="live-actions">
            {match && !error && banner !== reconnecting && (
              <span className={stopped ? 'pill paused' : 'pill'}>
                {/* Its own element so phones can show the dot alone (globals.css). */}
                <span className="pill-label">{stopped ? 'Paused' : 'Live'}</span>
              </span>
            )}
            {match && !error && banner !== reconnecting && feed.viewers !== null && (
              // aria-live off: a count that changes every few seconds is not worth announcing.
              <span className="watching" aria-live="off">
                {feed.viewers} watching
              </span>
            )}
            <ThemeToggle />
            {accountButton}
          </div>
        </header>
      )}
      <main className={tab === 'Chat' && match && !error ? 'chat-view' : undefined}>
        <div className="banner" role="status">
          {banner}
        </div>
        {!banner && match && !error && stopped && (
          // The socket is fine; the organiser has paused play. Not "Reconnecting".
          <div className="banner" role="status">
            Match paused
          </div>
        )}
        {!banner && notice && (
          // role=timer: read on request, not announced every second.
          <div className="banner" role="timer">
            {notice}
          </div>
        )}
        {error ? (
          <div className="message">
            <p role="alert">{error}</p>
            <button onClick={retry}>Retry</button>
          </div>
        ) : !match ? (
          <Loading />
        ) : (
          <>
            <Score match={match} balls={balls} compact={!live} />
            {live && <Announcer match={match} balls={balls} />}
            {/* Hidden for fans; the server still checks the role on every call. */}
            {live && session && isAdmin(session) && <AdminBar session={session} match={match} />}
            {live ? (
              balls.length > 0 && (
                <>
                  <Over balls={balls} />
                  <Commentary balls={balls} />
                </>
              )
            ) : (
              <>
                <div className="tab-heading">
                  <h1>{tab}</h1>
                  <div className="live-actions">
                    <ThemeToggle />
                    {accountButton}
                  </div>
                </div>
                {tab === 'Predict' ? (
                  <Predict
                    match={match}
                    feed={feed}
                    session={session}
                    picks={picks}
                    onPick={remember}
                    onSignIn={signIn}
                  />
                ) : tab === 'Chat' ? (
                  <Chat
                    cooldown={cooldown}
                    session={session}
                    onSignIn={signIn}
                    incoming={feed.chat}
                  />
                ) : (
                  <Ask session={session} onSignIn={signIn} state={asking} />
                )}
              </>
            )}
          </>
        )}
      </main>
      <nav aria-label="Match">
        {tabs.map((item) => (
          <a
            key={item}
            href={`#${item.toLowerCase()}`}
            aria-current={item === tab ? 'page' : undefined}
          >
            <TabIcon tab={item} />
            {item}
          </a>
        ))}
      </nav>
      {account.open && <AuthSheet onClose={account.dismiss} onSignedIn={account.signedIn} />}
    </>
  );
}
