import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { chosenModel, defaultSharedSettings, SharedSettingsSchema } from '../../src/core/settings.ts';
import { checkFailureText, keyCheckText } from '../../src/core/vision/failure.ts';
import { checkGeminiKey, GeminiVisionProvider } from '../../src/core/vision/gemini.ts';
import type { Fetch } from '../../src/core/vision/http.ts';
import { defaultModel, estimateCostUsd, findModel, roughCostPerThousand, VISION_CATALOGUE, VISION_SERVICES } from '../../src/core/vision/models.ts';
import { checkOpenAIKey, OpenAIVisionProvider } from '../../src/core/vision/openai.ts';
import { NoVerdictError, UnsupportedImageError, VERDICT_JSON_SCHEMA, VisionServiceError, VisionVerdictSchema } from '../../src/core/vision/provider.ts';
import { jrpgProfile } from './helpers.ts';

type Answer = { status?: number; body?: unknown } | Error;

/** A stand-in for the network: it gives back the answers it is handed, in order, and keeps what was asked. */
function fakeFetch(...answers: Answer[]) {
  const calls: { url: string; method: string; headers: Record<string, string>; body: any }[] = [];
  const fetch = (async (url: string, init: RequestInit = {}) => {
    calls.push({
      url,
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    const answer = answers[Math.min(calls.length, answers.length) - 1]!;
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status ?? 200 });
  }) as unknown as Fetch;
  return { fetch, calls };
}

const jpeg = { mime: 'image/jpeg', bytes: new Uint8Array([255, 216, 255, 224]) };
const jpegBase64 = Buffer.from(jpeg.bytes).toString('base64');
const svg = { mime: 'image/svg+xml', bytes: new Uint8Array(4) };

const verdict = {
  numbered: false,
  sale: 'single',
  figures: [
    {
      number: 1,
      crossedOut: false,
      identified: 'Cloud Strife (Final Fantasy VII)',
      matches: [{ interestId: 'ff7', character: 'Cloud Strife', confidence: 'certain', reason: 'Buster Sword' }],
    },
  ],
};

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected the call to fail');
    },
    (error: unknown) => error as VisionServiceError,
  );

