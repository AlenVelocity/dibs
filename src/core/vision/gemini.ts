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

const BASE = 'https://generativelanguage.googleapis.com/v1beta';
const SUPPORTED_MEDIA = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif'];

export interface GeminiVisionOptions {
  apiKey: string;
  model: string;
  fetch?: Fetch;
  timeoutMs?: number;
  /** False gives up after one try. */
  retry?: boolean;
}

interface GenerateReply {
  promptFeedback?: { blockReason?: string } | null;
  candidates?: { finishReason?: string; content?: { parts?: { text?: string; thought?: boolean }[] } }[];
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } | null;
}

/** Asks a Gemini model about one photo, with a key from Google AI Studio. */
export class GeminiVisionProvider implements VisionProvider {
  readonly id: string;
  private readonly options: GeminiVisionOptions;

  constructor(options: GeminiVisionOptions) {
    this.options = options;
    this.id = `google:${options.model}`;
  }

  async classify(request: VisionRequest): Promise<VisionResponse> {
    if (!SUPPORTED_MEDIA.includes(request.image.mime)) throw new UnsupportedImageError(`Cannot check a ${request.image.mime} image.`);
    const { apiKey, model } = this.options;

    const reply = (await callJson({
      fetch: this.options.fetch ?? fetch,
      url: `${BASE}/models/${encodeURIComponent(model)}:generateContent`,
      // In a header, so the key never appears in an address.
      headers: { 'x-goog-api-key': apiKey },
      timeoutMs: this.options.timeoutMs ?? 30_000,
      retry: this.options.retry,
      body: {
        systemInstruction: { parts: [{ text: buildSystemPrompt(request.profile) }] },
        contents: [
          {
            role: 'user',
            parts: [
              { inlineData: { mimeType: request.image.mime, data: Buffer.from(request.image.bytes).toString('base64') } },
              { text: userInstruction(request.caption) },
            ],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          responseJsonSchema: VERDICT_JSON_SCHEMA,
          // Thinking comes out of the same allowance, so leave room for it and a long list.
          maxOutputTokens: 8192,
          thinkingConfig: { thinkingLevel: 'LOW' },
        },
      },
    })) as GenerateReply;

    if (reply.promptFeedback?.blockReason) throw new NoVerdictError('The model declined to look at this photo.');
    const candidate = reply.candidates?.[0];
    if (!candidate) throw new NoVerdictError('The model gave no answer.');
    if (candidate.finishReason && candidate.finishReason !== 'STOP') {
      throw new NoVerdictError(`The model gave no usable answer (${candidate.finishReason.toLowerCase()}).`);
    }
    const text = (candidate.content?.parts ?? [])
      .filter((part) => !part.thought)
      .map((part) => part.text ?? '')
      .join('');
    if (!text) throw new NoVerdictError('The model gave no answer.');

    const inputTokens = reply.usageMetadata?.promptTokenCount ?? 0;
    // Thinking is billed as output.
    const outputTokens = (reply.usageMetadata?.candidatesTokenCount ?? 0) + (reply.usageMetadata?.thoughtsTokenCount ?? 0);
    return {
      verdict: parseVerdict(text),
      usage: { inputTokens, outputTokens, costUsd: estimateCostUsd(model, inputTokens, outputTokens) },
    };
  }
}

/** Looks the model up with the key. It checks both without spending anything. */
export async function checkGeminiKey(options: GeminiVisionOptions): Promise<void> {
  await callJson({
    fetch: options.fetch ?? fetch,
    url: `${BASE}/models/${encodeURIComponent(options.model)}`,
    headers: { 'x-goog-api-key': options.apiKey },
    timeoutMs: options.timeoutMs ?? 15_000,
  });
}
