import { useEffect, useState } from 'react';

interface CommitProps<T> {
  value: T;
  onCommit: (value: T) => void;
  id?: string;
  placeholder?: string;
  'aria-label'?: string;
}

/** A text input that keeps what is typed locally and saves on blur or Enter. */
export function TextCommit({ value, onCommit, live, ...rest }: CommitProps<string> & { live?: boolean }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      type="text"
      {...rest}
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        if (live) onCommit(event.target.value);
      }}
      onBlur={() => text !== value && onCommit(text)}
      onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
    />
  );
}

const toList = (text: string): string[] =>
  text
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);

/** A comma-separated list edited as one line of text. */
export function ListCommit({ value, onCommit, ...rest }: CommitProps<string[]>) {
  return <TextCommit {...rest} value={value.join(', ')} onCommit={(text) => onCommit(toList(text))} />;
}

/**
 * A budget: a whole number, or nothing at all. It is saved on blur or Enter and
 * never while typing, so "500" is never a budget of 5 or 50 on the way.
 */
export function BudgetCommit({
  value,
  onCommit,
  onStep,
  max = 10_000_000,
  ...rest
}: CommitProps<number | null> & { max?: number; /** Move to the budget below (1) or above (-1). True if there was one. */ onStep?: (by: 1 | -1) => boolean }) {
  const shown = value === null ? '' : String(value);
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => {
    const typed = text.replace(/[,\s]/g, '');
    if (typed === '') return void (value !== null && onCommit(null));
    const parsed = Math.round(Number(typed));
    if (!Number.isFinite(parsed) || parsed < 1) return setText(shown);
    const kept = Math.min(max, parsed);
    setText(String(kept));
    if (kept !== value) onCommit(kept);
  };
  return (
    <span className="amount budget">
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        {...rest}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={commit}
        onKeyDown={(event) => {
          // Leaving the box saves it, so stepping to the next one is all Enter has to do.
          if (event.key === 'Enter') {
            if (!onStep?.(1)) event.currentTarget.blur();
          } else if (onStep && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
            event.preventDefault();
            onStep(event.key === 'ArrowDown' ? 1 : -1);
          }
        }}
      />
    </span>
  );
}

export function NumberCommit({ value, onCommit, min, max, ...rest }: CommitProps<number> & { min: number; max: number }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const parsed = Math.round(Number(text));
    if (!Number.isFinite(parsed)) return setText(String(value));
    const clamped = Math.min(max, Math.max(min, parsed));
    setText(String(clamped));
    if (clamped !== value) onCommit(clamped);
  };
  return (
    <input
      type="number"
      {...rest}
      min={min}
      max={max}
      value={text}
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
    />
  );
}
