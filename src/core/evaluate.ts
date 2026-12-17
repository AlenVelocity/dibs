import { decide } from './decide.ts';
import type { Profile } from './interests.ts';
import type { BestMatch, ItemImage } from './types.ts';
import { describeVerdict, type VisionProvider } from './vision/provider.ts';

/** One labelled photo: would the person have wanted a prompt for it? */
export interface EvalSample {
  name: string;
  image: ItemImage;
  expect: 'wanted' | 'other';
  /** Which interest it belongs to, when known, to check the series as well. */
  interestId?: string;
}

export interface EvalResult {
  name: string;
  expect: 'wanted' | 'other';
  /** match: a prompt would show. maybe: marked quietly. skip: ignored. */
  outcome: 'match' | 'maybe' | 'skip' | 'error';
  best: BestMatch | null;
  identified: string | null;
  /** Null when the sample did not say which series it belongs to. */
  seriesRight: boolean | null;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  error: string | null;
}

export interface EvalReport {
  provider: string;
  wanted: { total: number; prompted: number; quiet: number; missed: number; errors: number; wrongSeries: number };
  other: { total: number; prompted: number; quiet: number; skipped: number; errors: number };
  /** Share of wanted photos that would have raised a prompt. */
  recall: number | null;
  /** Share of unwanted photos that would have raised a prompt anyway. */
  falsePromptRate: number | null;
  latencyMs: { median: number; p90: number } | null;
  tokens: { input: number; output: number };
  costUsd: number;
  costPer1000Usd: number | null;
  results: EvalResult[];
}

export interface EvaluateOptions {
  provider: VisionProvider;
  profile: Profile;
  concurrency?: number;
  now?: () => number;
  onResult?: (result: EvalResult, done: number, total: number) => void;
}

function percentile(sorted: number[], share: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * share) - 1));
  return sorted[index] ?? 0;
}

/**
 * Runs labelled photos through a vision step and the same decision the app
 * makes, and counts how often the person would have been asked correctly.
 */
export async function evaluate(samples: EvalSample[], options: EvaluateOptions): Promise<EvalReport> {
  const now = options.now ?? (() => performance.now());
  const results: EvalResult[] = new Array<EvalResult>(samples.length);
  let next = 0;
  let done = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      const sample = samples[index];
      if (!sample) return;

      const started = now();
      let result: EvalResult;
      try {
        const response = await options.provider.classify({ image: sample.image, profile: options.profile });
        const decision = decide(response.verdict, options.profile);
        result = {
          name: sample.name,
          expect: sample.expect,
          outcome: decision.outcome,
          best: decision.best,
          identified: describeVerdict(response.verdict),
          seriesRight: sample.interestId && decision.best ? decision.best.interestId === sample.interestId : null,
          latencyMs: now() - started,
          inputTokens: response.usage?.inputTokens ?? 0,
          outputTokens: response.usage?.outputTokens ?? 0,
          costUsd: response.usage?.costUsd ?? 0,
          error: null,
        };
      } catch (error) {
        result = {
          name: sample.name,
          expect: sample.expect,
          outcome: 'error',
          best: null,
          identified: null,
          seriesRight: null,
          latencyMs: now() - started,
          inputTokens: 0,
          outputTokens: 0,
          costUsd: 0,
          error: error instanceof Error ? error.message : String(error),
        };
      }
      results[index] = result;
      done += 1;
      options.onResult?.(result, done, samples.length);
    }
  };

  const workers = Math.max(1, Math.min(options.concurrency ?? 4, samples.length));
  await Promise.all(Array.from({ length: workers }, worker));

  const count = (expect: 'wanted' | 'other', outcome: EvalResult['outcome']) =>
    results.filter((result) => result.expect === expect && result.outcome === outcome).length;
  const wantedTotal = results.filter((result) => result.expect === 'wanted').length;
  const otherTotal = results.length - wantedTotal;
  const answered = results.filter((result) => result.outcome !== 'error');
  const latencies = answered.map((result) => result.latencyMs).sort((a, b) => a - b);
  const costUsd = results.reduce((sum, result) => sum + result.costUsd, 0);

  return {
    provider: options.provider.id,
    wanted: {
      total: wantedTotal,
      prompted: count('wanted', 'match'),
      quiet: count('wanted', 'maybe'),
      missed: count('wanted', 'skip'),
      errors: count('wanted', 'error'),
      wrongSeries: results.filter((result) => result.expect === 'wanted' && result.seriesRight === false).length,
    },
    other: {
      total: otherTotal,
      prompted: count('other', 'match'),
      quiet: count('other', 'maybe'),
      skipped: count('other', 'skip'),
      errors: count('other', 'error'),
    },
    recall: wantedTotal > 0 ? count('wanted', 'match') / wantedTotal : null,
    falsePromptRate: otherTotal > 0 ? count('other', 'match') / otherTotal : null,
    latencyMs: latencies.length > 0 ? { median: percentile(latencies, 0.5), p90: percentile(latencies, 0.9) } : null,
    tokens: {
      input: results.reduce((sum, result) => sum + result.inputTokens, 0),
      output: results.reduce((sum, result) => sum + result.outputTokens, 0),
    },
    costUsd,
    costPer1000Usd: answered.length > 0 && costUsd > 0 ? (costUsd / answered.length) * 1000 : null,
    results,
  };
}
