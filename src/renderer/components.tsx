import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react';
import { MAX_CLAIM_LENGTH } from '../core/listing.ts';
import { findPeople, MAX_PICKED, shownPhone, type Person } from '../core/people.ts';
import { confidenceRank, REFUSAL_TEXT, type Buyer, type Confidence, type FigureView, type ForwardNote, type ItemView, type PromptView } from '../core/types.ts';
import { mediaUrl, pictureUrl, type PeopleList, type PictureOf } from '../shared/api.ts';
import { buyerName, figureName, oneBuyer, priceLabel, takerOf } from '../shared/naming.ts';
import { clock } from '../shared/when.ts';
import { dibs, usePictureVersion, useSeen } from './state.ts';

export { buyerName, figureName, itemName, priceLabel, saleSentence, takerOf } from '../shared/naming.ts';

const CONFIDENCE_WORD: Record<Confidence, string> = {
  certain: 'Certain',
  likely: 'Likely',
  possible: 'Possible',
  unlikely: 'Unlikely',
};

export const confidenceWord = (level: Confidence): string => CONFIDENCE_WORD[level];

/** Three photo frames marked the way sellers mark theirs: wanted, gone, plain. Decoration for empty screens. */
export function Strip() {
  return (
    <div className="strip" aria-hidden="true">
      <span className="frame">
        <b className="sticker">450</b>
        <i className="mark is-wanted">1</i>
      </span>
      <span className="frame">
        <i className="mark is-gone">2</i>
      </span>
      <span className="frame">
        <i className="mark is-plain">3</i>
      </span>
    </div>
  );
}

const HUES = [205, 28, 150, 268, 48, 338, 178, 96];
const TILTS = [-5, 3, -2, 5, -4, 2];

/**
 * A group, an account or a person as a pin badge with its initials. Colour and
 * tilt come from the name, so they stay the same. With `picture`, the WhatsApp
 * profile picture covers the badge once it has loaded; the initials stay for
 * anyone who has none, hides it, or has not been fetched yet.
 */
export function Avatar({ name, picture, small }: { name: string; picture?: PictureOf; small?: boolean }) {
  const badge = useRef<HTMLSpanElement>(null);
  const seen = useSeen(badge, picture !== undefined);
  const version = usePictureVersion(picture);
  const source = picture && seen ? pictureUrl(picture, version) : null;
  // Which address loaded last. A badge reused for someone else falls back to initials until theirs loads.
  const [loaded, setLoaded] = useState<string | null>(null);
  const who = picture ? `${picture.accountId} ${picture.kind} ${picture.id}` : '';
  const shown = loaded !== null && loaded.startsWith(`${who} `);
  const words = name.split(/\s+/).map((word) => Array.from(word).find((letter) => /[\p{L}\p{N}]/u.test(letter)) ?? '');
  const initials = words.filter(Boolean).slice(0, 2).join('').toLocaleUpperCase() || '#';
  let hash = 0;
  for (const letter of name) hash = (hash * 31 + letter.codePointAt(0)!) % 9973;
  return (
    <span
      ref={badge}
      className={`avatar${small ? ' is-small' : ''}${shown ? ' has-photo' : ''}`}
      style={{ '--hue': HUES[hash % HUES.length], '--tilt': `${TILTS[hash % TILTS.length]}deg` } as React.CSSProperties}
      aria-hidden="true"
    >
      {initials}
      {source && (
        <img
          key={who}
          src={source}
          alt=""
          draggable={false}
          onLoad={() => setLoaded(`${who} ${version}`)}
          onError={() => setLoaded(null)}
        />
      )}
    </span>
  );
}

/** Confidence as four studs, like the top of a 1×4 brick. */
export function Studs({ level }: { level: Confidence }) {
  const filled = confidenceRank(level);
  const label = `${CONFIDENCE_WORD[level]} match`;
  return (
    <span className="studs" role="img" aria-label={label} title={label}>
      {[1, 2, 3, 4].map((stud) => (
        <i key={stud} className={stud <= filled ? 'on' : undefined} />
      ))}
    </span>
  );
}

