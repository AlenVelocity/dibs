import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { z } from 'zod';
import type { Character } from '../interests.ts';
import { callJson, type Fetch } from './http.ts';
import type { VisionService } from './models.ts';
import { NoVerdictError, VisionServiceError } from './provider.ts';

/**
 * Asks a service, in words, who the main characters of a series are and how
 * to tell their figures apart. It is asked once, when the person presses
 * "Suggest characters" on a series they added themselves. Only the name of
 * the series is sent. No photo is.
 */

const SuggestionSchema = z.object({
  characters: z.array(z.object({ name: z.string(), cues: z.string() })),
});

const SUGGESTION_JSON_SCHEMA = {
  type: 'object',
  properties: {
    characters: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, cues: { type: 'string' } },
        required: ['name', 'cues'],
        additionalProperties: false,
      },
    },
  },
  required: ['characters'],
  additionalProperties: false,
} as const;

const SYSTEM =
  'You help a collector of anime and video game merchandise describe what they collect, so that a vision model can later recognise figures of it in photos. Answer only about the series named. If you do not know the series, return an empty list rather than guessing.';

export const suggestionRequest = (series: string, aliases: readonly string[]): string =>
  [
    `The series is: ${JSON.stringify(series.slice(0, 80))}.`,
    aliases.length > 0 ? `It is also called: ${JSON.stringify(aliases.slice(0, 10).join(', '))}.` : '',
    'List up to ten of its best-known characters, the ones most often sold as figures, most popular first.',
    'For each give the name as fans write it, and "cues": how to recognise a small figure of them, in under 20 words. Say hair, outfit, colours, weapon or accessory. Do not describe personality or plot.',
  ]
    .filter(Boolean)
    .join('\n');

/** Tidies what came back into characters that can be saved as they are. */
export function readSuggestion(raw: unknown): Character[] {
  const parsed = SuggestionSchema.safeParse(raw);
  if (!parsed.success) throw new NoVerdictError('The model gave an answer in the wrong shape.');
  const seen = new Set<string>();
  const characters: Character[] = [];
  for (const entry of parsed.data.characters) {
    const name = entry.name.replace(/\s+/g, ' ').trim().slice(0, 80);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    characters.push({ name, cues: entry.cues.replace(/\s+/g, ' ').trim().slice(0, 240) });
    if (characters.length === 12) break;
  }
  return characters;
}

const fromJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw new NoVerdictError('The model gave an answer that could not be read.');
  }
};

export interface SuggestOptions {
  service: VisionService;
  model: string;
  apiKey: string;
  fetch?: Fetch;
}

/** Throws a VisionServiceError when the service cannot be used, like the photo checks do. */
export async function suggestCharacters(options: SuggestOptions, series: string, aliases: readonly string[] = []): Promise<Character[]> {
  const { service, model, apiKey } = options;
  const ask = suggestionRequest(series, aliases);
  const call = { fetch: options.fetch ?? fetch, timeoutMs: 30_000, retry: false };

  if (service === 'openai') {
    const reply = (await callJson({
      ...call,
      url: 'https://api.openai.com/v1/responses',
      headers: { authorization: `Bearer ${apiKey}` },
      body: {
        model,
        store: false,
        input: [
          { role: 'developer', content: SYSTEM },
          { role: 'user', content: [{ type: 'input_text', text: ask }] },
        ],
        text: { format: { type: 'json_schema', name: 'characters', strict: true, schema: SUGGESTION_JSON_SCHEMA } },
        max_output_tokens: 2048,
        reasoning: { effort: 'low' },
      },
    })) as { output?: { type?: string; content?: { type?: string; text?: string }[] }[] };
    const text = (reply.output ?? [])
      .filter((item) => item.type === 'message')
      .flatMap((item) => item.content ?? [])
      .filter((part) => part.type === 'output_text')
      .map((part) => part.text ?? '')
      .join('');
    return readSuggestion(fromJson(text));
  }

  if (service === 'google') {
    const reply = (await callJson({
      ...call,
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      headers: { 'x-goog-api-key': apiKey },
      body: {
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [{ role: 'user', parts: [{ text: ask }] }],
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: SUGGESTION_JSON_SCHEMA, maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: 'LOW' } },
      },
    })) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    const text = (reply.candidates?.[0]?.content?.parts ?? [])
      .filter((part) => !part.thought)
      .map((part) => part.text ?? '')
      .join('');
    return readSuggestion(fromJson(text));
  }

  try {
    const client = new Anthropic({ apiKey, timeout: 30_000, maxRetries: 0 });
    const response = await client.messages.parse({
      model,
      max_tokens: 2048,
      system: SYSTEM,
      messages: [{ role: 'user', content: ask }],
      output_config: { effort: 'low', format: zodOutputFormat(SuggestionSchema) },
    });
    return readSuggestion(response.parsed_output);
  } catch (error) {
    if (error instanceof NoVerdictError) throw error;
    if (error instanceof Anthropic.AuthenticationError) throw new VisionServiceError('key', error.status);
    if (error instanceof Anthropic.APIError && /credit balance/i.test(error.message)) throw new VisionServiceError('credit', error.status ?? null);
    if (error instanceof Anthropic.PermissionDeniedError || error instanceof Anthropic.NotFoundError) throw new VisionServiceError('model', error.status);
    if (error instanceof Anthropic.RateLimitError) throw new VisionServiceError('busy', error.status);
    if (error instanceof Anthropic.APIConnectionError) throw new VisionServiceError('unreachable');
    if (error instanceof Anthropic.APIError) throw new VisionServiceError('other', error.status ?? null);
    throw error;
  }
}
