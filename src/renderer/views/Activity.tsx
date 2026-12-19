import type { AuditType } from '../../core/types.ts';
import { money } from '../../core/budget.ts';
import { localDay } from '../../core/spend.ts';
import type { AccountState, AppState } from '../../shared/api.ts';
import { Strip } from '../components.tsx';

const LABEL: Record<AuditType, string> = {
  'prompt-opened': 'Asked',
  'prompt-declined': 'Skipped',
  'prompt-expired': 'Timed out',
  'prompt-withdrawn': 'Closed',
  approved: 'You said yes',
  'within-budget': 'Sent by itself',
  sent: 'Sent',
  'sent-by-itself': 'Sent by itself',
  'limit-reached': 'Limit reached',
  stopped: 'Stopped',
  'practice-claim': 'Practice',
  'send-failed': 'Failed',
  refused: 'Not sent',
  forwarded: 'Forwarded',
  'practice-forward': 'Practice',
  'forward-failed': 'Not forwarded',
};

const when = (ms: number): string =>
  new Date(ms).toLocaleString([], {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });

const times = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Today in one line, so a quiet day and a broken one look different. */
function Today({ state, account }: { state: AppState; account: AccountState }) {
  const day = localDay(Date.now());
  const today = account.activity.filter((entry) => localDay(entry.at) === day);
  const asked = today.filter((entry) => entry.type === 'prompt-opened').length;
  const sent = today.filter((entry) => entry.type === 'sent' || entry.type === 'sent-by-itself').length;
  const { byItself } = state;
  return (
    <p className="today num">
      <b>Today</b> · {times(state.vision.checksToday, 'photo checked', 'photos checked')} · {asked} asked · {times(sent, 'reply sent', 'replies sent')}
      {byItself.count > 0 && ` · ${money(byItself.spent)} by itself${byItself.practice ? ', in practice' : ''}`}
    </p>
  );
}

export function Activity({ state, account }: { state: AppState; account: AccountState }) {
  // A line about the day's limit belongs to no group.
  const groupName = (id: string) => (id ? (account.settings.groups[id]?.name ?? 'Unknown group') : '');
  return (
    <section className="view" aria-labelledby="activity-title">
      <div className="narrow">
        <header className="view-head">
          <div>
            <h1 id="activity-title">Activity</h1>
            <p>What Dibs asked, what you answered and what was sent, by you or by itself. Kept on this computer.</p>
          </div>
        </header>
        <Today state={state} account={account} />
        {account.activity.length === 0 ? (
          <div className="empty">
            <Strip />
            <h2>Nothing yet</h2>
            <p>Prompts and your answers are listed here, newest first.</p>
          </div>
        ) : (
          <table className="log">
            <tbody>
              {account.activity.map((entry, index) => (
                <tr key={`${entry.at}-${index}`}>
                  <td className="num">{when(entry.at)}</td>
                  <td>
                    {(entry.type === 'sent' || entry.type === 'sent-by-itself') && <i className="sold-dot" aria-hidden="true" />}
                    {entry.type === 'practice-claim' && <i className="sold-dot is-practice" aria-hidden="true" />}
                    {LABEL[entry.type]}
                  </td>
                  <td>
                    {entry.subject && <strong>{entry.subject}. </strong>}
                    {entry.detail} <span className="muted">{groupName(entry.groupId)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </section>
  );
}
