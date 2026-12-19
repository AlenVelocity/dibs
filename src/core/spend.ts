import { z } from 'zod';

/**
 * What Dibs has spent by itself today. The person sets the most it may spend
 * in a day, and this is what that limit is held against.
 *
 * Only replies Dibs sent without asking count. A reply the person sent
 * themselves, by pressing Send, never does. It is kept in its own file so it
 * is still right after the app is closed and opened again, and a day is the
 * person's own day, midnight to midnight where they are.
 *
 * Practice replies are counted apart from real ones, so a practice run shows
 * the limit working without using up any of the real day.
 */

const EntrySchema = z.object({
  at: z.number(),
  amount: z.number().min(0),
  practice: z.boolean(),
  itemId: z.string(),
  groupId: z.string(),
  text: z.string(),
});

export const SpendFileSchema = z.object({
  version: z.literal(1),
  entries: z.array(EntrySchema).default([]),
  /** Set while Dibs is not replying by itself although the switch is on: after a reply that may not have been posted, or because the person paused it. */
  stopped: z.object({ at: z.number(), why: z.enum(['failed', 'paused']) }).nullable().default(null),
  /** The day on which the limit last kept Dibs from replying, so that is said once a day. */
  limitDay: z.string().nullable().default(null),
});

export type SpendEntry = z.infer<typeof EntrySchema>;
export type SpendFile = z.infer<typeof SpendFileSchema>;
export type Stopped = NonNullable<SpendFile['stopped']>;

/** The person's own day, as YYYY-MM-DD. Midnight is theirs, not Greenwich's. */
export function localDay(ms: number): string {
  const date = new Date(ms);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

export interface SpendLedgerOptions {
  /** What was kept from before, if anything. */
  load?: () => SpendFile | null;
  /** Called with the whole file each time it changes. */
  save?: (file: SpendFile) => void;
  now?: () => number;
}

/** An amount set aside for a reply that is on its way. It counts until the reply is known to have gone or not. */
export interface Hold {
  amount: number;
  practice: boolean;
}

export class SpendLedger {
  private readonly save: (file: SpendFile) => void;
  private readonly now: () => number;
  private readonly holds = new Set<Hold>();
  private file: SpendFile;

  constructor(options: SpendLedgerOptions = {}) {
    this.save = options.save ?? (() => {});
    this.now = options.now ?? Date.now;
    this.file = options.load?.() ?? { version: 1, entries: [], stopped: null, limitDay: null };
  }

  /** What has gone today, and in how many replies. */
  today(practice: boolean): { total: number; count: number } {
    const day = localDay(this.now());
    const entries = this.file.entries.filter((entry) => entry.practice === practice && localDay(entry.at) === day);
    return { total: entries.reduce((sum, entry) => sum + entry.amount, 0), count: entries.length };
  }

  /** What is left of `limit` today, counting replies that are on their way. Never below zero. */
  left(limit: number, practice: boolean): number {
    let held = 0;
    for (const hold of this.holds) if (hold.practice === practice) held += hold.amount;
    return Math.max(0, limit - this.today(practice).total - held);
  }

  /** Sets an amount aside before the reply is sent, so two photos at once cannot both spend the same room. */
  hold(amount: number, practice: boolean): Hold {
    const hold = { amount, practice };
    this.holds.add(hold);
    return hold;
  }

  /** The reply went, so it is written down. Or it did not, and `entry` is null: the amount is free again. */
  settle(hold: Hold, entry: SpendEntry | null): void {
    this.holds.delete(hold);
    if (!entry) return;
    // Yesterday's are of no more use once today has begun.
    const day = localDay(this.now());
    this.file.entries = [...this.file.entries.filter((kept) => localDay(kept.at) === day), entry];
    this.write();
  }

  get stopped(): Stopped | null {
    return this.file.stopped;
  }

  /** Stops replying by itself until `resume`. The switch and the prices stay as they are. */
  stop(why: Stopped['why']): void {
    // A stop after a failed reply is not replaced by a pause: the reason it stopped still needs looking at.
    if (this.file.stopped?.why === 'failed') return;
    this.file.stopped = { at: this.now(), why };
    this.write();
  }

  resume(): void {
    if (!this.file.stopped) return;
    this.file.stopped = null;
    this.write();
  }

  /** True when the limit already kept Dibs from replying today. */
  get limitReachedToday(): boolean {
    return this.file.limitDay === localDay(this.now());
  }

  /** Notes that the limit kept Dibs from replying. True the first time each day, so it is said once. */
  noteLimit(): boolean {
    if (this.limitReachedToday) return false;
    this.file.limitDay = localDay(this.now());
    this.write();
    return true;
  }

  private write(): void {
    this.save(structuredClone(this.file));
  }
}
