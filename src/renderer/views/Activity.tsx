import type { AuditType } from '../../core/types.ts';
import type { AccountState } from '../../shared/api.ts';
import { Strip } from '../components.tsx';

const LABEL: Record<AuditType, string> = {
  'prompt-opened': 'Asked',
  'prompt-declined': 'Skipped',
  'prompt-expired': 'Timed out',
  'prompt-withdrawn': 'Closed',
  approved: 'You said yes',
  'within-budget': 'Within budget',
  sent: 'Sent',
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

export function Activity({ account }: { account: AccountState }) {
  const groupName = (id: string) => account.settings.groups[id]?.name ?? 'Unknown group';
  return (
    <section className="view" aria-labelledby="activity-title">
      <div className="narrow">
        <header className="view-head">
          <div>
            <h1 id="activity-title">Activity</h1>
            <p>What Dibs asked, what you answered and what was sent. Kept on this computer.</p>
          </div>
        </header>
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
                    {entry.type === 'sent' && <i className="sold-dot" aria-hidden="true" />}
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
