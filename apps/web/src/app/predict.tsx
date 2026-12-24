import { useState, type FormEvent } from 'react';
import { api, ApiError, type Leader, type Session } from './api';
import { reconnecting, type FeedState } from './feed';
import { type Match } from './match';
import { overKey, type SavedPick } from './pick-history';
import {
  buckets,
  lockedMessage,
  nextOver,
  ownRankNote,
  pointsFor,
  skipLocked,
  type Bucket,
  type Over,
  type PickResult,
} from './predictions';
import { singleFlight } from './single-flight';
import { useSnapshot } from './use-snapshot';

function Leaderboard({ live, userId }: { live: Leader[] | null; userId?: string }) {
  const board = useSnapshot<{ leaderboard: Leader[] }>('/api/matches/demo/leaderboard');
  // An update received after opening the tab wins over the in-flight snapshot.
  const [atOpen] = useState(live);
  const rows = live !== atOpen ? live : board.data?.leaderboard;
  const note = rows ? ownRankNote(rows, userId) : null;

  return (
    <section className="rankings" aria-labelledby="ranking-title">
      <h2 id="ranking-title">Leaderboard</h2>
      {!rows && board.failed ? (
        <div className="load-error">
          <p role="alert">Couldn’t load the leaderboard.</p>
          <button type="button" onClick={board.retry}>
            Retry
          </button>
        </div>
      ) : !rows ? (
        <p className="muted" role="status">
          Loading rankings…
        </p>
      ) : !rows.length ? (
        <p className="muted">No rankings yet. Be the first: predict the next over.</p>
      ) : (
        <table aria-labelledby="ranking-title">
          <thead>
            <tr>
              <th scope="col">Rank</th>
              <th scope="col">Fan</th>
              <th scope="col">Picks</th>
              <th scope="col">Points</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.userId} data-own={row.userId === userId}>
                <td>
                  <b>{row.rank}</b>
                </td>
                <th scope="row">
                  {row.name} {row.userId === userId && <span className="you">You</span>}
                </th>
                <td>
                  <b>{row.predictions}</b>
                </td>
                <td>
                  <b>{row.points}</b>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {note && <p className="muted own-rank">{note}</p>}
    </section>
  );
}

type PredictProps = {
  match: Match;
  feed: FeedState;
  session: Session | null;
  picks: SavedPick[];
  onSignIn: () => void;
  onPick: (pick: PickResult) => void;
};

export function Predict({ match, feed, session, picks, onSignIn, onPick }: PredictProps) {
  const recovering = feed.banner === reconnecting;
  // The over a 409 OVER_LOCKED named: the panel moves past it before the feed shows its ball.
  const [locked, setLocked] = useState<Over>();
  const target = recovering ? null : skipLocked(nextOver(feed.balls, match), locked);
  const key = target ? overKey(target) : '';
  const [choice, setChoice] = useState<{ key: string; bucket: Bucket; userId?: string }>();
  const [pending, setPending] = useState(false);
  // A double tap sends one request (the second tap comes before `pending` has re-rendered).
  const [once] = useState(singleFlight);
  const [failure, setFailure] = useState<{ userId: string; message: string; closedKey?: string }>();
  const error = failure?.userId === session?.user.id ? failure : undefined;
  const closed = error?.closedKey === key;
  const selected =
    choice?.key === key && (!choice.userId || choice.userId === session?.user.id)
      ? choice.bucket
      : null;
  const existing = picks.find((pick) => overKey(pick) === key);
  const last = feed.balls.at(-1);
  const team = (innings: number) => (innings === 1 ? match.teamA : match.teamB);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!session) return onSignIn();
    if (!target || !selected || pending || existing || closed) return;
    await once(() => send(session, target, selected));
  }

  async function send(session: Session, target: Over, selected: Bucket) {
    setPending(true);
    setFailure(undefined);
    try {
      const { prediction } = await api<{
        prediction: Omit<PickResult, 'cycle'> & { points: null };
      }>('/api/matches/demo/predictions', {
        token: session.token,
        body: { innings: target.innings, over: target.over, bucket: selected },
      });
      onPick({ ...prediction, cycle: target.cycle });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return;
      const userId = session.user.id;
      if (err instanceof ApiError && err.status === 409 && err.code === 'OVER_LOCKED') {
        setLocked(target);
        setFailure({ userId, message: lockedMessage(target) });
      } else if (
        err instanceof ApiError &&
        err.status === 409 &&
        err.code === 'ALREADY_PREDICTED'
      ) {
        setFailure({
          userId,
          closedKey: key,
          message: `You already predicted over ${target.over}.`,
        });
      } else {
        setFailure({ userId, message: 'Couldn’t save your pick. Please try again.' });
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <section className="prediction" aria-label="Next over">
        {!target ? (
          <p role="status">
            {recovering || match.lastSeq > (last?.seq ?? 0)
              ? 'Catching up with play…'
              : 'Final over in progress. Picks reopen next match.'}
          </p>
        ) : (
          <form onSubmit={submit} aria-busy={pending}>
            <p className="next-team" aria-live="polite">
              {team(target.innings)} · {target.innings === 1 ? '1st' : '2nd'} innings
            </p>
            <fieldset disabled={pending || !!existing || closed}>
              <legend>How many runs in over {target.over}?</legend>
              <div className="buckets">
                {buckets.map((bucket) => (
                  <label key={bucket}>
                    <input
                      type="radio"
                      name="bucket"
                      value={bucket}
                      checked={(existing?.bucket ?? (closed ? null : selected)) === bucket}
                      onChange={() => {
                        setChoice({ key, bucket, userId: session?.user.id });
                        setFailure(undefined);
                      }}
                    />
                    <b>
                      {bucket}
                      <span className="sr-only"> runs</span>
                    </b>
                  </label>
                ))}
              </div>
            </fieldset>
            {existing ? (
              <p role="status" className="saved-pick">
                Prediction saved · {existing.bucket} runs
              </p>
            ) : (
              <button
                className="primary-action"
                aria-haspopup={session ? undefined : 'dialog'}
                disabled={pending || closed || (!!session && !selected)}
              >
                {pending ? 'Saving…' : session ? 'Lock prediction' : 'Sign in to predict'}
              </button>
            )}
          </form>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error.message}
          </p>
        )}
        <p className="points-guide">Exact pick +10 pts · Adjacent pick +3 pts</p>
      </section>
      {session && (
        <section className="picks" aria-labelledby="picks-title">
          <h2 id="picks-title">Your picks</h2>
          {!picks.length ? (
            <p className="muted">No picks yet on this device.</p>
          ) : (
            <ol aria-live="polite">
              {picks.map((pick) => {
                const { result } = pick;
                const past =
                  last &&
                  (last.cycle > pick.cycle ||
                    (last.cycle === pick.cycle &&
                      (last.innings > pick.innings ||
                        (last.innings === pick.innings && last.over > pick.over))));
                return (
                  <li key={pick.id}>
                    <div>
                      <strong>
                        {team(pick.innings)} · Over {pick.over}
                      </strong>
                      <p className="muted">
                        {last && last.cycle > pick.cycle && `Game ${pick.cycle} · `}
                        Picked {pick.bucket}
                        {result && ` · ${result.runs} runs`}
                      </p>
                    </div>
                    {result ? (
                      <span className="earned">+{pointsFor(pick.bucket, result.bucket)} pts</span>
                    ) : pick.void ? (
                      <span className="muted" title="The over was never bowled: no points">
                        Void
                      </span>
                    ) : (
                      <span className="muted">{past ? 'No result' : 'Pending'}</span>
                    )}
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      )}
      <Leaderboard live={feed.leaderboard} userId={session?.user.id} />
    </>
  );
}
