'use client';

import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { useAccount } from './account';
import { isAdmin } from './admin';
import { AdminBar } from './admin-bar';
import { Ask, useAsk } from './ask';
import { AuthSheet } from './auth-sheet';
import { chipKind } from './ball-chip';
import { breakNotice } from './break-notice';
import { Chat, useChatCooldown } from './chat';
import { initialFeed, reconnecting, subscribe } from './feed';
import { Brand, TabIcon, TeamFlag, ThemeIcon } from './icons';
import {
  type Ball,
  type Match,
  type OverGroup,
  ballNumber,
  battingSide,
  chase,
  deliveryLabel,
  deliveryWords,
  highlight,
  latestAnnouncement,
  oversNewestFirst,
  thisOver,
} from './match';
import { MomentCardView, useMomentCard } from './moment-card';
import { usePickHistory } from './pick-history';
import { Predict } from './predict';
import { rollDigits } from './score-roll';
import { Stadium } from './stadium';
import { browserTransitionEnv, crossFade, switchTheme } from './view-transitions';

const tabs = ['Live', 'Predict', 'Chat', 'Ask'] as const;
type Moment = ReturnType<typeof highlight>;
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
  // The reveal starts from the button's centre, also when Enter or Space pressed it.
  function toggle(event: MouseEvent<HTMLButtonElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    const origin = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    switchTheme(origin, browserTransitionEnv());
  }

  return (
    <button type="button" className="theme-toggle" onClick={toggle}>
      <span className="to-dark" title="Switch to dark mode">
        <span className="sr-only">Switch to dark mode</span>
        <ThemeIcon to="dark" />
      </span>
      <span className="to-light" title="Switch to light mode">
        <span className="sr-only">Switch to light mode</span>
        <ThemeIcon to="light" />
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
          <span className="side">
            <Short text={team.slice(0, 3)} full={team} />
          </span>
        ) : (
          <>
            <span className="side">{team}</span> <span className="opponent">v {opponent}</span>
          </>
        )}
      </div>
      {/* Not a live region: the score changes every ball, so it is read on request; the
          Announcer reads wickets and the end of each over. "27 for 2", not "27 slash 2". */}
      <div className="figures">
        <Figures seq={last.seq} runs={runs} wickets={wickets} moment={highlight(last)} />
        <span className="sr-only">
          {runs} for {wickets}
        </span>
        <span className="overs">
          <b>{overs}</b> <span aria-hidden="true">ov</span>
          <span className="sr-only">overs</span>
        </span>
      </div>
      {!compact ? (
        <p className="rates">
          <span>
            <Short text="RR" full="Run rate" /> <b>{runRate?.toFixed(2) ?? '–'}</b>
          </span>
          {target && (
            <>
              <span>
                Need <b>{target.needed}</b> off <b>{target.remaining}</b>
              </span>
              <span>
                <Short text="RRR" full="Required rate" /> <b>{target.requiredRate.toFixed(2)}</b>
              </span>
            </>
          )}
        </p>
      ) : (
        target && (
          <p className="chase">
            <b>{target.needed}</b> off <b>{target.remaining}</b>
          </p>
        )
      )}
    </section>
  );
}

// Seen on screen, heard in full.
function Short({ text, full }: { text: string; full: string }) {
  return (
    <>
      <span aria-hidden="true">{text}</span>
      <span className="sr-only">{full}</span>
    </>
  );
}

// The latest ball's score. A new ball rolls the digits that changed and marks a wicket or a
// boundary, but only for balls that arrive while the score is on screen: opening the tab or
// loading the page shows the score still. The key remounts the score for every ball, which
// restarts the CSS animations even when two wickets fall in a row.
function Figures(props: { seq: number; runs: number; wickets: number; moment: Moment }) {
  const { seq, runs, wickets, moment } = props;
  const [seen, setSeen] = useState<{
    seq: number;
    runs: number;
    wickets: number;
    before: { runs: number; wickets: number } | null;
  }>({ seq, runs, wickets, before: null });
  // React's pattern for "information from previous renders": set state while rendering.
  if (seen.seq !== seq) {
    setSeen({ seq, runs, wickets, before: { runs: seen.runs, wickets: seen.wickets } });
  }
  const { before } = seen;

  return (
    <strong
      className="score"
      key={seq}
      aria-hidden="true"
      data-moment={(before && moment) || undefined}
    >
      <Digits before={before && String(before.runs)} value={String(runs)} />/
      <Digits before={before && String(before.wickets)} value={String(wickets)} />
    </strong>
  );
}

function Digits({ before, value }: { before: string | null; value: string }) {
  return rollDigits(before, value).map(({ char, from }, index) => (
    <span key={index} className={from === null ? 'digit' : 'digit roll'}>
      {from !== null && (
        <span className="was" aria-hidden="true">
          {from}
        </span>
      )}
      {char}
    </span>
  ));
}

// The newest ball when a list first showed: later balls animate in, earlier ones stay still,
// so opening the tab or loading the page doesn't replay the whole over.
function useShownFrom(balls: Ball[]) {
  const [seq] = useState(() => balls.at(-1)?.seq ?? 0);
  return seq;
}

