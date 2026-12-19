import { useEffect, useRef, useState } from 'react';
import { defaultGroupSettings, type AccountSettings, type GroupSettings } from '../../core/settings.ts';
import type { GroupInfo } from '../../core/types.ts';
import type { AccountState } from '../../shared/api.ts';
import { Avatar, Strip } from '../components.tsx';
import { TextCommit, TokenField, useEscape } from '../fields.tsx';
import { dibs } from '../state.ts';

/** Up to this many groups are one plain list, with no headings and nothing to search. */
const FEW = 8;
/** Up to this many groups that are not watched are simply listed under the search. */
const LISTED = 30;

/** What every group starts with: the reply, and the words that count as taken. */
const USUAL = defaultGroupSettings('');

const same = (a: string, b: string): boolean => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();
const quoted = (words: string[]): string => words.map((word) => `“${word}”`).join(', ');

/** What this group does differently from the usual, in a few words. Empty when nothing. */
function difference(config: GroupSettings): string {
  const notes: string[] = [];
  if (config.claimText !== USUAL.claimText) notes.push(`Replies ${quoted([config.claimText])}`);
  const added = config.claimWords.filter((word) => !USUAL.claimWords.some((usual) => same(usual, word)));
  const dropped = USUAL.claimWords.filter((usual) => !config.claimWords.some((word) => same(usual, word)));
  if (added.length > 0) notes.push(`Also counts ${quoted(added)}`);
  if (dropped.length > 0) notes.push(`Does not count ${quoted(dropped)}`);
  return notes.join(' · ');
}

/** Whether a group was being watched when it was first shown. It keeps that place until the page is left. */
type Places = ReadonlyMap<string, boolean>;

const place = (known: Places, account: AccountState): Places => {
  const next = new Map(known);
  for (const group of account.groups) {
    if (!next.has(group.id)) next.set(group.id, account.settings.groups[group.id]?.watching === true);
  }
  return next;
};

