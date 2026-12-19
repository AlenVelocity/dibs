import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { money } from '../../core/budget.ts';
import {
  addStarterPack,
  findKnownSeries,
  hasBudgets,
  knownSeries,
  neverBlocks,
  newInterest,
  normalize,
  ProfileSchema,
  STARTER_PACKS,
  type Character,
  type Interest,
  type Profile,
} from '../../core/interests.ts';
import { VISION_CATALOGUE } from '../../core/vision/models.ts';
import type { AppState, ImportPreview } from '../../shared/api.ts';
import { rehearse } from '../../shared/by-itself.ts';
import { Studs } from '../components.tsx';
import { BudgetCommit, TextCommit, TokenField, useEscape } from '../fields.tsx';
import { dibs } from '../state.ts';

/** The row under the list that holds what is never wanted. It opens like a series does. */
const NEVER = ':never';

/** A few names, then how many more: "Cloud Strife, Sephiroth, Tifa Lockhart and 10 more". */
function some(names: string[], shown = 3): string {
  if (names.length > shown) return `${names.slice(0, shown).join(', ')} and ${names.length - shown} more`;
  return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** Keeps a typed list inside what a file can hold. */
const clip = (list: string[], length: number, most: number): string[] =>
  list
    .map((entry) => entry.trim().slice(0, length))
    .filter(Boolean)
    .slice(0, most);

const clock = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What a row is set to, in a few words, and whether that is the usual, a choice of the person's, or a problem. */
function rowNote(interest: Interest, profile: Profile): { text: string; kind: 'usual' | 'set' | 'warn' } {
  if (neverBlocks(profile, interest)) return { text: 'On Never these, so it finds nothing', kind: 'warn' };
  if (interest.want === 'only') {
    return interest.only.length === 0 ? { text: 'Nobody named yet, so it never asks', kind: 'warn' } : { text: `Only ${some(interest.only)}`, kind: 'set' };
  }
  return interest.except.length === 0 ? { text: 'Everything', kind: 'usual' } : { text: `Everything except ${some(interest.except)}`, kind: 'set' };
}

/** One character being typed or changed: a name, and how to spot the figure. */
function CharacterEdit({ character, onDone, onRemove }: { character: Character | null; onDone: (next: Character | null) => void; onRemove?: () => void }) {
  const [name, setName] = useState(character?.name ?? '');
  const [cues, setCues] = useState(character?.cues ?? '');
  // A character with no name is not kept. An existing one keeps the name it had.
  const done = () => onDone(name.trim() ? { name: name.trim().slice(0, 80), cues: cues.trim().slice(0, 240) } : character);
  return (
    <form
      className="is-editing"
      onSubmit={(event) => {
        event.preventDefault();
        done();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        // Escape leaves this line as it was. The row stays open.
        event.preventDefault();
        onDone(character);
      }}
    >
      <input type="text" autoFocus value={name} maxLength={80} placeholder="Name" aria-label="Character name" onChange={(event) => setName(event.target.value)} />
      <input
        type="text"
        value={cues}
        maxLength={240}
        placeholder="How to spot the figure: hair, outfit, what it carries"
        aria-label={`How to spot ${name.trim() || 'this character'}`}
        onChange={(event) => setCues(event.target.value)}
      />
      <span className="row">
        <button type="submit" className="btn">
          Done
        </button>
        {onRemove && (
          <button type="button" className="btn btn-quiet" onClick={onRemove}>
            Remove
          </button>
        )}
      </span>
    </form>
  );
}

/** Who Dibs can tell apart in a series. It helps recognise the series and never limits what is asked about. */
function KnowsBySight({ interest, state, onChange }: { interest: Interest; state: AppState; onChange: (characters: Character[]) => void }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<number | 'new' | null>(null);
  const [asking, setAsking] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad: boolean } | null>(null);
  const people = interest.characters;
  const service = state.settings.vision.order.find((id) => state.vision.keys[id]);
  const known = findKnownSeries(interest.name) !== null;

  const suggest = async () => {
    setAsking(true);
    setSaid(null);
    const result = await dibs().suggestCharacters(interest.name, interest.aliases);
    setAsking(false);
    if (!result.ok) return setSaid({ text: result.error, bad: true });
    onChange(result.characters.slice(0, 60));
    setOpen(true);
    setSaid({ text: `${count(result.characters.length, 'character', 'characters')} from ${result.from}. Click one to change it.`, bad: false });
  };

  const finish = (index: number | 'new', next: Character | null) => {
    setEditing(null);
    setOpen(true);
    if (!next) return;
    onChange(index === 'new' ? [...people, next].slice(0, 60) : people.map((character, at) => (at === index ? next : character)));
  };

  if (people.length === 0 && editing !== 'new') {
    return (
      <div>
        <p className="why">Nobody yet. Dibs goes by the name of the series.</p>
        <div className="row" style={{ marginTop: 8 }}>
          <button type="button" className="btn" disabled={asking || !interest.name.trim()} onClick={() => void suggest()}>
            {asking ? 'Asking…' : 'Suggest characters'}
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => setEditing('new')}>
            Add one myself
          </button>
        </div>
        {said?.bad ? (
          <p className="problem" role="alert" style={{ marginTop: 8 }}>
            {said.text}
          </p>
        ) : (
          <small>
            {known
              ? 'Dibs knows this series already, so nobody is asked.'
              : service
                ? `Asks ${VISION_CATALOGUE[service].name} once, in words, for the main characters and how to spot them. No photo is sent.`
                : 'Needs an API key, from Settings. It asks once, in words. No photo is sent.'}
          </small>
        )}
      </div>
    );
  }

  const shown = open || editing !== null;
  return (
    <div>
      <button type="button" className="fold" aria-expanded={shown} onClick={() => (shown ? (setOpen(false), setEditing(null)) : setOpen(true))}>
        <i className="chevron" aria-hidden="true">
          ▶
        </i>
        <b>{count(people.length, 'character', 'characters')}</b>
        {!shown && <span>{some(people.map((character) => character.name))}</span>}
      </button>
      {shown && (
        <>
          <div className="knows">
            {people.map((character, index) =>
              editing === index ? (
                <CharacterEdit
                  key={index}
                  character={character}
                  onDone={(next) => finish(index, next)}
                  onRemove={() => {
                    setEditing(null);
                    onChange(people.filter((_, at) => at !== index));
                  }}
                />
              ) : (
                <button type="button" key={index} onClick={() => setEditing(index)} aria-label={`Change ${character.name}`}>
                  <b>{character.name}</b>
                  <span>{character.cues || 'No description yet'}</span>
                </button>
              ),
            )}
            {editing === 'new' && <CharacterEdit character={null} onDone={(next) => finish('new', next)} />}
          </div>
          {editing === null && people.length < 60 && (
            <div className="row" style={{ marginTop: 8 }}>
              <button type="button" className="btn btn-quiet" style={{ marginLeft: -8 }} onClick={() => setEditing('new')}>
                Add someone
              </button>
              {said && !said.bad && (
                <span className="ok" role="status">
                  {said.text}
                </span>
              )}
            </div>
          )}
        </>
      )}
      <small>How Dibs tells them apart. It does not limit what you are asked about.</small>
    </div>
  );
}

