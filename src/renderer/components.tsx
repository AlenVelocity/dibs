import { useEffect, useId, useState } from 'react';
import { MAX_CLAIM_LENGTH } from '../core/listing.ts';
import { confidenceRank, REFUSAL_TEXT, type Confidence, type FigureView, type ItemView, type PromptView } from '../core/types.ts';
import { mediaUrl } from '../shared/api.ts';
import { figureName, priceLabel } from '../shared/naming.ts';
import { dibs } from './state.ts';

export { figureName, itemName, priceLabel, saleSentence } from '../shared/naming.ts';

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

/** A group or an account as a pin badge with its initials. Colour and tilt come from the name, so they stay the same. */
export function Avatar({ name }: { name: string }) {
  const words = name.split(/\s+/).map((word) => Array.from(word).find((letter) => /[\p{L}\p{N}]/u.test(letter)) ?? '');
  const initials = words.filter(Boolean).slice(0, 2).join('').toLocaleUpperCase() || '#';
  let hash = 0;
  for (const letter of name) hash = (hash * 31 + letter.codePointAt(0)!) % 9973;
  return (
    <span
      className="avatar"
      style={{ '--hue': HUES[hash % HUES.length], '--tilt': `${TILTS[hash % TILTS.length]}deg` } as React.CSSProperties}
      aria-hidden="true"
    >
      {initials}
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
      <img src={mediaUrl(item.imageId)} alt={item.identified ?? 'Figure posted for sale'} draggable={false} />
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

/** Every figure in a photo, by number. */
export function FigureList({ item }: { item: ItemView }) {
  return (
    <ol className="figures" aria-label="Figures in this photo">
      {item.figures.map((figure) => {
        const note = figureNote(figure);
        return (
          <li key={figure.number} className={note && note !== 'Yours' ? 'is-gone' : undefined}>
            <Mark figure={figure} />
            <span className="figure-name">{figureName(figure)}</span>
            {figure.best && figure.outcome !== 'skip' && !note && <Studs level={figure.best.confidence} />}
            {note ? <span className="figure-note">{note}</span> : figure.price !== null && <span className="figure-price num">{figure.price}</span>}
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
  if (item.missed) return { label: 'Missed', kind: 'missed' };
  if (item.availability === 'removed') return { label: 'Removed', kind: 'plain' };
  if (item.availability === 'claimed-by-other') return { label: 'Gone', kind: 'plain' };
  if (item.promptState === 'declined') return { label: 'Skipped', kind: 'plain' };
  return null;
}

/** One sentence on where an item stands. */
export function itemStanding(item: ItemView): string {
  if (item.claim?.kind === 'sent') return `You claimed it. Dibs replied “${item.claim.text}”.`;
  if (item.claim?.kind === 'practice') return `Practice claim. Dibs would have replied “${item.claim.text}”; nothing was sent.`;
  if (item.claim?.kind === 'failed') return 'Your reply may not have been posted. Check the group.';
  if (item.claim?.kind === 'refused') return item.note ?? 'Nothing was sent.';
  if (item.availability === 'claimed-by-me') return 'You claimed it from another device.';
  if (item.missed) return item.figures.length > 1 && item.availability === 'open' ? 'Missed. The ones you wanted went to another buyer.' : 'Missed. Another buyer claimed it first.';
  if (item.availability === 'claimed-by-other') return 'Someone else claimed it.';
  if (item.availability === 'removed') return 'The seller removed it.';
  if (item.promptState === 'open') return 'Waiting for your answer.';
  if (item.promptState === 'declined') return 'You skipped it.';
  if (item.promptState === 'expired') return 'The prompt timed out. Nothing was sent.';
  if (item.status === 'maybe') return 'A weak match, so Dibs did not interrupt you.';
  if (item.status === 'skip') return item.note ?? 'Not on your list.';
  if (item.status === 'checking') return 'Dibs is looking at the photo.';
  return item.note ?? 'Still available.';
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
  onProblem,
}: {
  /** The account the item was posted to, and so the one that would reply. */
  accountId: string;
  prompt: PromptView;
  practice: boolean;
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

  return (
    <form
      className="claim"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy) void send();
      }}
    >
      <label htmlFor={id}>Your reply</label>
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
        <button type="button" className="btn" disabled={busy} onClick={() => void dibs().decline(accountId, prompt.id)}>
          {prompt.asked ? 'Cancel' : 'Skip'}
        </button>
        <button type="submit" className="btn btn-claim" disabled={busy || !text.trim()}>
          {busy ? 'Sending…' : practice ? 'Send (practice)' : 'Send reply'}
        </button>
      </div>
    </form>
  );
}
