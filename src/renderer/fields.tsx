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