function Editor({
  interest,
  state,
  onChange,
  onRemove,
}: {
  interest: Interest;
  state: AppState;
  onChange: (next: Interest) => void;
  onRemove: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const set = (patch: Partial<Interest>) => onChange({ ...interest, ...patch });
  const fieldId = (name: string) => `${interest.id}-${name}`;
  const series = interest.name.trim() || 'this series';

  return (
    <div className="edit">
      <label className="label" htmlFor={fieldId('name')}>
        Name
      </label>
      <div>
        <TextCommit id={fieldId('name')} value={interest.name} onCommit={(name) => set({ name })} maxLength={80} live />
        {!interest.name.trim() && (
          <p className="problem" role="alert" style={{ marginTop: 6 }}>
            Needs a name. Everything else you changed is saved.
          </p>
        )}
      </div>

      <label className="label" htmlFor={fieldId('aliases')}>
        Also called
      </label>
      <div>
        <TokenField id={fieldId('aliases')} value={interest.aliases} onCommit={(aliases) => set({ aliases: clip(aliases, 60, 20) })} placeholder="Another name or spelling" />
      </div>

      <span className="label" id={fieldId('want')}>
        Looking for
      </span>
      <div>
        <div className="segmented" role="radiogroup" aria-labelledby={fieldId('want')}>
          <button type="button" role="radio" aria-checked={interest.want === 'all'} onClick={() => set({ want: 'all' })}>
            Everything
          </button>
          <button type="button" role="radio" aria-checked={interest.want === 'only'} onClick={() => set({ want: 'only' })}>
            Only these
          </button>
        </div>
      </div>

      {interest.want === 'all' ? (
        <>
          <label className="label" htmlFor={fieldId('except')}>
            Except
          </label>
          <div>
            <TokenField id={fieldId('except')} value={interest.except} onCommit={(except) => set({ except: clip(except, 80, 60) })} placeholder="A character to leave out" />
            <small>Anyone named here is skipped, in this series only.</small>
          </div>
        </>
      ) : (
        <>
          <label className="label" htmlFor={fieldId('only')}>
            Only
          </label>
          <div>
            <TokenField id={fieldId('only')} value={interest.only} onCommit={(only) => set({ only: clip(only, 80, 60) })} placeholder="Add a character" />
            <small>Another {series === 'this series' ? 'character from it' : `${series} character`} still shows in the feed, and never asks you.</small>
          </div>
        </>
      )}

      <span className="label">Knows by sight</span>
      <KnowsBySight interest={interest} state={state} onChange={(characters) => set({ characters })} />

      <label className="label" htmlFor={fieldId('hint')}>
        Hint
      </label>
      <div>
        <TextCommit id={fieldId('hint')} value={interest.hint} onCommit={(hint) => set({ hint })} maxLength={400} placeholder="For example: any outfit counts" />
        <small>Dibs reads this, but cannot promise to follow it.</small>
      </div>

      <div className="end row">
        {confirming ? (
          <>
            <span className="small" style={{ marginLeft: 8 }}>
              Remove {series} from your list?
            </span>
            <button type="button" className="btn" onClick={onRemove}>
              Remove
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => setConfirming(false)}>
              Keep
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-quiet" onClick={() => setConfirming(true)}>
            Remove this series
          </button>
        )}
      </div>
    </div>
  );
}