describe('OpenAI vision provider', () => {
  const answer = (extra: Record<string, unknown> = {}) => ({
    status: 'completed',
    output: [
      { type: 'reasoning', summary: [] },
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(verdict) }] },
    ],
    usage: { input_tokens: 4000, output_tokens: 500 },
    ...extra,
  });
  const provider = (fetch: Fetch, model = 'gpt-6-luna') => new OpenAIVisionProvider({ apiKey: 'sk-test', model, fetch });

  it('sends the photo, the instructions and the answer shape, and returns the verdict with its cost', async () => {
    const { fetch, calls } = fakeFetch({ body: answer() });
    const result = await provider(fetch).classify({ image: jpeg, profile: jrpgProfile(), caption: '550/220/650' });

    expect(result.verdict).toEqual(verdict);
    expect(result.usage).toMatchObject({ inputTokens: 4000, outputTokens: 500 });
    expect(result.usage!.costUsd).toBeCloseTo((4000 * 0.1 + 500 * 0.5) / 1_000_000);

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe('https://api.openai.com/v1/responses');
    expect(call.method).toBe('POST');
    expect(call.headers).toMatchObject({ authorization: 'Bearer sk-test', 'content-type': 'application/json' });
    expect(call.body.model).toBe('gpt-6-luna');
    expect(call.body.store).toBe(false);
    expect(call.body.input[0].role).toBe('developer');
    expect(call.body.input[0].content).toContain('id: ff7');
    expect(call.body.input[1].content[0]).toEqual({ type: 'input_image', image_url: `data:image/jpeg;base64,${jpegBase64}`, detail: 'auto' });
    expect(call.body.input[1].content[1].text).toContain('"550/220/650"');
    expect(call.body.text.format).toMatchObject({ type: 'json_schema', strict: true, schema: VERDICT_JSON_SCHEMA });
    expect(call.body).not.toHaveProperty('temperature');
  });

  it('has an id that changes with the model, so a new choice is not served from an old provider', () => {
    const { fetch } = fakeFetch();
    expect(provider(fetch).id).toBe('openai:gpt-6-luna');
    expect(provider(fetch, 'gpt-6.2-sol').id).toBe('openai:gpt-6.2-sol');
  });

  it('refuses image types the service does not take before spending a call', async () => {
    const { fetch, calls } = fakeFetch({ body: answer() });
    await expect(provider(fetch).classify({ image: svg, profile: jrpgProfile() })).rejects.toBeInstanceOf(UnsupportedImageError);
    expect(calls).toHaveLength(0);
  });

  it('treats a refusal, a cut-off answer, an empty answer and a wrong shape as no verdict', async () => {
    const cases = [
      answer({ output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] }),
      answer({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }),
      answer({ output: [] }),
      answer({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"numbered": "yes"}' }] }] }),
      answer({ output: [{ type: 'message', content: [{ type: 'output_text', text: 'not json' }] }] }),
    ];
    for (const body of cases) {
      const { fetch } = fakeFetch({ body });
      await expect(provider(fetch).classify({ image: jpeg, profile: jrpgProfile() })).rejects.toBeInstanceOf(NoVerdictError);
    }
  });

  it('says why the service could not be used', async () => {
    const cases: [Answer, string, number][] = [
      [{ status: 401, body: { error: { message: 'Incorrect API key provided' } } }, 'key', 1],
      [{ status: 403 }, 'key', 1],
      [{ status: 404, body: { error: { message: 'The model does not exist', code: 'model_not_found' } } }, 'model', 1],
      [{ status: 429 }, 'busy', 1],
      [{ status: 400, body: { error: { message: 'Invalid schema' } } }, 'other', 1],
      [{ status: 500 }, 'other', 2],
      [new TypeError('fetch failed'), 'unreachable', 2],
    ];
    for (const [response, kind, attempts] of cases) {
      const { fetch, calls } = fakeFetch(response);
      const error = await failure(provider(fetch).classify({ image: jpeg, profile: jrpgProfile() }));
      expect(error).toBeInstanceOf(VisionServiceError);
      expect(error.kind).toBe(kind);
      expect(calls).toHaveLength(attempts);
    }
  });

  it('tries once more when the service could not be reached, and keeps the second answer', async () => {
    const { fetch, calls } = fakeFetch(new TypeError('fetch failed'), { body: answer() });
    const result = await provider(fetch).classify({ image: jpeg, profile: jrpgProfile() });
    expect(result.verdict).toEqual(verdict);
    expect(calls).toHaveLength(2);
  });

  it('never keeps the key in an error', async () => {
    const { fetch } = fakeFetch({ status: 401, body: { error: { message: 'Incorrect API key provided: sk-test' } } });
    const error = await failure(provider(fetch).classify({ image: jpeg, profile: jrpgProfile() }));
    expect(checkFailureText(error, 'openai', 'gpt-6-luna')).not.toContain('sk-test');
    expect(keyCheckText(error, 'openai', 'gpt-6-luna')).not.toContain('sk-test');
  });

  it('checks a key by looking the model up, which costs nothing', async () => {
    const good = fakeFetch({ body: { id: 'gpt-6-luna' } });
    await checkOpenAIKey({ apiKey: 'sk-test', model: 'gpt-6-luna', fetch: good.fetch });
    expect(good.calls[0]).toMatchObject({ url: 'https://api.openai.com/v1/models/gpt-6-luna', method: 'GET', body: undefined });
    expect(good.calls[0]!.headers).toEqual({ authorization: 'Bearer sk-test' });

    const bad = fakeFetch({ status: 401 });
    expect((await failure(checkOpenAIKey({ apiKey: 'nope', model: 'gpt-6-luna', fetch: bad.fetch }))).kind).toBe('key');
  });
});

