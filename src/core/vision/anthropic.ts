import type Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { estimateCostUsd } from './models.ts';
import { buildSystemPrompt, userInstruction } from './prompt.ts';
import {
  NoVerdictError,
  UnsupportedImageError,
  VisionVerdictSchema,
  type VisionProvider,
  type VisionRequest,
  type VisionResponse,
  type VisionUsage,
} from './provider.ts';

const SUPPORTED_MEDIA = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
type SupportedMedia = (typeof SUPPORTED_MEDIA)[number];

export { estimateCostUsd } from './models.ts';
export { NoVerdictError, UnsupportedImageError } from './provider.ts';

/** The slice of the SDK client this provider uses, so tests can pass a fake. */
export type MessagesClient = Pick<Anthropic, 'messages'>;

export interface AnthropicVisionOptions {
  client: MessagesClient;
  model: string;
}

/**
 * Asks a Claude model about one photo. Effort is low because this is a quick
 * look-and-decide call in a race; the model can still think when a photo is hard.
 */
export class AnthropicVisionProvider implements VisionProvider {
  readonly id: string;
  private readonly client: MessagesClient;
  private readonly model: string;

  constructor(options: AnthropicVisionOptions) {
    this.client = options.client;
    this.model = options.model;
    this.id = `anthropic:${options.model}`;
  }

  async classify(request: VisionRequest): Promise<VisionResponse> {
    const mediaType = request.image.mime as SupportedMedia;
    if (!SUPPORTED_MEDIA.includes(mediaType)) {
      throw new UnsupportedImageError(`Cannot check a ${request.image.mime} image.`);
    }

    const response = await this.client.messages.parse({
      model: this.model,
      // A photo of a large set lists every figure, so leave room for a long answer.
      max_tokens: 4096,
      // The instructions only change when the person edits their interests.
      system: [{ type: 'text', text: buildSystemPrompt(request.profile), cache_control: { type: 'ephemeral' } }],
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'image',
              source: {
                type: 'base64',
                media_type: mediaType,
                data: Buffer.from(request.image.bytes).toString('base64'),
              },
            },
            { type: 'text', text: userInstruction(request.caption) },
          ],
        },
      ],
      output_config: { effort: 'low', format: zodOutputFormat(VisionVerdictSchema) },
    });

    if (response.stop_reason === 'refusal') throw new NoVerdictError('The model declined to look at this photo.');
    if (!response.parsed_output) throw new NoVerdictError(`The model gave no usable answer (${response.stop_reason}).`);

    const inputTokens =
      response.usage.input_tokens +
      (response.usage.cache_creation_input_tokens ?? 0) +
      (response.usage.cache_read_input_tokens ?? 0);
    const usage: VisionUsage = {
      inputTokens,
      outputTokens: response.usage.output_tokens,
      costUsd: estimateCostUsd(this.model, inputTokens, response.usage.output_tokens),
    };
    return { verdict: response.parsed_output, usage };
  }
}