export function Groups({ account }: { account: AccountState }) {
  const [problem, setProblem] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [all, setAll] = useState(false);
  // Groups switched on or off under the search stay in view there, so a slip can be undone where it happened.
  const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
  const [places, setPlaces] = useState<Places>(() => place(new Map(), account));
  const real = account.account.kind === 'whatsapp';

  // The order is worked out when the page opens. A group that turns up later is placed once, then stays.
  if (account.groups.some((group) => !places.has(group.id))) setPlaces(place(places, account));

  useEscape(openId !== null, () => setOpenId(null));

  // Changes made in quick succession build on each other, not on what the page was last told:
  // leaving the reply box by pressing a word's remove button is two saves a moment apart.
  // What was sent is kept until the saved settings have come back.
  const sent = useRef<AccountSettings | null>(null);
  const saving = useRef(0);
  useEffect(() => {
    if (saving.current === 0) sent.current = null;
  }, [account.settings]);

  const setGroup = async (groupId: string, patch: Partial<GroupSettings>) => {
    const next: AccountSettings = structuredClone(sent.current ?? account.settings);
    const current = next.groups[groupId];
    if (!current) return;
    next.groups[groupId] = { ...current, ...patch };
    sent.current = next;
    saving.current += 1;
    const result = await dibs().saveAccountSettings(account.account.id, next);
    saving.current -= 1;
    if (!result.ok && saving.current === 0) sent.current = null;
    setProblem(result.ok ? null : `Could not save that: ${result.error}`);
  };

  const setWords = (groupId: string, claimWords: string[]) => {
    if (claimWords.length === 0) return setProblem('Keep at least one word that counts as taken.');
    if (claimWords.length > 12) return setProblem('A group can have 12 of these words at most.');
    if (claimWords.some((word) => word.length > 30)) return setProblem('A word here can be 30 letters at most.');
    void setGroup(groupId, { claimWords });
  };

  const known = account.groups.filter((group) => account.settings.groups[group.id]);
  const few = !real || known.length <= FEW;
  const watched = known.filter((group) => places.get(group.id) === true);
  const others = known.filter((group) => places.get(group.id) !== true);
  const watchingNow = known.filter((group) => account.settings.groups[group.id]?.watching).length;

  const wanted = query.trim().toLocaleLowerCase();
  const collapsed = others.length > LISTED && !all;
  const found = wanted
    ? others.filter((group) => group.name.toLocaleLowerCase().includes(wanted))
    : collapsed
      ? others.filter((group) => touched.has(group.id))
      : others;

  const row = (group: GroupInfo) => {
    const config = account.settings.groups[group.id]!;
    const open = config.watching && openId === group.id;
    const note = config.watching ? difference(config) : '';
    const name = (
      <span className="who">
        <Avatar name={group.name} picture={{ accountId: account.account.id, kind: 'group', id: group.id }} />
        <strong>{group.name}</strong>
      </span>
    );
    return (
      <li className={open ? 'group is-open' : 'group'} key={group.id}>
        <div className="interest-head">
          {config.watching ? (
            <button type="button" className="interest-open" aria-expanded={open} onClick={() => setOpenId(open ? null : group.id)}>
              <i className="chevron" aria-hidden="true">
                ▶
              </i>
              {name}
              {note && <span className="is-set">{note}</span>}
            </button>
          ) : (
            <div className="interest-open is-plain">
              <i className="chevron" aria-hidden="true" />
              {name}
            </div>
          )}
          <input
            type="checkbox"
            className="switch"
            checked={config.watching}
            aria-label={`Watch ${group.name}`}
            onChange={(event) => {
              setTouched((before) => new Set(before).add(group.id));
              void setGroup(group.id, { watching: event.target.checked });
            }}
          />
        </div>
        {open && (
          <div className="edit">
            <label className="label" htmlFor={`${group.id}-claim`}>
              Your reply
            </label>
            <div className="is-short">
              <TextCommit id={`${group.id}-claim`} value={config.claimText} onCommit={(claimText) => void setGroup(group.id, { claimText })} />
            </div>
            <label className="label" htmlFor={`${group.id}-words`}>
              Counts as taken
            </label>
            <div>
              <TokenField id={`${group.id}-words`} value={config.claimWords} placeholder="Another word" onCommit={(claimWords) => setWords(group.id, claimWords)} />
              <small>When another buyer writes one of these first, the figure is marked as gone.</small>
            </div>
            {note && (
              <div className="end">
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={() => void setGroup(group.id, { claimText: USUAL.claimText, claimWords: [...USUAL.claimWords] })}
                >
                  Back to the usual
                </button>
              </div>
            )}
          </div>
        )}
      </li>
    );
  };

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

        {known.length === 0 ? (
          <div className="empty">
            <Strip />
            <h2>No groups yet</h2>
            <p>{real ? 'They appear once WhatsApp has connected.' : 'This account is in no groups.'}</p>
          </div>
        ) : few ? (
          <ul className="rows">{[...watched, ...others].map(row)}</ul>
        ) : (
          <>
            {watched.length > 0 && (
              <>
                <h2 className="subhead">
                  Watching <span className="num">{watchingNow}</span>
                </h2>
                <ul className="rows">{watched.map(row)}</ul>
              </>
            )}
            {others.length > 0 && (
              <>
                <h2 className="subhead">
                  {watched.length === 0
                    ? `Your ${others.length} groups`
                    : others.length === 1
                      ? 'Your other group'
                      : `Your other ${others.length} groups`}
                </h2>
                <div className="find">
                  <input
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    value={query}
                    placeholder="Find a group"
                    aria-label="Find a group"
                    data-find
                    onChange={(event) => setQuery(event.target.value)}
                    onKeyDown={(event) => {
                      // Escape empties the search first. With nothing typed it is left for the open row.
                      if (event.key !== 'Escape' || query === '') return;
                      event.preventDefault();
                      event.stopPropagation();
                      setQuery('');
                    }}
                  />
                  <span className="muted small num" role="status">
                    {wanted ? `${found.length} of ${others.length}` : ''}
                  </span>
                  {others.length > LISTED && !wanted && (
                    <button type="button" className="btn btn-quiet" aria-expanded={all} onClick={() => setAll(!all)}>
                      {all ? 'Show fewer' : `Show all ${others.length}`}
                    </button>
                  )}
                </div>
                {wanted && found.length === 0 ? <p className="muted">No group has that in its name.</p> : found.length > 0 && <ul className="rows">{found.map(row)}</ul>}
              </>
            )}
          </>
        )}
      </div>
    </section>
  );
}