type Option = { kind: 'mine'; interest: Interest } | { kind: 'known'; interest: Interest } | { kind: 'own'; name: string };

/**
 * The box at the top of the list. Typing finds a series already on the list,
 * offers the ones Dibs knows, or makes one of the person's own. Nothing is
 * added until one of those is picked, so no series is ever saved half-named.
 */
function Adder({
  profile,
  seed,
  onOpen,
  onAdd,
  onCancel,
}: {
  profile: Profile;
  seed: string;
  onOpen: (id: string) => void;
  onAdd: (interest: Interest) => void;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(seed);
  const [index, setIndex] = useState(0);
  const listId = useId();

  const options = useMemo((): Option[] => {
    const typed = normalize(text);
    if (!typed) return [];
    const called = (interest: Interest) => [interest.name, ...interest.aliases].map(normalize);
    const mine = profile.interests.filter((interest) => called(interest).some((name) => name.includes(typed)));
    const have = new Set(profile.interests.flatMap((interest) => [interest.id, normalize(interest.name)]));
    const known = knownSeries().filter((entry) => !have.has(entry.id) && !have.has(normalize(entry.name)) && called(entry).some((name) => name.includes(typed)));
    const exact = profile.interests.some((interest) => called(interest).includes(typed));
    return [
      ...mine.slice(0, 4).map((interest): Option => ({ kind: 'mine', interest })),
      ...known.slice(0, 5).map((interest): Option => ({ kind: 'known', interest })),
      ...(exact ? [] : [{ kind: 'own', name: text.trim().slice(0, 80) } satisfies Option]),
    ];
  }, [text, profile.interests]);
  const at = Math.min(index, options.length - 1);

  const pick = (option: Option | undefined) => {
    if (!option) return;
    if (option.kind === 'mine') onOpen(option.interest.id);
    else if (option.kind === 'known') onAdd(structuredClone(option.interest));
    else onAdd(newInterest(`own-${Date.now().toString(36)}`, option.name));
    setText('');
  };

  return (
    <>
      <div className="adder">
        <input
          type="text"
          data-find
          autoFocus={onCancel !== undefined}
          role="combobox"
          aria-expanded={options.length > 0}
          aria-controls={listId}
          aria-activedescendant={options.length > 0 ? `${listId}-${at}` : undefined}
          aria-label="Add or find a series"
          placeholder="A series or game"
          autoComplete="off"
          spellCheck={false}
          maxLength={80}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setIndex(0);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              if (options.length > 0) setIndex((at + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
            } else if (event.key === 'Enter') {
              event.preventDefault();
              pick(options[at]);
            } else if (event.key === 'Escape' && (text !== '' || onCancel)) {
              // Escape clears what is typed first, then puts the box away.
              event.preventDefault();
              if (text !== '') setText('');
              else onCancel?.();
            }
          }}
        />
        {onCancel && (
          <button type="button" className="btn btn-quiet" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
      {options.length > 0 && (
        <ul className="suggest" role="listbox" id={listId} aria-label="Series">
          {options.map((option, position) => (
            <li
              key={option.kind === 'own' ? ':own' : `${option.kind}-${option.interest.id}`}
              id={`${listId}-${position}`}
              role="option"
              aria-selected={position === at}
              className={option.kind === 'own' && position > 0 ? 'is-own' : undefined}
              // The box keeps the keyboard while the list is clicked.
              onMouseDown={(event) => event.preventDefault()}
              onMouseEnter={() => setIndex(position)}
              onClick={() => pick(option)}
            >
              {option.kind === 'own' ? (
                <>
                  Add “{option.name}” as your own series
                  {position === at && <span>Enter</span>}
                </>
              ) : (
                <>
                  {option.interest.name}
                  <span>{option.kind === 'mine' ? 'On your list' : `Knows ${count(option.interest.characters.length, 'character', 'characters')}`}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** The rule that lets Dibs reply without asking, and the most it may spend in a day. It sits above the prices it governs. */
function Rule({ profile, state, onChange, onSee }: { profile: Profile; state: AppState; onChange: (next: Profile) => void; onSee: () => void }) {
  const { byItself } = state;
  const priced = hasBudgets(profile);
  const limited = profile.dayLimit !== null;
  const on = profile.budgetsOn && priced && limited;
  const would = useMemo(() => (on || !priced ? null : rehearse(state, profile)), [on, priced, state.accounts, profile]);
  const see = (
    <button type="button" className="link" onClick={onSee}>
      See them
    </button>
  );

  let today: React.ReactNode = 'Counts only what Dibs replies to by itself.';
  if (on && byItself.limitReached) {
    today = `${money(byItself.spent)} so far today. The next one would go over, so Dibs is asking you instead.`;
  } else if (on && byItself.count > 0) {
    today = (
      <>
        {money(byItself.spent)} so far today, in {count(byItself.count, 'reply', 'replies')}
        {byItself.practice ? ', all practice' : ''}. {see}
      </>
    );
  } else if (on) {
    today = 'Nothing so far today. Counts only what Dibs replies to by itself.';
  } else if (would && would.photos > 0) {
    const of = would.photos === 1 ? 'the one photo in your feed' : `${would.replies} of the last ${would.photos} photos in your feed`;
    today =
      would.replies > 0 ? (
        <>
          With these prices Dibs would have replied to {of}, {money(would.total)} in all. {see}
        </>
      ) : (
        `With these prices Dibs would not have replied to ${would.photos === 1 ? 'the one photo' : `any of the last ${would.photos} photos`} in your feed.`
      );
  }

  return (
    <div className={on ? 'rows rule' : 'rows rule is-off'}>
      <div className="setting">
        <div className="setting-label">
          <label htmlFor="budgets-on">Reply “Sold” by itself</label>
          <small>
            {priced && limited ? (
              <>
                Only when Dibs is certain <Studs level="certain" /> and the caption is a plain price at or under that series’ “Up to”. A set is always asked.
              </>
            ) : priced ? (
              'Needs a limit for the day, below.'
            ) : limited ? (
              'Needs a price beside at least one series.'
            ) : (
              'Needs a price beside at least one series, and a limit for the day.'
            )}
          </small>
        </div>
        <div className="setting-control">
          <input
            id="budgets-on"
            type="checkbox"
            role="switch"
            className="switch"
            checked={on}
            disabled={!priced || !limited}
            onChange={(event) => onChange({ ...profile, budgetsOn: event.target.checked })}
          />
        </div>
      </div>
      {on && byItself.stopped && (
        <div className="confirm">
          {byItself.stopped.why === 'failed' ? (
            <p className="problem" role="alert">
              A reply did not send at {clock(byItself.stopped.at)}, so Dibs stopped replying by itself.
            </p>
          ) : (
            <p>Paused by you at {clock(byItself.stopped.at)}. Dibs is asking about everything.</p>
          )}
          <button type="button" className="btn" onClick={() => void dibs().resumeByItself()}>
            {byItself.stopped.why === 'failed' ? 'Start again' : 'Reply by itself again'}
          </button>
        </div>
      )}
      <div className="setting">
        <div className="setting-label">
          <label htmlFor="day-limit">Most to spend in a day</label>
          <small className="num">{today}</small>
        </div>
        <div className="setting-control">
          <BudgetCommit
            id="day-limit"
            value={profile.dayLimit}
            max={100_000_000}
            placeholder=" "
            onCommit={(dayLimit) => onChange({ ...profile, dayLimit, dayLimitAssumed: false })}
          />
        </div>
      </div>
      {profile.dayLimitAssumed && profile.dayLimit !== null && (
        <div className="confirm">
          <p>Replying by itself now needs a limit for the day. Dibs filled in {money(profile.dayLimit)}; change it above if that is not yours.</p>
          <button type="button" className="btn" onClick={() => onChange({ ...profile, dayLimitAssumed: false })}>
            Keep {money(profile.dayLimit)}
          </button>
        </div>
      )}
    </div>
  );
}

/** What adding a shared file would do, shown before anything changes. */
function ImportBox({ preview, onAdd, onCancel }: { preview: ImportPreview; onAdd: () => void; onCancel: () => void }) {
  const nothing = preview.adds.length === 0 && preview.never === 0;
  return (
    <div className="import" role="group" aria-label="Add from a file">
      <strong>
        {preview.file} has {count(preview.series, 'series', 'series')}
      </strong>
      <ul>
        {preview.adds.length > 0 && (
          <li>
            <b>Adds {preview.adds.length}:</b> {preview.adds.join(', ')}
          </li>
        )}
        {preview.skips.length > 0 && (
          <li>
            <b>Leaves out {preview.skips.length} you already have:</b> {preview.skips.join(', ')}
          </li>
        )}
        {preview.never > 0 && (
          <li>
            <b>Adds {preview.never} to Never these</b>
          </li>
        )}
        <li>{nothing ? 'There is nothing new in it for your list.' : 'No prices come with a file, and replying by itself stays as you have it.'}</li>
      </ul>
      <div className="row" style={{ marginTop: 4 }}>
        {!nothing && (
          <button type="button" className="btn btn-strong" onClick={onAdd}>
            {preview.adds.length > 0 ? `Add ${count(preview.adds.length, 'series', 'series')}` : 'Add to Never these'}
          </button>
        )}
        <button type="button" className="btn" onClick={onCancel}>
          {nothing ? 'Close' : 'Cancel'}
        </button>
      </div>
    </div>
  );
}

const hasBlank = (profile: Profile): boolean => profile.interests.some((interest) => !interest.name.trim());

/** Replying by itself needs a price and a limit. When either goes, the switch goes off with it, so it never comes back on unasked. */
const settle = (next: Profile): Profile => (next.budgetsOn && !(hasBudgets(next) && next.dayLimit !== null) ? { ...next, budgetsOn: false } : next);

export function Collection({
  state,
  add,
  onSeeByItself,
}: {
  state: AppState;
  /** Set when something outside the page asks for the add box: a shortcut, or "I collect this" on a photo. */
  add: { tick: number; text: string } | null;
  onSeeByItself: () => void;
}) {
  const [draft, setDraft] = useState<Profile>(state.profile);
  const [problem, setProblem] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(add !== null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [shared, setShared] = useState<{ text: string; bad: boolean } | null>(null);
  const unsaved = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pending = useRef<Profile | null>(null);
  /** The list as it will come back after the last save, so that echo is not mistaken for a change made elsewhere. */
  const echo = useRef<string | null>(null);
  const saved = useRef(state.profile);
  saved.current = state.profile;

  // Take changes made elsewhere (a file added, a photo's "Never this") unless mid-edit.
  useEffect(() => {
    if (JSON.stringify(state.profile) === echo.current || unsaved.current) return;
    setDraft(state.profile);
  }, [state.profile]);

  useEffect(() => {
    if (!add) return;
    setAdding(true);
    setOpenId(null);
  }, [add]);

  /** A series whose name was cleared keeps the name it had, so one blank box never holds up the rest. */
  const toSave = (next: Profile): Profile => ({
    ...next,
    interests: next.interests.map((interest) =>
      interest.name.trim() ? interest : { ...interest, name: saved.current.interests.find((kept) => kept.id === interest.id)?.name ?? 'Unnamed series' },
    ),
  });

  const send = async (next: Profile) => {
    const out = toSave(next);
    const parsed = ProfileSchema.safeParse(out);
    if (parsed.success) echo.current = JSON.stringify(parsed.data);
    const result = await dibs().saveProfile(out);
    setProblem(result.ok ? null : result.error);
    if (result.ok && !pending.current && !hasBlank(next)) unsaved.current = false;
  };

  /** Saves anything still waiting, now. */
  const flush = async () => {
    if (timer.current) clearTimeout(timer.current);
    const waiting = pending.current;
    pending.current = null;
    if (waiting) await send(waiting);
  };

  const commit = (changed: Profile) => {
    const next = settle(changed);
    setDraft(next);
    unsaved.current = true;
    pending.current = next;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => void flush(), 250);
  };

  // Leaving the screen right after an edit still saves it.
  useEffect(() => () => void flush(), []);

  useEscape(openId !== null, () => setOpenId(null));

  const setInterest = (id: string, next: Interest) => commit({ ...draft, interests: draft.interests.map((interest) => (interest.id === id ? next : interest)) });

  const addSeries = (interest: Interest) => {
    // It goes in where it was typed, at the top, and opens there.
    commit({ ...draft, interests: [interest, ...draft.interests].slice(0, 80) });
    setAdding(false);
    setOpenId(interest.id);
  };

  const openAdder = () => {
    setAdding(true);
    setOpenId(null);
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.adder input')?.focus());
  };

  /** From one series' price to the next one down or up the list, so they can be typed in a run. */
  const stepBudget = (from: string, by: 1 | -1): boolean => {
    const boxes = [...document.querySelectorAll<HTMLInputElement>('input[data-budget-of]')];
    const at = boxes.findIndex((box) => box.dataset.budgetOf === from);
    const next = at < 0 ? undefined : boxes[at + by];
    if (!next) return false;
    next.focus();
    return true;
  };

  const chooseFile = async () => {
    setShared(null);
    await flush();
    const result = await dibs().chooseImport();
    if (!result) return;
    if (result.ok) setPreview(result);
    else setShared({ text: result.error, bad: true });
  };

  const addFile = async () => {
    if (!preview) return;
    const added = preview.adds.length;
    await flush();
    const result = await dibs().confirmImport();
    setPreview(null);
    if (!result.ok) return setShared({ text: result.error, bad: true });
    // The list comes back with the new series in it, and that is the one to show.
    unsaved.current = false;
    setShared({ text: added > 0 ? `Added ${count(added, 'series', 'series')}.` : 'Added to Never these.', bad: false });
  };

  const sharing = (
    <>
      {preview ? (
        <ImportBox
          preview={preview}
          onAdd={() => void addFile()}
          onCancel={() => {
            setPreview(null);
            void dibs().cancelImport();
          }}
        />
      ) : (
        <div className="row">
          {draft.interests.length > 0 && (
            <button
              type="button"
              className="btn"
              onClick={async () => {
                await flush();
                const result = await dibs().exportProfile();
                if (result) setShared(result.ok ? { text: 'Saved.', bad: false } : { text: result.error, bad: true });
              }}
            >
              Save as a file…
            </button>
          )}
          <button type="button" className="btn" onClick={() => void chooseFile()}>
            Add from a file…
          </button>
          {shared && (
            <span className={shared.bad ? 'problem' : 'ok'} role={shared.bad ? 'alert' : 'status'}>
              {shared.text}
            </span>
          )}
        </div>
      )}
    </>
  );

  const empty = draft.interests.length === 0;
  const adder = (
    <Adder
      key={add?.tick ?? 0}
      profile={draft}
      seed={add?.text ?? ''}
      onOpen={(id) => {
        setAdding(false);
        setOpenId(id);
      }}
      onAdd={addSeries}
      onCancel={empty ? undefined : () => setAdding(false)}
    />
  );

  return (
    <section className="view" aria-labelledby="collection-title">
      <div className="narrow">
        <header className="view-head">
          <div>
            <h1 id="collection-title">What you collect</h1>
            <p>Every photo is checked against this list, on every account.</p>
          </div>
          <div className="actions">
            <button type="button" className="btn btn-strong" onClick={openAdder}>
              Add a series
            </button>
          </div>
        </header>

        {problem && (
          <p className="problem" role="alert" style={{ marginBottom: 16 }}>
            {problem} Your last change is not saved yet.
          </p>
        )}

        {empty ? (
          <>
            <div className="interests">{adder}</div>
            <div className="section" style={{ marginTop: 16 }}>
              {STARTER_PACKS.map((pack) => (
                <div className="pack-row" key={pack.id}>
                  <div>
                    <strong>{pack.name}</strong>
                    <p>{pack.description}</p>
                  </div>
                  <button type="button" className="btn" onClick={() => commit(addStarterPack(draft, pack))}>
                    Add all {pack.interests.length}
                  </button>
                </div>
              ))}
              <div style={{ marginTop: 16 }}>{sharing}</div>
            </div>
          </>
        ) : (
          <>
            <Rule profile={draft} state={state} onChange={commit} onSee={onSeeByItself} />

            <div className="interests">
              <div className="interest-cols" aria-hidden="true">
                <span>Up to</span>
              </div>
              {adding && adder}
              {draft.interests.map((interest) => {
                const open = openId === interest.id;
                const note = rowNote(interest, draft);
                const clash = neverBlocks(draft, interest);
                const name = interest.name.trim() || 'this series';
                return (
                  <div className={['interest', open && 'is-open', !interest.enabled && 'is-off'].filter(Boolean).join(' ')} key={interest.id}>
                    <div className="interest-head">
                      <button type="button" className="interest-open" aria-expanded={open} onClick={() => setOpenId(open ? null : interest.id)}>
                        <i className="chevron" aria-hidden="true">
                          ▶
                        </i>
                        <strong>{interest.name.trim() || 'Unnamed series'}</strong>
                        <span className={note.kind === 'usual' ? undefined : `is-${note.kind}`}>{note.text}</span>
                      </button>
                      {clash && (
                        <button
                          type="button"
                          className="btn btn-quiet"
                          onClick={() => {
                            const own = [interest.name, ...interest.aliases].map(normalize);
                            commit({ ...draft, never: draft.never.filter((label) => !own.includes(normalize(label))) });
                          }}
                        >
                          Take it off Never
                        </button>
                      )}
                      <BudgetCommit
                        value={interest.budget}
                        onCommit={(budget) => setInterest(interest.id, { ...interest, budget })}
                        onStep={(by) => stepBudget(interest.id, by)}
                        placeholder=" "
                        aria-label={`Up to, for ${name}`}
                        data-budget-of={interest.id}
                      />
                      <input
                        type="checkbox"
                        className="switch"
                        checked={interest.enabled}
                        aria-label={`Look for ${name}`}
                        onChange={(event) => setInterest(interest.id, { ...interest, enabled: event.target.checked })}
                      />
                    </div>
                    {open && (
                      <Editor
                        interest={interest}
                        state={state}
                        onChange={(next) => setInterest(interest.id, next)}
                        onRemove={() => {
                          setOpenId(null);
                          commit({ ...draft, interests: draft.interests.filter((entry) => entry.id !== interest.id) });
                        }}
                      />
                    )}
                  </div>
                );
              })}
            </div>

            <div className="interests">
              <div className={openId === NEVER ? 'interest is-open' : 'interest'}>
                <div className="interest-head">
                  <button type="button" className="interest-open" aria-expanded={openId === NEVER} onClick={() => setOpenId(openId === NEVER ? null : NEVER)}>
                    <i className="chevron" aria-hidden="true">
                      ▶
                    </i>
                    <strong>Never these</strong>
                    <span>{draft.never.length > 0 ? some(draft.never) : 'Nothing listed'}</span>
                  </button>
                </div>
                {openId === NEVER && (
                  <div className="edit">
                    <label className="label" htmlFor="never-these">
                      Never
                    </label>
                    <div>
                      <TokenField
                        id="never-these"
                        value={draft.never}
                        onCommit={(never) => commit({ ...draft, never: clip(never, 80, 60) })}
                        placeholder="A series or a character"
                      />
                      <small>Skipped wherever they turn up, even inside a series you want.</small>
                    </div>
                  </div>
                )}
              </div>
            </div>
            <p className="order">Checked in this order: a series that is off, Never these, a series’ own exceptions, how sure Dibs is, then the price.</p>

            <div className="section">
              <h2>Share your list</h2>
              <p>Save it as a file for a friend, or add one they sent. Prices and limits are never shared.</p>
              {sharing}
            </div>
          </>
        )}
      </div>
    </section>
  );
}