/** The seller's price, shown the way a sticker sits on the corner of a photo. */
export function PriceTag({ item }: { item: ItemView }) {
  const label = priceLabel(item.sale);
  if (!label) return null;
  return (
    <span className="sticker num" title={item.sale.caption ?? undefined}>
      {label}
    </span>
  );
}

export function Photo({ item, children }: { item: ItemView; children?: React.ReactNode }) {
  return (
    <div className="photo">
      {/* The feed keeps hundreds of photos between launches. Each is read from disk only once it is scrolled to. */}
      <img src={mediaUrl(item.imageId)} alt={item.identified ?? 'Figure posted for sale'} draggable={false} loading="lazy" decoding="async" />
      <PriceTag item={item} />
      {children}
    </div>
  );
}

type MarkState = 'wanted' | 'maybe' | 'gone' | 'mine' | 'plain';

const markState = (figure: FigureView): MarkState => {
  if (figure.takenBy === 'me') return 'mine';
  if (figure.crossedOut || figure.takenBy === 'other') return 'gone';
  if (figure.outcome === 'match') return 'wanted';
  return figure.outcome === 'maybe' ? 'maybe' : 'plain';
};

const MARK_WORD: Record<MarkState, string> = {
  wanted: 'on your list',
  maybe: 'possibly on your list',
  gone: 'gone',
  mine: 'claimed by you',
  plain: 'not on your list',
};

/**
 * A figure's number, drawn the way sellers mark their photos: circled when it
 * is one you want, struck through when it is gone.
 */
export function Mark({ figure }: { figure: FigureView }) {
  const state = markState(figure);
  return (
    <span className={`mark is-${state}`} aria-label={`Number ${figure.number}, ${MARK_WORD[state]}`}>
      {figure.number}
    </span>
  );
}

const figureNote = (figure: FigureView): string | null => {
  if (figure.crossedOut) return 'Crossed out';
  if (figure.takenBy === 'other') return 'Taken';
  if (figure.takenBy === 'me') return 'Yours';
  return null;
};

/** Who took something: the name, then the number that tells two people of one name apart. */
export function BuyerTag({ buyer }: { buyer: Buyer }) {
  return (
    <span className="buyer">
      {buyer.name && <span className="buyer-name">{buyer.name}</span>}
      {buyer.phone && <span className="buyer-phone num">{shownPhone(buyer.phone)}</span>}
    </span>
  );
}

/**
 * The figures in a photo, by number. `wantedOnly` leaves out the ones that are
 * not on the list: on the card the photo already shows them, and only the
 * wanted ones decide what to reply. A figure another buyer took says who, unless
 * one buyer took the whole photo and that is said once beside it.
 */
