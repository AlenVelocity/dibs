import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEMO_FIGURES, demoImages } from '../../src/core/demo.ts';
import { evaluate, type EvalSample } from '../../src/core/evaluate.ts';
import type { VisionProvider } from '../../src/core/vision/provider.ts';
import { StubVisionProvider } from '../../src/core/vision/stub.ts';
import { loadSamples, summarise } from '../../src/eval/run.ts';
import { jrpgProfile } from './helpers.ts';

const WANTED: Record<string, string> = { cloud: 'ff7', pikachu: 'pokemon', sephiroth: 'ff7', squall: 'ff8', link: 'zelda', joker: 'persona', jackfrost: 'smt' };

function demoSamples(): { samples: EvalSample[]; vision: StubVisionProvider } {
  const images = demoImages();
  const vision = new StubVisionProvider();
  const samples = DEMO_FIGURES.map((figure): EvalSample => {
    const image = images.get(figure.key)!;
    vision.learn(image.bytes, figure.truth);
    const interestId = WANTED[figure.key];
    return interestId ? { name: figure.key, image, expect: 'wanted', interestId } : { name: figure.key, image, expect: 'other' };
  });
  return { samples, vision };
}

describe('vision evaluation', () => {
  it('counts prompts, quiet marks and misses the way the app would decide them', async () => {
    const { samples, vision } = demoSamples();
    const report = await evaluate(samples, { provider: vision, profile: jrpgProfile() });

    expect(report.wanted).toEqual({ total: 7, prompted: 6, quiet: 1, missed: 0, errors: 0, wrongSeries: 0 });
    expect(report.other).toEqual({ total: 5, prompted: 0, quiet: 0, skipped: 5, errors: 0 });
    expect(report.recall).toBeCloseTo(6 / 7);
    expect(report.falsePromptRate).toBe(0);
    expect(report.results.map((result) => result.name)).toEqual(samples.map((sample) => sample.name));
    expect(report.results.find((result) => result.name === 'squall')).toMatchObject({ outcome: 'maybe', seriesRight: true });
    expect(vision.calls).toBe(12);
  });

  it('uses the person\'s own list: a series they dropped becomes a false prompt if still asked about', async () => {
    const { samples, vision } = demoSamples();
    const profile = jrpgProfile();
    profile.interests.find((interest) => interest.id === 'pokemon')!.enabled = false;
    const report = await evaluate(samples, { provider: vision, profile });
    expect(report.results.find((result) => result.name === 'pikachu')).toMatchObject({ outcome: 'skip', best: null });
    expect(report.wanted.missed).toBe(1);
  });

  it('reports mistakes, wrong series, failures, time and cost', async () => {
    const jpeg = (n: number) => ({ mime: 'image/jpeg', bytes: new Uint8Array([255, 216, n]) });
    const samples: EvalSample[] = [
      { name: 'wanted/ff7/a.jpg', image: jpeg(1), expect: 'wanted', interestId: 'ff7' },
      { name: 'wanted/ff7/b.jpg', image: jpeg(2), expect: 'wanted', interestId: 'ff7' },
      { name: 'other/c.jpg', image: jpeg(3), expect: 'other' },
      { name: 'other/d.jpg', image: jpeg(4), expect: 'other' },
    ];
    const match = (interestId: string) => ({
      forSale: true,
      numbered: false,
      sale: 'single' as const,
      figures: [{ number: 1, crossedOut: false, identified: 'a figure', matches: [{ interestId, character: null, confidence: 'certain' as const, reason: '' }] }],
    });
    let clock = 0;
    const provider: VisionProvider = {
      id: 'fake',
      classify: async ({ image }) => {
        clock += 1000;
        const n = image.bytes[2];
        if (n === 4) throw new Error('boom');
        return { verdict: match(n === 1 ? 'ff8' : 'ff7'), usage: { inputTokens: 1000, outputTokens: 100, costUsd: 0.0003 } };
      },
    };
    const seen: number[] = [];
    const report = await evaluate(samples, { provider, profile: jrpgProfile(), concurrency: 1, now: () => clock, onResult: (_r, done) => seen.push(done) });

    expect(report.wanted).toMatchObject({ prompted: 2, wrongSeries: 1 });
    expect(report.other).toMatchObject({ prompted: 1, errors: 1 });
    expect(report.falsePromptRate).toBe(0.5);
    expect(report.results[3]).toMatchObject({ outcome: 'error', error: 'boom' });
    expect(report.latencyMs).toEqual({ median: 1000, p90: 1000 });
    expect(report.tokens).toEqual({ input: 3000, output: 300 });
    expect(report.costUsd).toBeCloseTo(0.0009);
    expect(report.costPer1000Usd).toBeCloseTo(0.3);
    expect(seen).toEqual([1, 2, 3, 4]);

    const text = summarise(report);
    expect(text).toContain('asked by mistake 1  (50%)');
    expect(text).toContain('wrong series     1');
    expect(text).toContain('other/d.jpg: error, boom');
    expect(text).toContain('about $0.30 per 1,000 photos');
  });

  it('reads a folder of sorted photos and ignores other files', () => {
    const folder = mkdtempSync(join(tmpdir(), 'dibs-eval-'));
    mkdirSync(join(folder, 'wanted', 'ff7'), { recursive: true });
    mkdirSync(join(folder, 'wanted', 'misc'), { recursive: true });
    mkdirSync(join(folder, 'other'));
    writeFileSync(join(folder, 'wanted', 'ff7', 'cloud.JPG'), new Uint8Array([1]));
    writeFileSync(join(folder, 'wanted', 'misc', 'link.png'), new Uint8Array([2]));
    writeFileSync(join(folder, 'other', 'goku.webp'), new Uint8Array([3]));
    writeFileSync(join(folder, 'other', 'notes.txt'), 'not a photo');
    writeFileSync(join(folder, 'other', '.DS_Store'), '');

    const samples = loadSamples(folder, jrpgProfile());
    expect(samples.map((sample) => [sample.name, sample.expect, sample.interestId, sample.image.mime])).toEqual([
      [join('wanted', 'ff7', 'cloud.JPG'), 'wanted', 'ff7', 'image/jpeg'],
      [join('wanted', 'misc', 'link.png'), 'wanted', undefined, 'image/png'],
      [join('other', 'goku.webp'), 'other', undefined, 'image/webp'],
    ]);
  });
});
