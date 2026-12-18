import { callJson, type Fetch } from './http.ts';
import { estimateCostUsd } from './models.ts';
import { buildSystemPrompt, userInstruction } from './prompt.ts';
import {
  NoVerdictError,
  parseVerdict,
  UnsupportedImageError,
  VERDICT_JSON_SCHEMA,
  type VisionProvider,
  type VisionRequest,
  type VisionResponse,
} from './provider.ts';

const BASE = 'https://api.openai.com/v1';
const SUPPORTED_MEDIA = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

export interface OpenAIVisionOptions {
  apiKey: string;
  model: string;
  fetch?: Fetch;
  timeoutMs?: number;
  /** False gives up after one try. */
  retry?: boolean;
}

interface ResponsesReply {
  status?: string;
  incomplete_details?: { reason?: string } | null;
  output?: { type?: string; content?: { type?: string; text?: string; refusal?: string }[] }[];
  usage?: { input_tokens?: number; output_tokens?: number } | null;
}

/** Asks an OpenAI model about one photo, through the Responses API. */
export class OpenAIVisionProvider implements VisionProvider {
  readonly id: string;
  private readonly options: OpenAIVisionOptions;

  constructor(options: OpenAIVisionOptions) {
    this.options = options;
    this.id = `openai:${options.model}`;
  }

  async classify(request: VisionRequest): Promise<VisionResponse> {
    if (!SUPPORTED_MEDIA.includes(request.image.mime)) throw new UnsupportedImageError(`Cannot check a ${request.image.mime} image.`);
    const { apiKey, model } = this.options;

    const reply = (await callJson({
      fetch: this.options.fetch ?? fetch,
      url: `${BASE}/responses`,
      headers: { authorization: `Bearer ${apiKey}` },
      timeoutMs: this.options.timeoutMs ?? 30_000,
      retry: this.options.retry,
      body: {
        model,
        // The photo is not kept by the service after it answers.
        store: false,
        input: [
          { role: 'developer', content: buildSystemPrompt(request.profile) },
          {
            role: 'user',
            content: [
              {
                type: 'input_image',
                image_url: `data:${request.image.mime};base64,${Buffer.from(request.image.bytes).toString('base64')}`,
                detail: 'auto',
              },
              { type: 'input_text', text: userInstruction(request.caption) },
            ],
          },
        ],
        text: { format: { type: 'json_schema', name: 'photo_verdict', strict: true, schema: VERDICT_JSON_SCHEMA } },
        // Room for a long list when the photo is a large set. Reasoning comes out of the same allowance.
        max_output_tokens: 4096,
        reasoning: { effort: 'low' },
      },
    })) as ResponsesReply;

    if (reply.status === 'incomplete') {
      throw new NoVerdictError(`The model gave no usable answer (${reply.incomplete_details?.reason ?? 'incomplete'}).`);
    }
    const parts = (reply.output ?? []).filter((item) => item.type === 'message').flatMap((item) => item.content ?? []);
    if (parts.some((part) => part.type === 'refusal')) throw new NoVerdictError('The model declined to look at this photo.');
    const text = parts
      .filter((part) => part.type === 'output_text')
      .map((part) => part.text ?? '')
      .join('');
    if (!text) throw new NoVerdictError('The model gave no answer.');

    const inputTokens = reply.usage?.input_tokens ?? 0;
    const outputTokens = reply.usage?.output_tokens ?? 0;
    return {
      verdict: parseVerdict(text),
      usage: { inputTokens, outputTokens, costUsd: estimateCostUsd(model, inputTokens, outputTokens) },
    };
  }
}

/** Looks the model up with the key. It checks both without spending anything. */
export async function checkOpenAIKey(options: OpenAIVisionOptions): Promise<void> {
  await callJson({
    fetch: options.fetch ?? fetch,
    url: `${BASE}/models/${encodeURIComponent(options.model)}`,
    headers: { authorization: `Bearer ${options.apiKey}` },
    timeoutMs: options.timeoutMs ?? 15_000,
  });
}
