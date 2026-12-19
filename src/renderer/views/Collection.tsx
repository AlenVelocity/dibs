import { useEffect, useRef, useState } from 'react';
import {
  addStarterPack,
  describeProblem,
  hasBudgets,
  normalize,
  STARTER_PACKS,
  type Interest,
  type Profile,
} from '../../core/interests.ts';
import type { AppState } from '../../shared/api.ts';
import { Studs } from '../components.tsx';
import { BudgetCommit, ListCommit, TextCommit } from '../fields.tsx';
import { dibs } from '../state.ts';

const LEVELS: { value: Profile['promptAt']; label: string }[] = [
  { value: 'certain', label: 'Certain only' },
  { value: 'likely', label: 'Likely or better' },
  { value: 'possible', label: 'Possible or better' },
];

const summary = (interest: Interest): string => {
  if (interest.scope === 'listed') {
    const names = interest.characters.map((character) => character.name).filter(Boolean);
    return names.length === 0 ? 'Only listed characters (none yet)' : `Only ${names.join(', ')}`;
  }
  return 'Any character';
};

function InterestEditor({ interest, onChange, onRemove }: { interest: Interest; onChange: (next: Interest) => void; onRemove: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const set = (patch: Partial<Interest>) => onChange({ ...interest, ...patch });
  const setCharacter = (index: number, patch: Partial<Interest['characters'][number]>) =>
    set({ characters: interest.characters.map((character, at) => (at === index ? { ...character, ...patch } : character)) });
  const fieldId = (name: string) => `${interest.id}-${name}`;

  return (
    <div className="interest-body">
      <label className="field" htmlFor={fieldId('name')}>
        <span>Series or game</span>
        <TextCommit id={fieldId('name')} value={interest.name} onCommit={(name) => set({ name })} live />
      </label>
      <label className="field" htmlFor={fieldId('aliases')}>
        <span>Also known as</span>
        <ListCommit id={fieldId('aliases')} value={interest.aliases} onCommit={(aliases) => set({ aliases })} placeholder="FF7, FFVII" />
        <small>Short names and spellings, separated by commas.</small>
      </label>

      <div className="field">
        <span id={fieldId('scope')}>Which characters</span>
        <div className="segmented" role="radiogroup" aria-labelledby={fieldId('scope')}>
          <button type="button" role="radio" aria-checked={interest.scope === 'any'} onClick={() => set({ scope: 'any' })}>
            Any character
          </button>
          <button type="button" role="radio" aria-checked={interest.scope === 'listed'} onClick={() => set({ scope: 'listed' })}>
            Only the ones I list
          </button>
        </div>
      </div>

      <div className="stack" style={{ gap: 8 }}>
        <span className="label">{interest.scope === 'listed' ? 'Characters' : 'Characters to help recognise it'}</span>
        {interest.characters.map((character, index) => (
          <div className="character" key={index}>
            <TextCommit value={character.name} onCommit={(name) => setCharacter(index, { name })} placeholder="Name" aria-label="Character name" live />
            <TextCommit
              value={character.cues}
              onCommit={(cues) => setCharacter(index, { cues })}
              placeholder="How to recognise the figure: hair, outfit, accessories"
              aria-label={`How to recognise ${character.name || 'this character'}`}
            />
            <button
              type="button"
              className="btn btn-quiet"
              aria-label={`Remove ${character.name || 'character'}`}
              onClick={() => set({ characters: interest.characters.filter((_, at) => at !== index) })}
            >
              Remove
            </button>
          </div>
        ))}
        <div>
          <button type="button" className="btn" onClick={() => set({ characters: [...interest.characters, { name: '', cues: '' }] })}>
            Add a character
          </button>
        </div>
      </div>

      <label className="field" htmlFor={fieldId('notes')}>
        <span>Anything else worth knowing</span>
        <TextCommit id={fieldId('notes')} value={interest.notes} onCommit={(notes) => set({ notes })} placeholder="For example: not the chibi versions" />
      </label>

      <div className="row">
        {confirming ? (
          <>
            <span className="small">Remove {interest.name || 'this series'} from your collection?</span>
            <button type="button" className="btn" onClick={onRemove}>
              Remove
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setConfirming(false)}>
              Keep
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-quiet" style={{ marginLeft: -8 }} onClick={() => setConfirming(true)}>
            Remove this series
          </button>
        )}
      </div>
    </div>
  );
}

