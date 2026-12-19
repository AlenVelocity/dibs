import { useEffect, useRef, useState, type JSX } from 'react';

interface CommitProps<T> {
  value: T;
  onCommit: (value: T) => void;
  id?: string;
  placeholder?: string;
  'aria-label'?: string;
}

/** A text input that keeps what is typed locally and saves on blur or Enter. */
export function TextCommit({ value, onCommit, live, ...rest }: CommitProps<string> & { live?: boolean; maxLength?: number; autoFocus?: boolean }) {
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
          } else if (event.key === 'Escape' && text !== shown) {
            // Escape puts the old number back. With nothing changed it is left for the row to close on.
            event.preventDefault();
            setText(shown);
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

const sameEntry = (a: string, b: string): boolean => a.toLocaleLowerCase() === b.toLocaleLowerCase();

/**
 * A short list typed into one box: each entry is a token with its own remove
 * button, and there is no Add button. Enter or a comma adds what is typed, and
 * so does leaving the box. An entry that is already there is not added twice.
 */
export function TokenField({
  value,
  onCommit,
  id,
  placeholder,
  'aria-label': label,
}: {
  value: string[];
  onCommit: (next: string[]) => void;
  id?: string;
  placeholder?: string;
  'aria-label'?: string;
}): JSX.Element {
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);

  /** Adds every new entry among `typed` in one go, so pasting "a, b" saves once. */
  const add = (typed: string[]) => {
    const next = [...value];
    for (const part of typed) {
      const entry = part.trim();
      if (entry && !next.some((kept) => sameEntry(kept, entry))) next.push(entry);
    }
    if (next.length > value.length) onCommit(next);
  };

  return (
    <div
      className="tokens"
      // Anywhere in the box that is not a token is the place to type.
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        input.current?.focus();
      }}
      // Leaving the box adds what is typed. Moving to a remove button inside it is not leaving.
      onBlur={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        add([text]);
        setText('');
      }}
    >
      {value.map((entry) => (
        <span className="token" key={entry}>
          <span>{entry}</span>
          <button type="button" aria-label={`Remove ${entry}`} onClick={() => onCommit(value.filter((kept) => kept !== entry))}>
            ×
          </button>
        </span>
      ))}
      <input
        ref={input}
        type="text"
        id={id}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        value={text}
        onChange={(event) => {
          const parts = event.target.value.split(',');
          // Everything before the last comma is finished. What follows it is still being typed.
          const rest = parts.pop() ?? '';
          if (parts.length > 0) add(parts);
          setText(parts.length > 0 ? rest.trimStart() : rest);
        }}
        onKeyDown={(event) => {
          // Enter while a word is being composed belongs to the keyboard, not to the list.
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter') {
            event.preventDefault();
            add([text]);
            setText('');
          } else if (event.key === 'Backspace' && text === '' && value.length > 0) {
            event.preventDefault();
            onCommit(value.slice(0, -1));
          } else if (event.key === 'Escape' && text !== '') {
            // Escape clears the word first. With nothing typed it is left for the row to close on.
            event.preventDefault();
            event.stopPropagation();
            setText('');
          }
        }}
      />
    </div>
  );
}

/** While `active`, Escape calls `onEscape`, unless something nearer already used the key. */
export function useEscape(active: boolean, onEscape: () => void): void {
  const latest = useRef(onEscape);
  useEffect(() => {
    latest.current = onEscape;
  });
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) latest.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);
}
