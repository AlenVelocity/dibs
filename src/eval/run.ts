/**
 * Measures how well a vision model spots the figures you collect, on photos
 * you have sorted yourself. Sends each photo to the chosen service, so it needs
 * that service's key and costs a little (about $1 per 1,000 busy multi-item
 * photos on Claude Haiku). The key comes from ANTHROPIC_API_KEY, OPENAI_API_KEY
 * or GEMINI_API_KEY.
 *
 *   npm run eval -- <folder> [--profile interests.json]
 *                            [--service anthropic|openai|google] [--model <id>]
 *                            [--limit 50] [--concurrency 4] [--dry-run]
 *
 * The folder holds two folders of photos:
 *   wanted/   figures you would want to be asked about
 *   other/    figures you would not
 * A folder inside wanted/ named after an interest id (wanted/ff7/) also checks
 * that the right series was picked.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import { evaluate, type EvalReport, type EvalSample } from '../core/evaluate.ts';
import { addStarterPack, emptyProfile, ProfileSchema, STARTER_PACKS, type Profile } from '../core/interests.ts';
import { AnthropicVisionProvider } from '../core/vision/anthropic.ts';
import { createVisionProvider } from '../core/vision/create.ts';
import { defaultModel, isVisionService, modelIds, VISION_CATALOGUE, type VisionService } from '../core/vision/models.ts';
import type { VisionProvider } from '../core/vision/provider.ts';

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const fail = (message: string): never => {
  console.error(message);
  process.exit(1);
};

function photosIn(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return photosIn(path);
    return extname(name).toLowerCase() in MIME ? [path] : [];
  });
}

export function loadSamples(folder: string, profile: Profile): EvalSample[] {
  const ids = new Set(profile.interests.map((interest) => interest.id));
  const load = (expect: 'wanted' | 'other'): EvalSample[] =>
    photosIn(join(folder, expect)).map((path) => {
      const name = relative(folder, path);
      const sub = relative(join(folder, expect), path).split(/[\\/]/)[0] ?? '';
      const sample: EvalSample = {
        name,
        expect,
        image: { mime: MIME[extname(path).toLowerCase()]!, bytes: new Uint8Array(readFileSync(path)) },
      };
      if (expect === 'wanted' && ids.has(sub)) sample.interestId = sub;
      return sample;
    });
  return [...load('wanted'), ...load('other')];
}

const percent = (share: number | null): string => (share === null ? 'n/a' : `${(share * 100).toFixed(0)}%`);

export function summarise(report: EvalReport): string {
  const { wanted, other } = report;
  const lines = [
    '',
    `Model: ${report.provider}`,
    '',
    `Wanted photos: ${wanted.total}`,
    `  asked about      ${wanted.prompted}  (${percent(report.recall)})`,
    `  marked quietly   ${wanted.quiet}`,
    `  missed           ${wanted.missed}`,
    ...(wanted.wrongSeries > 0 ? [`  wrong series     ${wanted.wrongSeries}`] : []),
    ...(wanted.errors > 0 ? [`  could not check  ${wanted.errors}`] : []),
    '',
    `Other photos: ${other.total}`,
    `  ignored          ${other.skipped}`,
    `  marked quietly   ${other.quiet}`,
    `  asked by mistake ${other.prompted}  (${percent(report.falsePromptRate)})`,
    ...(other.errors > 0 ? [`  could not check  ${other.errors}`] : []),
    '',
  ];
  if (report.latencyMs) {
    lines.push(`Time per photo: ${(report.latencyMs.median / 1000).toFixed(1)}s typical, ${(report.latencyMs.p90 / 1000).toFixed(1)}s slow end`);
  }
  if (report.costPer1000Usd !== null) {
    lines.push(`Cost: $${report.costUsd.toFixed(4)} for this run, about $${report.costPer1000Usd.toFixed(2)} per 1,000 photos`);
  }
  const wrong = report.results.filter(
    (result) =>
      result.outcome === 'error' ||
      (result.expect === 'wanted' && result.outcome !== 'match') ||
      (result.expect === 'other' && result.outcome === 'match') ||
      result.seriesRight === false,
  );
  if (wrong.length > 0) {
    lines.push('', 'Worth a look:');
    for (const result of wrong) {
      const saw = result.error ?? `seen as ${result.identified ?? 'nothing'}${result.best ? `, ${result.best.confidence} ${result.best.interestName}` : ''}`;
      lines.push(`  ${result.name}: ${result.outcome}, ${saw}`);
    }
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      profile: { type: 'string' },
      service: { type: 'string', default: 'anthropic' },
      model: { type: 'string' },
      limit: { type: 'string' },
      concurrency: { type: 'string', default: '4' },
      'dry-run': { type: 'boolean', default: false },
    },
  });

  const folder = positionals[0] ? resolve(positionals[0]) : fail('Give the folder that holds wanted/ and other/. See the top of src/eval/run.ts.');
  const service: VisionService = isVisionService(values.service) ? values.service : fail('Unknown service. Use anthropic, openai or google.');
  const model = values.model ?? defaultModel(service);
  if (!modelIds(service).includes(model)) fail(`Unknown model for ${VISION_CATALOGUE[service].name}. Use one of: ${modelIds(service).join(', ')}.`);

  let profile: Profile;
  if (values.profile) {
    const parsed = ProfileSchema.safeParse(JSON.parse(readFileSync(resolve(values.profile), 'utf8')));
    profile = parsed.success ? parsed.data : fail('That profile file is not a Dibs interests file. Export one from "What you collect".');
  } else {
    profile = addStarterPack(emptyProfile(), STARTER_PACKS[0]!);
  }

  let samples = loadSamples(folder, profile);
  if (samples.length === 0) fail(`No photos found. Put .jpg, .png or .webp files in ${join(folder, 'wanted')} and ${join(folder, 'other')}.`);
  const limit = values.limit ? Number(values.limit) : samples.length;
  if (!Number.isInteger(limit) || limit < 1) fail('--limit must be a whole number above zero.');
  if (limit < samples.length) {
    // Keep both kinds in a shortened run.
    const wanted = samples.filter((sample) => sample.expect === 'wanted');
    const other = samples.filter((sample) => sample.expect === 'other');
    const takeWanted = Math.min(wanted.length, Math.max(limit - other.length, Math.ceil(limit / 2)));
    samples = [...wanted.slice(0, takeWanted), ...other.slice(0, limit - takeWanted)];
  }

  const wantedCount = samples.filter((sample) => sample.expect === 'wanted').length;
  console.log(`${samples.length} photos (${wantedCount} wanted, ${samples.length - wantedCount} other), ${profile.interests.length} interests, ${model}.`);
  if (values['dry-run']) {
    for (const sample of samples) console.log(`  ${sample.expect.padEnd(6)} ${sample.name}${sample.interestId ? ` [${sample.interestId}]` : ''}`);
    console.log('Dry run: nothing was sent.');
    return;
  }

  let provider: VisionProvider;
  if (service === 'anthropic') {
    // The SDK also accepts a sign-in made with `ant auth login`, kept in this folder.
    const signedIn = existsSync(join(homedir(), '.config', 'anthropic'));
    if (!process.env['ANTHROPIC_API_KEY'] && !process.env['ANTHROPIC_AUTH_TOKEN'] && !signedIn) {
      fail('No Claude API key found. Set ANTHROPIC_API_KEY for this command and run it again. Nothing was sent.');
    }
    provider = new AnthropicVisionProvider({ client: new Anthropic(), model });
  } else {
    const variable = service === 'openai' ? 'OPENAI_API_KEY' : 'GEMINI_API_KEY';
    const apiKey = process.env[variable] ?? fail(`No ${VISION_CATALOGUE[service].name} API key found. Set ${variable} for this command and run it again. Nothing was sent.`);
    provider = createVisionProvider({ service, model, apiKey });
  }

  const report = await evaluate(samples, {
    provider,
    profile,
    concurrency: Math.max(1, Number(values.concurrency) || 4),
    onResult: (result, done, total) => {
      const mark = result.outcome === 'error' ? '!' : (result.expect === 'wanted') === (result.outcome === 'match') ? '.' : 'x';
      process.stdout.write(mark + (done === total ? '\n' : ''));
    },
  });

  console.log(summarise(report));
  const out = join(folder, 'dibs-eval-report.json');
  writeFileSync(out, JSON.stringify(report, null, 2));
  console.log(`\nFull results: ${out}`);

  const errors = report.wanted.errors + report.other.errors;
  if (errors === samples.length) fail(`\nEvery photo failed. First error: ${report.results[0]?.error}`);
}

if (import.meta.main) await main();