export function Collection({ state }: { state: AppState }) {
  const [draft, setDraft] = useState<Profile>(state.profile);
  const [problem, setProblem] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [newLookalike, setNewLookalike] = useState('');
  const [shared, setShared] = useState<string | null>(null);
  const unsaved = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Profile | null>(null);

  // Take changes made elsewhere (an import, another window) unless mid-edit.
  useEffect(() => {
    if (!unsaved.current) setDraft(state.profile);
  }, [state.profile]);

  const commit = (next: Profile) => {
    setDraft(next);
    unsaved.current = true;
    const found = describeProblem(next);
    setProblem(found);
    if (timer.current) clearTimeout(timer.current);
    pending.current = found ? null : next;
    if (found) return;
    timer.current = setTimeout(async () => {
      pending.current = null;
      const result = await dibs().saveProfile(next);
      if (result.ok) unsaved.current = false;
      else setProblem(result.error);
    }, 250);
  };

  // Leaving the screen right after an edit still saves it.
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      if (pending.current) void dibs().saveProfile(pending.current);
    },
    [],
  );

  const setInterest = (id: string, next: Interest) =>
    commit({ ...draft, interests: draft.interests.map((interest) => (interest.id === id ? next : interest)) });

  const addSeries = () => {
    const id = `own-${Date.now().toString(36)}`;
    commit({
      ...draft,
      interests: [...draft.interests, { id, name: 'New series', aliases: [], enabled: true, scope: 'any', characters: [], notes: '', budget: null }],
    });
    setOpenId(id);
  };

  const addLookalike = () => {
    const label = newLookalike.trim();
    if (!label) return;
    if (!draft.lookalikes.some((existing) => normalize(existing) === normalize(label))) {
      commit({ ...draft, lookalikes: [...draft.lookalikes, label] });
    }
    setNewLookalike('');
  };

  /** From one series' budget to the next one down or up the list, so they can be typed in a run. */
  const stepBudget = (from: string, by: 1 | -1): boolean => {
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[data-budget-of]')];
    const at = boxes.findIndex((box) => box.dataset.budgetOf === from);
    const next = at < 0 ? undefined : boxes[at + by];
    if (!next) return false;
    next.focus();
    return true;
  };

  const packs = STARTER_PACKS.filter((pack) => pack.interests.some((entry) => !draft.interests.some((mine) => mine.id === entry.id)));

  return (
    <section className="view" aria-labelledby="collection-title">
      <div className="narrow">
        <header className="view-head">
          <div>
            <h1 id="collection-title">What you collect</h1>
            <p>Every photo is checked against this list, on every account.</p>
          </div>
          <div className="actions">
            <button type="button" className="btn btn-strong" onClick={addSeries}>
              Add a series
            </button>
          </div>
        </header>

        {problem && (
          <p className="problem" role="alert" style={{ marginBottom: 16 }}>
            {problem} Your changes are not saved yet.
          </p>
        )}

        {packs.map((pack) => (
          <div className="pack" key={pack.id} style={{ marginBottom: 24 }}>
            <div>
              <h3>{pack.name}</h3>
              <p>{pack.description}</p>
            </div>
            <button type="button" className="btn" onClick={() => commit(addStarterPack(draft, pack))}>
              Add this pack
            </button>
          </div>
        ))}

        {draft.interests.length === 0 ? (
          <div className="empty" style={{ paddingTop: 32 }}>
            <h2>Your list is empty</h2>
            <p>Start from a pack and trim it, or add a series of your own.</p>
          </div>
        ) : (
          <div className={draft.budgetsOn ? 'interests' : 'interests is-paused'}>
            <div className="interest-cols" aria-hidden="true">
              <span>Budget</span>
            </div>
            {draft.interests.map((interest) => {
              const open = openId === interest.id;
              return (
                <div className={['interest', open && 'is-open', !interest.enabled && 'is-off'].filter(Boolean).join(' ')} key={interest.id}>
                  <div className="interest-head">
                    <button type="button" className="interest-open" aria-expanded={open} onClick={() => setOpenId(open ? null : interest.id)}>
                      <i className="chevron" aria-hidden="true">
                        ▶
                      </i>
                      <strong>{interest.name || 'Unnamed series'}</strong>
                      <span>{summary(interest)}</span>
                    </button>
                    <BudgetCommit
                      value={interest.budget}
                      onCommit={(budget) => setInterest(interest.id, { ...interest, budget })}
                      onStep={(by) => stepBudget(interest.id, by)}
                      placeholder="None"
                      aria-label={`Budget for ${interest.name || 'this series'}`}
                      data-budget-of={interest.id}
                    />
                    <input
                      type="checkbox"
                      className="switch"
                      checked={interest.enabled}
                      aria-label={`Look for ${interest.name}`}
                      onChange={(event) => setInterest(interest.id, { ...interest, enabled: event.target.checked })}
                    />
                  </div>
                  {open && (
                    <InterestEditor
                      interest={interest}
                      onChange={(next) => setInterest(interest.id, next)}
                      onRemove={() => commit({ ...draft, interests: draft.interests.filter((entry) => entry.id !== interest.id) })}
                    />
                  )}
                </div>
              );
            })}
            <div className="setting">
              <div className="setting-label">
                <label htmlFor="budgets-on">Reply “Sold” by itself within a budget</label>
                <small>
                  {hasBudgets(draft)
                    ? `Only when Dibs is certain and the caption is a clear price at or under the series’ budget. At most ${state.settings.limits.maxClaimsPerDay} a day. Off keeps the numbers.`
                    : 'Type a budget beside a series. With none, Dibs asks about everything.'}
                </small>
              </div>
              <div className="setting-control">
                <input
                  id="budgets-on"
                  type="checkbox"
                  role="switch"
                  className="switch"
                  checked={draft.budgetsOn}
                  onChange={(event) => commit({ ...draft, budgetsOn: event.target.checked })}
                />
              </div>
            </div>
          </div>
        )}

        <div className="section">
          <h2>Often mistaken for these</h2>
          <p>Look-alikes you do not want. Dibs rules them out.</p>
          <div className="chips">
            {draft.lookalikes.map((label) => (
              <span className="chip" key={label}>
                {label}
                <button
                  type="button"
                  aria-label={`Remove ${label}`}
                  onClick={() => commit({ ...draft, lookalikes: draft.lookalikes.filter((entry) => entry !== label) })}
                >
                  ×
                </button>
              </span>
            ))}
            {draft.lookalikes.length === 0 && <span className="muted small">Nothing listed.</span>}
          </div>
          <form
            className="add-chip"
            onSubmit={(event) => {
              event.preventDefault();
              addLookalike();
            }}
          >
            <input
              type="text"
              value={newLookalike}
              onChange={(event) => setNewLookalike(event.target.value)}
              placeholder="For example: Kingdom Hearts"
              aria-label="Add something Dibs should rule out"
            />
            <button type="submit" className="btn" disabled={!newLookalike.trim()}>
              Add
            </button>
          </form>
        </div>

        <div className="section">
          <h2>When to interrupt you</h2>
          <p>Weaker matches still show in the feed, without a prompt.</p>
          <div className="levels" role="radiogroup" aria-label="Ask me when a match is">
            {LEVELS.map((level) => (
              <button
                key={level.value}
                type="button"
                role="radio"
                className="level"
                aria-checked={draft.promptAt === level.value}
                onClick={() => commit({ ...draft, promptAt: level.value })}
              >
                <span aria-hidden="true">
                  <Studs level={level.value} />
                </span>
                {level.label}
              </button>
            ))}
          </div>
        </div>

        <div className="section">
          <h2>Share your list</h2>
          <p>Save it as a file for a friend, or add one they sent. Adding never replaces your own entries, and budgets are not shared.</p>
          <div className="row">
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const result = await dibs().exportProfile();
                if (result) setShared(result.ok ? 'Saved.' : result.error);
              }}
            >
              Save as a file…
            </button>
            <button
              type="button"
              className="btn"
              onClick={async () => {
                const result = await dibs().importProfile();
                if (result) setShared(result.ok ? 'Added to your list.' : result.error);
              }}
            >
              Add from a file…
            </button>
            {shared && (
              <span className="ok" role="status">
                {shared}
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
