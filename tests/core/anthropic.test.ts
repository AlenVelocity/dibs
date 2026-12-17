import { describe, expect, it } from 'vitest';
import {
  AnthropicVisionProvider,
  estimateCostUsd,
  NoVerdictError,
  UnsupportedImageError,
  type MessagesClient,
} from '../../src/core/vision/anthropic.ts';
import { jrpgProfile } from './helpers.ts';

function fakeClient(response: Record<string, unknown>) {
  const requests: Record<string, any>[] = [];
  const client = {
    messages: {
      parse: async (request: Record<string, any>) => {
        requests.push(request);
        return response;
      },
    },
  } as unknown as MessagesClient;
  return { client, requests };
}

const jpeg = { mime: 'image/jpeg', bytes: new Uint8Array([255, 216, 255, 224]) };

describe('Claude vision provider', () => {
  it('sends the photo and the generated instructions, and returns the parsed verdict with cost', async () => {
    const verdict = {
      numbered: false,
      sale: 'single',
      figures: [{ number: 1, crossedOut: false, identified: 'Cloud Strife (Final Fantasy VII)', matches: [{ interestId: 'ff7', character: 'Cloud Strife', confidence: 'certain', reason: 'Buster Sword' }] }],
    };
    const { client, requests } = fakeClient({
      stop_reason: 'end_turn',
      parsed_output: verdict,
      usage: { input_tokens: 300, cache_read_input_tokens: 1200, cache_creation_input_tokens: 0, output_tokens: 150 },
    });
    const provider = new AnthropicVisionProvider({ client, model: 'claude-haiku-5-5' });
    const result = await provider.classify({ image: jpeg, profile: jrpgProfile(), caption: '550/220/650' });

    expect(result.verdict).toEqual(verdict);
    expect(result.usage).toMatchObject({ inputTokens: 1500, outputTokens: 150 });
    expect(result.usage!.costUsd).toBeCloseTo((1500 * 0.1 + 150 * 0.5) / 1_000_000);

    const request = requests[0]!;
    expect(request.model).toBe('claude-haiku-5-5');
    expect(request.output_config.effort).toBe('low');
    expect(request.system[0].text).toContain('id: ff7');
    expect(request.messages[0].content[0]).toEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: Buffer.from(jpeg.bytes).toString('base64') },
    });
    expect(request.messages[0].content[1].text).toContain('"550/220/650"');
    expect(request).not.toHaveProperty('temperature');
  });

  it('refuses image types the API does not take before spending a call', async () => {
    const { client, requests } = fakeClient({});
    const provider = new AnthropicVisionProvider({ client, model: 'claude-haiku-5-5' });
    await expect(provider.classify({ image: { mime: 'image/svg+xml', bytes: new Uint8Array(4) }, profile: jrpgProfile() })).rejects.toBeInstanceOf(UnsupportedImageError);
    expect(requests).toHaveLength(0);
  });

  it('treats a refusal or an unparsed answer as no verdict', async () => {
    const usage = { input_tokens: 1, output_tokens: 1 };
    for (const response of [
      { stop_reason: 'refusal', parsed_output: null, usage },
      { stop_reason: 'max_tokens', parsed_output: null, usage },
    ]) {
      const provider = new AnthropicVisionProvider({ client: fakeClient(response).client, model: 'claude-haiku-5-5' });
      await expect(provider.classify({ image: jpeg, profile: jrpgProfile() })).rejects.toBeInstanceOf(NoVerdictError);
    }
  });

  it('prices each model', () => {
    expect(estimateCostUsd('claude-haiku-5-5', 1_000_000, 1_000_000)).toBeCloseTo(0.6);
    expect(estimateCostUsd('claude-sonnet-5-5', 1_000_000, 1_000_000)).toBeCloseTo(12);
    expect(estimateCostUsd('unknown-model', 1000, 1000)).toBe(0);
  });
});