export function FigureList({ item, wantedOnly = false }: { item: ItemView; wantedOnly?: boolean }) {
  const wanted = item.figures.filter((figure) => figure.best && figure.outcome !== 'skip');
  const shown = wantedOnly && wanted.length > 0 ? wanted : item.figures;
  // One buyer took the whole photo: the details say so once, not on every row.
  const sayOnce = takerOf(item) !== null;
  return (
    <ol className="figures" aria-label={shown.length < item.figures.length ? 'Figures on your list in this photo' : 'Figures in this photo'}>
      {shown.map((figure) => {
        const note = figureNote(figure);
        const buyer = figure.takenBy === 'other' && !sayOnce ? figure.buyer : null;
        return (
          <li key={figure.number} className={note && note !== 'Yours' ? 'is-gone' : undefined}>
            <Mark figure={figure} />
            <span className="figure-name">{figureName(figure)}</span>
            {figure.best && figure.outcome !== 'skip' && !note && <Studs level={figure.best.confidence} />}
            {note ? <span className="figure-note">{note}</span> : figure.price !== null && <span className="figure-price num">{figure.price}</span>}
            {buyer && (
              <span className="figure-buyer">
                <span className="sr-only">Taken by </span>
                <BuyerTag buyer={buyer} />
              </span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

/** What the tile's corner flag should say, if anything. */
export function standing(item: ItemView): { label: string; kind: 'asking' | 'yours' | 'practice' | 'missed' | 'plain' } | null {
  if (item.promptState === 'open') return { label: 'Asking you', kind: 'asking' };
  if (item.claim?.kind === 'sent' || item.availability === 'claimed-by-me') return { label: 'Yours', kind: 'yours' };
  if (item.claim?.kind === 'practice') return { label: 'Practice', kind: 'practice' };
  // Nobody was watching a card when a reply Dibs sent by itself went wrong, so the tile has to say it.
  if (item.claim?.kind === 'failed') return { label: 'Check the group', kind: 'plain' };
  if (item.missed) return { label: 'Missed', kind: 'missed' };
  if (item.availability === 'removed') return { label: 'Removed', kind: 'plain' };
  if (item.availability === 'not-for-sale') return { label: 'Not a sale', kind: 'plain' };
  if (item.availability === 'claimed-by-other') return { label: 'Gone', kind: 'plain' };
  // Some of the figures are answered for, by a reply Dibs sent by itself.
  if (item.part) return item.part.practice ? { label: 'Practice', kind: 'practice' } : { label: 'Yours', kind: 'yours' };
  if (item.promptState === 'declined') return { label: passedOn(item) ? 'Forwarded' : 'Skipped', kind: 'plain' };
  return null;
}

/** The friends a photo really went to; practice forwards do not count. */
function passedOn(item: ItemView): string | null {
  const names = item.forwards.filter((note) => !note.practice).map((note) => note.to);
  return names.length > 0 ? names.join(' and ') : null;
}

/** One sentence on where an item stands. */
export function itemStanding(item: ItemView): string {
  // A reply that went for some of the figures is said first, then where the rest stand.
  if (item.part) {
    const replied = item.part.practice
      ? `Practice. Dibs would have replied “${item.part.text}” by itself; nothing was sent.`
      : `Dibs replied “${item.part.text}” by itself at ${clock(item.part.at)}.`;
    return `${replied} ${restStanding(item)}`;
  }
  return restStanding(item);
}

function restStanding(item: ItemView): string {
  if (item.claim?.kind === 'sent') {
    return item.claim.by === 'budget' ? `Dibs replied “${item.claim.text}” by itself at ${clock(item.claim.at)}.` : `You claimed it. Dibs replied “${item.claim.text}”.`;
  }
  if (item.claim?.kind === 'practice') {
    return item.claim.by === 'budget'
      ? `Practice. Dibs would have replied “${item.claim.text}” by itself; nothing was sent.`
      : `Practice claim. Dibs would have replied “${item.claim.text}”; nothing was sent.`;
  }
  if (item.claim?.kind === 'failed') return 'Your reply may not have been posted. Check the group.';
  if (item.claim?.kind === 'refused') return item.note ?? 'Nothing was sent.';
  if (item.availability === 'claimed-by-me') return item.part ? 'Nothing else is left in this photo.' : 'You claimed it from another device.';
  if (item.missed) {
    if (item.figures.length > 1 && item.availability === 'open') {
      const taker = oneBuyer(item.figures.filter((figure) => figure.outcome === 'match' && !figure.crossedOut));
      return taker ? `Missed. The ones you wanted went to ${buyerName(taker)}.` : 'Missed. The ones you wanted went to another buyer.';
    }
    const taker = takerOf(item);
    return taker ? `Missed. ${buyerName(taker)} claimed it first.` : 'Missed. Another buyer claimed it first.';
  }
  if (item.availability === 'claimed-by-other') {
    const taker = takerOf(item);
    return taker ? `${buyerName(taker)} claimed it.` : 'Someone else claimed it.';
  }
  if (item.availability === 'removed') return 'The seller removed it.';
  if (item.availability === 'not-for-sale') return 'Not for sale. Nothing was asked and nothing can be sent.';
  if (item.promptState === 'open') return item.part ? 'Waiting for your answer about the rest.' : 'Waiting for your answer.';
  if (item.promptState === 'declined') {
    const friends = passedOn(item);
    return friends ? `You forwarded it to ${friends} and did not reply.` : item.part ? 'You skipped the rest.' : 'You skipped it.';
  }
  if (item.promptState === 'expired') return item.part ? 'The question about the rest timed out.' : 'The prompt timed out. Nothing was sent.';
  if (item.part) return 'The rest is still up.';
  if (item.status === 'maybe') return item.why ?? 'A weak match, so Dibs did not interrupt you.';
  if (item.status === 'skip') return item.note ?? item.why ?? 'Not on your list.';
  if (item.status === 'checking') return 'Dibs is looking at the photo.';
  return item.note ?? (item.earlier ? 'Still up when Dibs was last open.' : 'Still available.');
}

/**
 * Why Dibs asked, replied or left a photo alone, in the words the rule gave.
 * The first sentence is the reason. Anything after it is said more quietly.
 */
export function Why({ text }: { text: string }) {
  const cut = text.indexOf('. ');
  return (
    <p className="why">
      <b>{cut < 0 ? text : text.slice(0, cut + 1)}</b>
      {cut < 0 ? '' : text.slice(cut + 1)}
    </p>
  );
}

/** How many people the list draws at once. Typing narrows it down to the rest. */
const PEOPLE_SHOWN = 60;

/**
 * Choosing who a photo goes to. Type to find someone among the account's
 * contacts; the people forwarded to lately are on top until something is
 * typed. Several can be ticked. Nothing is sent until the forward button is
 * pressed.
 */
export function PeoplePicker({
  accountId,
  itemId,
  sentTo,
  onDone,
  onBack,
  onProblem,
}: {
  accountId: string;
  itemId: string;
  /** Who already has this photo, so they are not offered again. */
  sentTo: ForwardNote[];
  onDone: () => void;
  onBack: () => void;
  /** Called with who was not reached when the photo went to some of the people chosen. */
  onProblem?: (problem: string) => void;
}) {
  const id = useId();
  const [list, setList] = useState<PeopleList | null>(null);
  const [typed, setTyped] = useState('');
  const [picked, setPicked] = useState<Person[]>([]);
  const [active, setActive] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const rowsBox = useRef<HTMLUListElement>(null);
  const box = useRef<HTMLDivElement>(null);

  // In the feed the details scroll, so bring the whole search into view when it opens.
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' });
  }, [list !== null]);

  useEffect(() => {
    let wanted = true;
    void dibs()
      .people(accountId)
      .then((found) => {
        if (wanted) setList(found);
      });
    return () => {
      wanted = false;
    };
  }, [accountId]);

  const has = useMemo(() => new Set(sentTo.map((note) => note.phone)), [sentTo]);
  const searching = typed.trim() !== '';
  const { rows, recent, more } = useMemo(() => {
    if (!list) return { rows: [] as Person[], recent: 0, more: 0 };
    // Nothing typed: the people forwarded to lately first, then everyone by name.
    const first = searching ? [] : list.recent;
    const rest = findPeople(list.people, typed).filter((person) => !first.some((latest) => latest.phone === person.phone));
    const all = [...first, ...rest];
    return { rows: all.slice(0, PEOPLE_SHOWN), recent: first.length, more: Math.max(0, all.length - PEOPLE_SHOWN) };
  }, [list, typed, searching]);
  const at = Math.min(active, Math.max(0, rows.length - 1));

  useEffect(() => {
    rowsBox.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' });
  }, [at, typed]);

  const toggle = (person: Person) => {
    if (busy || has.has(person.phone)) return;
    setProblem(null);
    if (picked.some((chosen) => chosen.phone === person.phone)) return setPicked(picked.filter((chosen) => chosen.phone !== person.phone));
    if (picked.length >= MAX_PICKED) return setProblem(`A photo can go to ${MAX_PICKED} people at a time.`);
    setPicked([...picked, person]);
  };

  const send = async () => {
    if (busy || picked.length === 0) return;
    setBusy(true);
    setProblem(null);
    const outcomes = await dibs().forward(accountId, itemId, picked.map((person) => person.phone));
    setBusy(false);
    const missed = picked.flatMap((person, index) => {
      const outcome = outcomes[index];
      if (outcome?.kind === 'forwarded' || outcome?.kind === 'practice') return [];
      const why = outcome?.message ?? 'Nothing came back from WhatsApp.';
      return [{ person, text: outcome?.kind === 'failed' ? `It may not have reached ${person.name}. ${why}` : `Not sent to ${person.name}. ${why}` }];
    });
    if (missed.length === 0) return onDone();
    const text = missed.map((miss) => miss.text).join(' ');
    setPicked(missed.map((miss) => miss.person));
    setProblem(text);
    if (missed.length < picked.length) onProblem?.(text);
  };

  const onKey = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (rows.length > 0) setActive((at + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      // Enter ticks the highlighted person. With Cmd or Ctrl it sends, the way a message does.
      if (event.metaKey || event.ctrlKey) return void send();
      const person = rows[at];
      if (!person) return;
      toggle(person);
      if (searching) setTyped('');
    } else if (event.key === 'Backspace' && typed === '' && picked.length > 0) {
      setPicked(picked.slice(0, -1));
    } else if (event.key === 'Escape') {
      // Escape steps back one thing at a time and never skips the photo from here.
      event.stopPropagation();
      if (typed) setTyped('');
      else onBack();
    }
  };

  const names = picked.length === 1 ? picked[0]!.name : `${picked.length} people`;

  return (
    <div className="people" ref={box} role="group" aria-label="Forward to">
      <div className="people-find">
        {picked.map((person) => (
          <button key={person.phone} type="button" className="people-chosen" disabled={busy} onClick={() => toggle(person)} aria-label={`Remove ${person.name}`}>
            <span className="clip">{person.name}</span>
            <span aria-hidden="true">×</span>
          </button>
        ))}
        <input
          type="text"
          role="combobox"
          aria-label="Search people"
          aria-expanded="true"
          aria-controls={`${id}-rows`}
          aria-activedescendant={rows[at] ? `${id}-${at}` : undefined}
          placeholder={picked.length > 0 ? 'Add someone' : 'Search people'}
          value={typed}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          disabled={busy}
          onChange={(event) => {
            setTyped(event.target.value);
            setActive(0);
          }}
          onKeyDown={onKey}
        />
      </div>
      <ul id={`${id}-rows`} ref={rowsBox} className="people-rows" role="listbox" aria-label="People" aria-multiselectable="true">
        {rows.map((person, index) => {
          const chosen = picked.some((one) => one.phone === person.phone);
          const had = has.has(person.phone);
          return (
            <Fragment key={person.phone}>
              {recent > 0 && index === 0 && (
                <li role="presentation" className="people-head">
                  Recent
                </li>
              )}
              {recent > 0 && index === recent && (
                <li role="presentation" className="people-head">
                  Everyone
                </li>
              )}
              <li
                id={`${id}-${index}`}
                role="option"
                aria-selected={chosen}
                aria-disabled={had || undefined}
                className={`${index === at ? 'is-active' : ''}${chosen ? ' is-chosen' : ''}${had ? ' is-had' : ''}`}
                // Keeps the typing place in the search box while people are ticked with the mouse.
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => setActive(index)}
                onClick={() => toggle(person)}
              >
                <i className="tick" aria-hidden="true" />
                <Avatar name={person.name} picture={{ accountId, kind: 'user', id: person.phone }} small />
                <span className="clip">{person.name}</span>
                <span className="people-phone num">{had ? 'Has it' : shownPhone(person.phone)}</span>
              </li>
            </Fragment>
          );
        })}
        {list && rows.length === 0 && (
          <li role="presentation" className="people-none">
            {searching ? `Nobody called “${typed.trim()}”.` : 'No contacts yet. They come from WhatsApp once the account has connected. People can also be added in Settings.'}
          </li>
        )}
        {more > 0 && (
          <li role="presentation" className="people-none">
            {more} more. Type a name to find them.
          </li>
        )}
      </ul>
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <div className="people-actions">
        <button type="button" className="btn" disabled={busy} onClick={onBack}>
          Back
        </button>
        <button type="button" className="btn btn-strong" disabled={busy || picked.length === 0} onClick={() => void send()}>
          <span className="clip">{busy ? 'Forwarding…' : picked.length === 0 ? 'Forward' : `Forward to ${names}`}</span>
        </button>
      </div>
    </div>
  );
}

/**
 * The reply box. It starts with what Dibs would say ("Sold", or "Sold 1 2"
 * for numbered figures) and the person can change it to anything before
 * sending. Nothing is sent until they press Send or Enter in the box.
 */
export function ClaimBox({
  accountId,
  prompt,
  practice,
  compact = false,
  hidden = false,
  onForward,
  onProblem,
}: {
  /** The account the item was posted to, and so the one that would reply. */
  accountId: string;
  prompt: PromptView;
  practice: boolean;
  /** On the card: short button names and no caption above the box. */
  compact?: boolean;
  /** Kept out of sight, with what was typed, while someone is being chosen to forward to. */
  hidden?: boolean;
  /** Opens the choice of who to forward the photo to instead of answering. */
  onForward?: () => void;
  /** Called with why nothing was sent, when the prompt has closed. */
  onProblem?: (problem: string | null) => void;
}) {
  const id = useId();
  const [text, setText] = useState(prompt.suggestedText);
  /** The suggestion that was showing when the person started typing, if they have. */
  const [basis, setBasis] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  // Follow the suggestion as figures are taken, until the person types their own.
  useEffect(() => {
    if (basis === null) setText(prompt.suggestedText);
  }, [prompt.suggestedText, basis]);

  const send = async () => {
    setBusy(true);
    setProblem(null);
    onProblem?.(null);
    const outcome = await dibs().approve(accountId, prompt.id, text);
    setBusy(false);
    if (outcome.kind === 'refused') {
      const fixable = outcome.reason === 'no-text' || outcome.reason === 'text-too-long';
      if (fixable) setProblem(REFUSAL_TEXT[outcome.reason]);
      else onProblem?.(`Not sent. ${REFUSAL_TEXT[outcome.reason]}`);
    }
    if (outcome.kind === 'failed') onProblem?.('Your reply may not have been posted. Check the group.');
  };

  const moved = basis !== null && basis !== prompt.suggestedText && text.trim() !== prompt.suggestedText;
  const sendName = practice ? 'Send (practice)' : 'Send reply';

  return (
    <form
      className={compact ? 'claim is-compact' : 'claim'}
      hidden={hidden}
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void send();
      }}
    >
      <label htmlFor={id} className={compact ? 'sr-only' : undefined}>
        Your reply
      </label>
      <input
        id={id}
        type="text"
        className="claim-text"
        value={text}
        maxLength={MAX_CLAIM_LENGTH}
        autoComplete="off"
        spellCheck={false}
        disabled={busy}
        onChange={(event) => {
          if (basis === null) setBasis(prompt.suggestedText);
          setText(event.target.value);
        }}
      />
      {moved && (
        <p className="claim-hint">
          Things changed. Dibs would now say “{prompt.suggestedText}”.{' '}
          <button
            type="button"
            className="link"
            onClick={() => {
              setBasis(null);
              setText(prompt.suggestedText);
            }}
          >
            Use that
          </button>
        </p>
      )}
      {problem && (
        <p className="problem" role="alert">
          {problem}
        </p>
      )}
      <div className="claim-actions">
        {onForward && (
          <button type="button" className="btn" disabled={busy} onClick={onForward}>
            Forward
          </button>
        )}
        <button type="button" className="btn" disabled={busy} onClick={() => void dibs().decline(accountId, prompt.id)}>
          {prompt.asked ? 'Cancel' : 'Skip'}
        </button>
        {/* In practice the button is hollow, like the dot a practice reply leaves in the feed. */}
        <button type="submit" className={practice ? 'btn btn-claim is-practice' : 'btn btn-claim'} disabled={busy || !text.trim()} aria-label={compact ? sendName : undefined}>
          {busy ? 'Sending…' : compact ? 'Send' : sendName}
        </button>
      </div>
    </form>
  );
}
