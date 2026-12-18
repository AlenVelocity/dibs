import { useState } from 'react';
import type { AccountSettings, GroupSettings } from '../../core/settings.ts';
import type { AccountState } from '../../shared/api.ts';
import { Avatar, Strip } from '../components.tsx';
import { ListCommit, TextCommit } from '../fields.tsx';
import { dibs } from '../state.ts';

export function Groups({ account }: { account: AccountState }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const real = account.account.kind === 'whatsapp';

  const setGroup = async (groupId: string, patch: Partial<GroupSettings>) => {
    const next: AccountSettings = structuredClone(account.settings);
    const current = next.groups[groupId];
    if (!current) return;
    next.groups[groupId] = { ...current, ...patch };
    const result = await dibs().saveAccountSettings(account.account.id, next);
    setProblem(result.ok ? null : `Could not save that: ${result.error}`);
  };

  // An account can be in hundreds of groups. The ones being watched stay on top,
  // and the rest can be searched by name.
  const watching = (groupId: string) => account.settings.groups[groupId]?.watching === true;
  const wanted = query.trim().toLocaleLowerCase();
  const shown = account.groups
    .filter((group) => account.settings.groups[group.id] && (!wanted || group.name.toLocaleLowerCase().includes(wanted)))
    .sort((a, b) => Number(watching(b.id)) - Number(watching(a.id)));
  const on = account.groups.filter((group) => watching(group.id)).length;
  const searchable = account.groups.length > 8;

  return (
    <section className="view" aria-labelledby="groups-title">
      <div className="narrow">
        <header className="view-head">
          <div>
            <h1 id="groups-title">Groups</h1>
            <p>
              {real
                ? 'Dibs reads only the groups you switch on. Photos from those are sent to the service chosen in Settings.'
                : 'Practice groups with made-up sales. Dibs reads only the ones you switch on.'}
            </p>
          </div>
        </header>

        {problem && (
          <p className="problem" role="alert" style={{ marginBottom: 16 }}>
            {problem}
          </p>
        )}

        {searchable && (
          <div className="group-search">
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              value={query}
              placeholder="Find a group"
              aria-label="Find a group"
              onChange={(event) => setQuery(event.target.value)}
            />
            <span className="muted small num" role="status">
              {wanted ? `${shown.length} of ${account.groups.length}` : `${account.groups.length} groups`} · {on} on
            </span>
          </div>
        )}

        {account.groups.length === 0 ? (
          <div className="empty">
            <Strip />
            <h2>No groups yet</h2>
            <p>{real ? 'They appear once WhatsApp has connected.' : 'This account is in no groups.'}</p>
          </div>
        ) : shown.length === 0 ? (
          <p className="muted">No group has that in its name.</p>
        ) : (
          <ul className="rows">
            {shown.map((group) => {
              const config = account.settings.groups[group.id]!;
              return (
                <li className="group" key={group.id}>
                  <label className="setting">
                    <span className="who">
                      <Avatar name={group.name} picture={{ accountId: account.account.id, kind: 'group', id: group.id }} />
                      <strong>{group.name}</strong>
                    </span>
                    <input
                      type="checkbox"
                      className="switch"
                      checked={config.watching}
                      onChange={(event) => void setGroup(group.id, { watching: event.target.checked })}
                    />
                  </label>
                  {config.watching && (
                    <div className="group-fields">
                      <label className="field" htmlFor={`${group.id}-claim`}>
                        <span>Your claim reply</span>
                        <TextCommit id={`${group.id}-claim`} value={config.claimText} onCommit={(claimText) => void setGroup(group.id, { claimText })} />
                      </label>
                      <label className="field" htmlFor={`${group.id}-words`}>
                        <span>Words other buyers claim with</span>
                        <ListCommit id={`${group.id}-words`} value={config.claimWords} onCommit={(claimWords) => void setGroup(group.id, { claimWords })} />
                      </label>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
