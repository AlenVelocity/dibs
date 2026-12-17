import { createHash } from 'node:crypto';
import type { Profile } from './interests.ts';
import type { ItemImage } from './types.ts';
import { buildSystemPrompt } from './vision/prompt.ts';
import type { VisionProvider, VisionUsage, VisionVerdict } from './vision/provider.ts';

export type ClassifyResult =
  | { status: 'ok'; verdict: VisionVerdict; cached: boolean; ms: number; usage: VisionUsage | null }
  | { status: 'over-limit' }
  | { status: 'error'; message: string };

export interface ClassifierOptions {
  provider: VisionProvider;
  /** How many photos may be checked at once. A lot arrives as a burst. */
  maxConcurrent?: number;
  maxChecksPerDay: () => number;
  now?: () => number;
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/**
 * Runs the vision step with the guards that keep it cheap: the same photo is
 * never checked twice for the same interests, only a few run at once, and a
 * daily cap stops a runaway loop from spending money.
 */
export class Classifier {
  private readonly provider: VisionProvider;
  private readonly maxConcurrent: number;
  private readonly maxChecksPerDay: () => number;
  private readonly now: () => number;
  private readonly cache = new Map<string, VisionVerdict>();
  private readonly waiting: (() => void)[] = [];
  private running = 0;
  private day = '';
  private checksToday = 0;
  private spentUsd = 0;

  constructor(options: ClassifierOptions) {
    this.provider = options.provider;
    this.maxConcurrent = options.maxConcurrent ?? 6;
    this.maxChecksPerDay = options.maxChecksPerDay;
    this.now = options.now ?? Date.now;
  }

  get stats(): { checksToday: number; spentUsd: number; provider: string } {
    this.rollDay();
    return { checksToday: this.checksToday, spentUsd: this.spentUsd, provider: this.provider.id };
  }

  async classify(image: ItemImage, profile: Profile, caption: string | null = null): Promise<ClassifyResult> {
    const key = createHash('sha256')
      .update(this.provider.id)
      .update(buildSystemPrompt(profile))
      .update(caption ?? '')
      .update('\0')
      .update(image.bytes)
      .digest('hex');
    const hit = this.cache.get(key);
    if (hit) return { status: 'ok', verdict: hit, cached: true, ms: 0, usage: null };

    this.rollDay();
    if (this.checksToday >= this.maxChecksPerDay()) return { status: 'over-limit' };
    this.checksToday += 1;

    await this.acquire();
    const started = this.now();
    try {
      const { verdict, usage } = await this.provider.classify({ image, profile, caption });
      this.cache.set(key, verdict);
      if (usage) this.spentUsd += usage.costUsd;
      return { status: 'ok', verdict, cached: false, ms: this.now() - started, usage };
    } catch (error) {
      return { status: 'error', message: error instanceof Error ? error.message : String(error) };
    } finally {
      this.release();
    }
  }

  private rollDay(): void {
    const today = dayOf(this.now());
    if (today !== this.day) {
      this.day = today;
      this.checksToday = 0;
    }
  }

  private acquire(): Promise<void> {
    if (this.running < this.maxConcurrent) {
      this.running += 1;
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiting.push(resolve));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.running -= 1;
  }
}
