import { useEffect, useMemo, useState } from 'react';
import type { AppState, LinkingView } from '../../shared/api.ts';
import { Avatar, Strip } from '../components.tsx';
import { dibs } from '../state.ts';

/** The code the phone scans. Always dark on white, whatever the theme, so a camera can read it. */
function Code({ size, cells }: { size: number; cells: string }) {
  const quiet = 4;
  const path = useMemo(() => {
    let d = '';
    for (let index = 0; index < cells.length; index += 1) {
      if (cells[index] === '1') d += `M${(index % size) + quiet} ${Math.floor(index / size) + quiet}h1v1h-1z`;
    }
    return d;
  }, [size, cells]);
  const side = size + quiet * 2;
  return (
    <svg className="code" viewBox={`0 0 ${side} ${side}`} shapeRendering="crispEdges" role="img" aria-label="Code to scan with WhatsApp on your phone">
      <rect width={side} height={side} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

/** Shown while a WhatsApp account is being linked: the code, and what to do with it. */
function Scan({ linking }: { linking: Exclude<LinkingView, { status: 'done' }> }) {
  return (
    <div className="narrow">
      <header className="view-head">
        <h1 id="link-title">{linking.status === 'finishing' ? 'Linked' : 'Scan with your phone'}</h1>
      </header>
      <div className="scan">
        <div className="code-frame" aria-live="polite">
          {linking.status === 'code' ? (
            <Code size={linking.size} cells={linking.cells} />
          ) : linking.status === 'starting' ? (
            <p className="muted">Getting a code from WhatsApp…</p>
          ) : linking.status === 'finishing' ? (
            <p>Opening your groups…</p>
          ) : (
            <p className="problem" role="alert">
              {linking.error}
            </p>
          )}
        </div>
        <div className="scan-side">
          <ol className="steps">
            <li>
              Open <strong>WhatsApp</strong> on your phone.
            </li>
            <li>
              Go to <strong>Linked devices</strong>, in Settings or the ⋮ menu.
            </li>
            <li>
              Tap <strong>Link a device</strong> and scan this code.
            </li>
          </ol>
          <div className="row">
            {linking.status === 'failed' && (
              <button type="button" className="btn btn-strong" onClick={() => void dibs().startLink()}>
                Try again
              </button>
            )}
            {linking.status !== 'finishing' && (
              <button type="button" className="btn" onClick={() => void dibs().cancelLink()}>
                {linking.status === 'failed' ? 'Close' : 'Cancel'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Where a WhatsApp account is linked. The rest of the app works without one:
 * this only stands in for the feed, groups and activity an account would bring.
 */
export function LinkAccount({
  state,
  onLinked,
  onChooseCollection,
}: {
  state: AppState;
  onLinked: (accountId: string) => void;
  onChooseCollection: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const first = state.accounts.length === 0;
  const { linking } = state;

  // The new account opens in its own tab as soon as it exists.
  const linkedId = linking?.status === 'done' ? linking.accountId : null;
  useEffect(() => {
    if (!linkedId) return;
    onLinked(linkedId);
    void dibs().cancelLink();
  }, [linkedId]);

  const link = async (accountId: string) => {
    setBusy(accountId);
    setProblem(null);
    const result = await dibs().linkAccount(accountId);
    setBusy(null);
    if (result.ok) onLinked(accountId);
    else setProblem(result.error);
  };

  if (linking && linking.status !== 'done') {
    return (
      <section className="view" aria-labelledby="link-title">
        <Scan linking={linking} />
      </section>
    );
  }

  return (
    <section className="view" aria-labelledby="link-title">
      <div className="narrow">
        <header className="view-head">
          <div>
            <h1 id="link-title">{first ? 'Link a WhatsApp account' : 'Link another WhatsApp account'}</h1>
            <p>{first ? 'Dibs watches your sale groups and asks before it claims anything.' : 'It gets its own tab, groups and feed.'}</p>
          </div>
          <Strip />
        </header>

        <ul className="rows">
          <li className="setting">
            <span className="who">
              <Avatar name="WhatsApp" />
              <span className="setting-label">
                Your WhatsApp
                <small>Scan a code with your phone.</small>
              </span>
            </span>
            <button type="button" className="btn btn-strong" disabled={!state.whatsappReady} onClick={() => void dibs().startLink()}>
              Link with a QR code
            </button>
          </li>
          {state.practiceAccounts.map((account) => (
            <li className="setting practice" key={account.id}>
              <span className="who">
                <Avatar name={account.name} />
                <span className="setting-label">
                  {account.name}
                  <small>Made-up sales. Nothing is sent.</small>
                </span>
              </span>
              <button type="button" className="btn" aria-label={`Add ${account.name}`} disabled={busy !== null} onClick={() => void link(account.id)}>
                {busy === account.id ? 'Adding…' : 'Add'}
              </button>
            </li>
          ))}
        </ul>

        <p className="link-note">Dibs is not made by WhatsApp, which can restrict accounts that use unofficial apps.</p>

        {problem && (
          <p className="problem" role="alert">
            {problem}
          </p>
        )}

        {first && (
          <button type="button" className="link small" onClick={onChooseCollection}>
            Choose what you collect first
          </button>
        )}
      </div>
    </section>
  );
}