// This over's chips, in delivery order with any extra balls. The pinned score shows them too.
function Strip({ balls }: { balls: Ball[] }) {
  const { deliveries, empty } = thisOver(balls);
  const shownFrom = useShownFrom(balls);
  return (
    <ol className="strip">
      {deliveries.map((ball) => (
        <li
          key={ball.seq}
          className={ball.seq > shownFrom ? 'arrived' : undefined}
          data-kind={chipKind(ball)}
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
  );
}

function Over({ balls }: { balls: Ball[] }) {
  const { runs } = thisOver(balls);
  return (
    <section className="over" aria-labelledby="over-title">
      <div className="over-heading">
        <h2 id="over-title">This over</h2>
        <span>
          <b>{runs}</b> {runs === 1 ? 'run' : 'runs'}
        </span>
      </div>
      <Strip balls={balls} />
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

// Open by default (27 Dec): the over being bowled and the one before it. The earlier overs wait
// behind one button, so the page stays short; once opened, they stay open as new overs come.
const OPEN_OVERS = 2;

function Commentary({ match, balls }: { match: Match; balls: Ball[] }) {
  const shownFrom = useShownFrom(balls);
  // AI lines already there when the list first showed stay still; a later one shimmers in.
  const [aiAtStart] = useState(
    () => new Set(balls.filter((ball) => ball.commentarySource === 'ai').map((ball) => ball.seq)),
  );
  const [showEarlier, setShowEarlier] = useState(false);
  const overs = oversNewestFirst(balls);
  const earlier = overs.slice(OPEN_OVERS);

  function commentaryLine(ball: Ball) {
    const tag = highlight(ball);
    return (
      <li key={ball.seq} className={ball.seq > shownFrom ? 'arrived' : undefined}>
        <b className="position">{ballNumber(ball)}</b>
        {/* The key swaps the paragraph when the AI line replaces the template one, in
            place: the list keeps its order and length. */}
        <p
          key={ball.commentarySource ?? 'none'}
          className={
            ball.commentarySource === 'ai' && !aiAtStart.has(ball.seq) ? 'ai-arrived' : undefined
          }
        >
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
  }

  // One over: a small heading (the over, the side batting, its runs and wickets), then its balls.
  function overGroup(group: OverGroup) {
    return (
      <div key={group.key} className="over-group">
        <div className="over-line">
          <h3>
            Over {group.over} · {battingSide(match, group.innings)}
          </h3>
          <span>
            {group.runs} {group.runs === 1 ? 'run' : 'runs'}
            {group.wickets > 0 &&
              `, ${group.wickets} ${group.wickets === 1 ? 'wicket' : 'wickets'}`}
          </span>
        </div>
        <ol>{group.balls.map(commentaryLine)}</ol>
      </div>
    );
  }

  return (
    <section className="commentary" aria-labelledby="commentary-title">
      <h2 id="commentary-title">Commentary</h2>
      {overs.slice(0, OPEN_OVERS).map(overGroup)}
      {earlier.length > 0 && (
        <button
          type="button"
          className="earlier-overs"
          aria-expanded={showEarlier}
          aria-controls="earlier-overs"
          onClick={() => setShowEarlier((open) => !open)}
        >
          {showEarlier ? 'Hide earlier overs' : `Show earlier overs (${earlier.length})`}
        </button>
      )}
      <div id="earlier-overs" hidden={!showEarlier}>
        {showEarlier && earlier.map(overGroup)}
      </div>
    </section>
  );
}

// Live, below the score (27 Dec): the over and the commentary. Once the over strip has scrolled
// above the screen, a slim bar keeps the score and this over at the top, so a fan reading
// earlier overs still sees the match. The bar repeats what the page already says, so screen
// readers skip it (aria-hidden; nothing in it takes focus).
function LivePanel({ match, balls }: { match: Match; balls: Ball[] }) {
  const overEnd = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(false);
  useEffect(() => {
    const element = overEnd.current;
    if (!element) return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setPinned(!entry.isIntersecting && entry.boundingClientRect.top < 0);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <>
      <Over balls={balls} />
      <div ref={overEnd} />
      <Commentary match={match} balls={balls} />
      <div className="pinned-score" data-shown={pinned} aria-hidden="true">
        <Score match={match} balls={balls} compact />
        <Strip balls={balls} />
      </div>
    </>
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
  // Innings 1 over, or the result (breaks are 0 by default, so play moves straight on).
  const moment = useMomentCard(match, balls);

  useEffect(() => subscribe(setFeed), [attempt]);
  useEffect(() => {
    function show() {
      setTab(tabs.find((item) => location.hash === '#' + item.toLowerCase()) ?? 'Live');
      window.scrollTo(0, 0);
    }
    // A tab picked later cross-fades. flushSync renders the new tab inside the view
    // transition's update, so the browser captures it as the incoming page.
    const switchTab = () => crossFade(() => flushSync(show), browserTransitionEnv());
    show();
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
            {/* Hidden while the feed is down: the Reconnecting banner says why. */}
            {match && !error && banner !== reconnecting && (
              <span className="live-mark" data-paused={stopped}>
                {/* Its own element so the smallest phones can show the dot and count alone. */}
                <span className="live-word">{stopped ? 'Paused' : 'Live'}</span>
                {feed.viewers !== null && (
                  // The open sockets watching (server "viewers" messages); null while this page
                  // is disconnected. aria-live off: a count that changes every few seconds is
                  // not worth announcing. Heard as "Live, 12 watching".
                  <span className="viewers" aria-live="off">
                    <span aria-hidden="true">·</span> {feed.viewers}
                    <span className="sr-only"> watching</span>
                  </span>
                )}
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
                  <LivePanel match={match} balls={balls} />
                  {/* Live view only, so it never covers Predict, Chat or Ask. During a break
                      the break's own notice says the same, so the card waits. */}
                  {!notice && <MomentCardView card={moment.card} onDismiss={moment.dismiss} />}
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
