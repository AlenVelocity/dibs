import { z } from 'zod';

/**
 * Profile pictures of the account's groups and people, kept on this computer.
 *
 * Nothing is fetched ahead of time. A picture is asked for the first time it
 * is about to be shown, one at a time with a pause between, so opening a list
 * of hundreds does not turn into hundreds of requests at once. What comes
 * back, including "there is none", is remembered for days.
 */

export type PictureKind = 'group' | 'user';

/** What a picture belongs to: a group's id, or a person's number, digits only. */
export const pictureKey = (kind: PictureKind, id: string): string => `${kind === 'group' ? 'g' : 'u'}:${id}`;

/** A kept picture is asked for again after this long, in case it changed. */
export const PICTURE_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** "No picture" is asked about again sooner: people add one, or start sharing it. */
export const NO_PICTURE_KEPT_MS = 2 * 24 * 60 * 60 * 1000;
/** After a request that could not be made at all, that picture is left alone for this long. */
const RETRY_AFTER_MS = 60 * 1000;
/** Pictures waiting to be asked for. Scrolling past more than this drops the ones seen longest ago. */
const MAX_WAITING = 60;
const MAX_BYTES = 512 * 1024;

export const PictureIndexSchema = z.record(z.string(), z.object({ at: z.number(), has: z.boolean() })).catch({});
export type PictureIndex = z.infer<typeof PictureIndexSchema>;

export interface PictureStoreOptions {
  /** What is remembered from earlier runs. */
  index: PictureIndex;
  saveIndex: (index: PictureIndex) => void;
  read: (key: string) => Uint8Array | null;
  write: (key: string, bytes: Uint8Array) => void;
  remove: (key: string) => void;
  /**
   * Asks for one picture. Null means there is none, or it is not shown to this
   * account. Throwing means it could not be asked, and it is tried again later.
   */
  fetch: (key: string) => Promise<Uint8Array | null>;
  /** False while there is no connection to ask over. */
  ready: () => boolean;
  /** A picture arrived, changed or went away, so whatever shows it should look again. */
  onChange: (key: string) => void;
  now?: () => number;
  /** The pause between two requests. */
  gapMs?: number;
  /** How often to look again for a connection while pictures are waiting for one. */
  waitMs?: number;
}

export class PictureStore {
  private readonly options: PictureStoreOptions;
  private readonly now: () => number;
  private readonly gapMs: number;
  private readonly waitMs: number;
  private readonly index: PictureIndex;
  private readonly held = new Map<string, Uint8Array>();
  private readonly failed = new Map<string, number>();
  /** Newest last. The picture wanted most recently is fetched first: it is the one on screen. */
  private waiting: string[] = [];
  /** The one being asked for right now, if any. */
  private asking: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Whether the timer is the pause after a request, which `resume` must not cut short. */
  private resting = false;
  private stopped = false;

  constructor(options: PictureStoreOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
    this.gapMs = options.gapMs ?? 300;
    this.waitMs = options.waitMs ?? 2000;
    this.index = { ...options.index };
  }

  /**
   * The picture for `key` if one is kept, else null. Asking is also how a
   * picture gets fetched: one that is unknown or old is queued.
   */
  get(key: string): Uint8Array | null {
    const known = this.index[key];
    const age = known ? this.now() - known.at : Infinity;
    if (!known || age > (known.has ? PICTURE_KEPT_MS : NO_PICTURE_KEPT_MS)) this.want(key);
    if (!known?.has) return null;
    const held = this.held.get(key) ?? this.options.read(key);
    if (held) this.held.set(key, held);
    return held;
  }

  /**
   * Carries on with what is waiting, at once. Without this it still carries
   * on by itself, a moment after the connection is back.
   */
  resume(): void {
    if (this.timer && !this.resting) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pump();
  }

  /** For good: nothing more is fetched or written. */
  stop(): void {
    this.stopped = true;
    this.waiting = [];
    if (this.timer) clearTimeout(this.timer);
  }

  private want(key: string): void {
    if (this.stopped || this.asking === key || this.waiting.includes(key)) return;
    if (this.now() - (this.failed.get(key) ?? -Infinity) < RETRY_AFTER_MS) return;
    this.waiting.push(key);
    if (this.waiting.length > MAX_WAITING) this.waiting.shift();
    this.pump();
  }

  private pump(): void {
    if (this.asking !== null || this.timer || this.stopped || this.waiting.length === 0) return;
    if (!this.options.ready()) {
      // Nothing to ask over yet. Looks again shortly, so nothing depends on being told the connection is back.
      this.later(this.waitMs, false);
      return;
    }
    const key = this.waiting.pop()!;
    this.asking = key;
    void this.fetch(key).finally(() => {
      this.asking = null;
      if (!this.stopped) this.later(this.gapMs, true);
    });
  }

  private later(ms: number, resting: boolean): void {
    this.resting = resting;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.pump();
    }, ms);
  }

  private async fetch(key: string): Promise<void> {
    let bytes: Uint8Array | null;
    try {
      bytes = await this.options.fetch(key);
    } catch {
      this.failed.set(key, this.now());
      return;
    }
    if (this.stopped) return;
    if (bytes && (bytes.length === 0 || bytes.length > MAX_BYTES)) bytes = null;
    const had = this.index[key]?.has === true;
    this.index[key] = { at: this.now(), has: bytes !== null };
    if (bytes) {
      this.held.set(key, bytes);
      this.options.write(key, bytes);
    } else {
      this.held.delete(key);
      if (had) this.options.remove(key);
    }
    this.options.saveIndex({ ...this.index });
    if (bytes || had) this.options.onChange(key);
  }
}