describe('Gemini vision provider', () => {
  const answer = (extra: Record<string, unknown> = {}) => ({
    candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'thinking aloud', thought: true }, { text: JSON.stringify(verdict) }] } }],
    usageMetadata: { promptTokenCount: 3000, candidatesTokenCount: 400, thoughtsTokenCount: 200 },
    ...extra,
  });
  const provider = (fetch: Fetch, model = 'gemini-3.5-flash-lite') => new GeminiVisionProvider({ apiKey: 'AIza-test', model, fetch });

  it('sends the photo, the instructions and the answer shape, and counts thinking as output', async () => {
    const { fetch, calls } = fakeFetch({ body: answer() });
    const result = await provider(fetch).classify({ image: jpeg, profile: jrpgProfile(), caption: '550/220/650' });

    expect(result.verdict).toEqual(verdict);
    expect(result.usage).toMatchObject({ inputTokens: 3000, outputTokens: 600 });
    expect(result.usage!.costUsd).toBeCloseTo((3000 * 0.3 + 600 * 2.5) / 1_000_000);

    const call = calls[0]!;
    expect(call.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent');
    // The key goes in a header and never in the address.
    expect(call.url).not.toContain('AIza-test');
    expect(call.headers).toMatchObject({ 'x-goog-api-key': 'AIza-test' });
    expect(call.body.systemInstruction.parts[0].text).toContain('id: ff7');
    expect(call.body.contents[0].parts[0]).toEqual({ inlineData: { mimeType: 'image/jpeg', data: jpegBase64 } });
    expect(call.body.contents[0].parts[1].text).toContain('"550/220/650"');
    expect(call.body.generationConfig).toMatchObject({ responseMimeType: 'application/json', responseJsonSchema: VERDICT_JSON_SCHEMA });
  });

  it('refuses image types the service does not take before spending a call', async () => {
    const { fetch, calls } = fakeFetch({ body: answer() });
    await expect(provider(fetch).classify({ image: svg, profile: jrpgProfile() })).rejects.toBeInstanceOf(UnsupportedImageError);
    expect(calls).toHaveLength(0);
  });

  it('treats a blocked photo, a cut-off answer and an empty answer as no verdict', async () => {
    const cases = [
      { promptFeedback: { blockReason: 'SAFETY' } },
      answer({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"numbered"' }] } }] }),
      answer({ candidates: [] }),
      answer({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'only thinking', thought: true }] } }] }),
    ];
    for (const body of cases) {
      const { fetch } = fakeFetch({ body });
      await expect(provider(fetch).classify({ image: jpeg, profile: jrpgProfile() })).rejects.toBeInstanceOf(NoVerdictError);
    }
  });

  it('says why the service could not be used', async () => {
    const cases: [Answer, string, number][] = [
      [{ status: 400, body: { error: { message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } } }, 'key', 1],
      [{ status: 403 }, 'key', 1],
      [{ status: 404 }, 'model', 1],
      [{ status: 429 }, 'busy', 1],
      // Overloaded is worth one more try, and is still "busy" if that fails too.
      [{ status: 503 }, 'busy', 2],
    ];
    for (const [response, kind, attempts] of cases) {
      const { fetch, calls } = fakeFetch(response);
      const error = await failure(provider(fetch).classify({ image: jpeg, profile: jrpgProfile() }));
      expect(error.kind).toBe(kind);
      expect(calls).toHaveLength(attempts);
    }
  });

  it('checks a key by looking the model up', async () => {
    const good = fakeFetch({ body: { name: 'models/gemini-4-hydrogen' } });
    await checkGeminiKey({ apiKey: 'AIza-test', model: 'gemini-4-hydrogen', fetch: good.fetch });
    expect(good.calls[0]).toMatchObject({ url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen', method: 'GET' });

    const bad = fakeFetch({ status: 404 });
    expect((await failure(checkGeminiKey({ apiKey: 'AIza-test', model: 'gemini-4-carbon', fetch: bad.fetch }))).kind).toBe('model');
  });
});

describe('the answer shape given to OpenAI and Gemini', () => {
  /** Drops what only one of the two ways of writing a schema says, so the rest can be compared. */
  const plain = (schema: any): any => {
    if (Array.isArray(schema)) return schema.map(plain);
    if (schema === null || typeof schema !== 'object') return schema;
    const { $schema: _schema, minimum: _min, maximum: _max, ...rest } = schema;
    // "string or null" can be written as a list of types or as a choice of two schemas.
    if (Array.isArray(rest.type)) return { anyOf: rest.type.map((type: string) => ({ type })) };
    return Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, plain(value)]));
  };

  it('is the same shape the app checks answers against', () => {
    expect(plain(VERDICT_JSON_SCHEMA)).toEqual(plain(z.toJSONSchema(VisionVerdictSchema)));
  });

  it('requires every property and allows no others, as strict output asks', () => {
    const walk = (schema: any) => {
      if (schema === null || typeof schema !== 'object') return;
      if (schema.type === 'object') {
        expect(schema.required).toEqual(Object.keys(schema.properties));
        expect(schema.additionalProperties).toBe(false);
      }
      Object.values(schema).forEach(walk);
    };
    walk(VERDICT_JSON_SCHEMA);
  });
});

