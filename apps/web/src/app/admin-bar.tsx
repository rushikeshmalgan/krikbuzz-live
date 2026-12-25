import { useState } from 'react';
import type { Session } from './api';
import { canRun, confirmQuestion, runAction, simulateActions, type SimulateAction } from './admin';
import type { Match } from './match';

const labels: Record<SimulateAction, string> = { start: 'Start', stop: 'Stop', reset: 'Reset' };

// On the Live tab, for admins only (page.tsx checks isAdmin). The new status reaches this page as
// it reaches every fan's, through the feed's match_status message: the bar only reports its call.
export function AdminBar({ session, match }: { session: Session; match: Match }) {
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState({ text: '', error: false });

  async function run(action: SimulateAction) {
    const question = confirmQuestion(action);
    if (question && !window.confirm(question)) return;
    setPending(true);
    setNotice({ text: '', error: false });
    const outcome = await runAction(session, match.id, action);
    setPending(false);
    // Signed out: the sign-in sheet has opened, and the bar goes with the session.
    if (outcome.kind === 'signed-out') return;
    setNotice({ text: outcome.message, error: outcome.kind === 'error' });
  }

  return (
    <section className="admin-bar" aria-labelledby="admin-title">
      <h2 id="admin-title">Admin</h2>
      <div className="admin-actions">
        {simulateActions.map((action) => {
          // aria-disabled, not disabled: pressing Stop turns Stop off, and a disabled button
          // would drop the keyboard focus to the page.
          const off = pending || !canRun(action, match.status);
          return (
            <button
              key={action}
              type="button"
              aria-disabled={off}
              onClick={() => {
                if (!off) void run(action);
              }}
            >
              {labels[action]}
            </button>
          );
        })}
      </div>
      <p className="admin-notice" role="status" data-error={notice.error || undefined}>
        {notice.text}
      </p>
    </section>
  );
}