describe('the models on offer', () => {
  it('has a fast, a balanced and a sharpest model for every service, with no id used twice', () => {
    const ids = VISION_SERVICES.flatMap((service) => VISION_CATALOGUE[service].models.map((model) => model.id));
    expect(new Set(ids).size).toBe(9);
    for (const service of VISION_SERVICES) {
      expect(VISION_CATALOGUE[service].models.map((model) => model.tier)).toEqual(['fast', 'balanced', 'sharp']);
      expect(findModel(defaultModel(service))).toMatchObject({ service, tier: 'fast' });
    }
  });

  it('prices a call from the tokens used, and nothing for a model it does not know', () => {
    expect(estimateCostUsd('claude-haiku-5-5', 1_000_000, 1_000_000)).toBeCloseTo(0.6);
    expect(estimateCostUsd('gpt-6.2-sol', 5000, 600)).toBeCloseTo(0.016);
    expect(estimateCostUsd('some-other-model', 5000, 600)).toBe(0);
  });

  it('gives a round figure for a thousand photos that rises with the tier', () => {
    expect(VISION_CATALOGUE.anthropic.models.map(roughCostPerThousand)).toEqual([1, 15, 30]);
    for (const service of VISION_SERVICES) {
      const [fast, balanced, sharp] = VISION_CATALOGUE[service].models.map(roughCostPerThousand);
      expect(fast).toBeGreaterThanOrEqual(1);
      expect(balanced).toBeGreaterThan(fast!);
      expect(sharp).toBeGreaterThan(balanced!);
    }
  });
});

describe('what to tell the person when a service cannot be used', () => {
  it('names the service and what to do, both on a photo and on a key check', () => {
    const key = new VisionServiceError('key', 401);
    expect(checkFailureText(key, 'google', 'gemini-4-hydrogen')).toBe('the Gemini API key was not accepted. Check it in Settings.');
    expect(keyCheckText(key, 'google', 'gemini-4-hydrogen')).toBe('That key was not accepted.');

    const model = new VisionServiceError('model', 404);
    expect(checkFailureText(model, 'openai', 'gpt-6.2-sol')).toContain('GPT-6.2 Sol');
    expect(keyCheckText(model, 'openai', 'gpt-6.2-sol')).toBe('This key cannot use GPT-6.2 Sol.');

    expect(checkFailureText(new VisionServiceError('other', 500), 'anthropic', 'claude-haiku-5-5')).toBe('Claude answered with an error (500).');
    expect(keyCheckText(new VisionServiceError('unreachable'), 'anthropic', 'claude-haiku-5-5')).toContain('Check your connection');
  });
});

describe('settings for recognising photos', () => {
  const parse = (vision: unknown) => SharedSettingsSchema.parse({ version: 1, vision }).vision;

  it('starts on Claude with the fast model of every service', () => {
    const { vision } = defaultSharedSettings();
    expect(vision.service).toBe('anthropic');
    expect(vision.models).toEqual({ anthropic: 'claude-haiku-5-5', openai: 'gpt-6-luna', google: 'gemini-3.5-flash-lite' });
    expect(chosenModel(vision)).toBe('claude-haiku-5-5');
  });

  it('carries over a model chosen before there were other services', () => {
    const vision = parse({ model: 'claude-sonnet-5-5', maxChecksPerDay: 800 });
    expect(vision.service).toBe('anthropic');
    expect(vision.models.anthropic).toBe('claude-sonnet-5-5');
    expect(vision.maxChecksPerDay).toBe(800);
    expect(vision).not.toHaveProperty('model');
  });

  it('remembers a model for each service and uses the one for the chosen service', () => {
    const vision = parse({ service: 'google', models: { anthropic: 'claude-opus-5-5', openai: 'gpt-6.1-terra', google: 'gemini-4-hydrogen' } });
    expect(chosenModel(vision)).toBe('gemini-4-hydrogen');
    expect(chosenModel({ ...vision, service: 'openai' })).toBe('gpt-6.1-terra');
  });

  it('falls back instead of failing when a saved service or model is no longer offered', () => {
    const vision = parse({ service: 'somebody-else', models: { anthropic: 'claude-3-haiku', openai: 'gpt-6-luna' }, maxChecksPerDay: 300 });
    expect(vision.service).toBe('anthropic');
    expect(vision.models).toEqual({ anthropic: 'claude-haiku-5-5', openai: 'gpt-6-luna', google: 'gemini-3.5-flash-lite' });
    expect(vision.maxChecksPerDay).toBe(300);
    expect(parse({ model: 'claude-2' }).models.anthropic).toBe('claude-haiku-5-5');
  });
});
