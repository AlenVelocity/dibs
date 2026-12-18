import Anthropic from '@anthropic-ai/sdk';
import { AnthropicVisionProvider } from './anthropic.ts';
import { checkGeminiKey, GeminiVisionProvider } from './gemini.ts';
import type { VisionService } from './models.ts';
import { checkOpenAIKey, OpenAIVisionProvider } from './openai.ts';
import { VisionServiceError, type VisionProvider } from './provider.ts';

export interface ServiceChoice {
  service: VisionService;
  model: string;
  apiKey: string;
  /** False gives up after one try, for when another service is waiting to be asked instead. */
  retry?: boolean;
}

/** Puts the Claude SDK's errors in the same terms as the other services'. */
function fromAnthropic(error: unknown): unknown {
  if (error instanceof Anthropic.AuthenticationError) return new VisionServiceError('key', error.status);
  if (error instanceof Anthropic.APIError && /credit balance/i.test(error.message)) return new VisionServiceError('credit', error.status ?? null);
  if (error instanceof Anthropic.PermissionDeniedError || error instanceof Anthropic.NotFoundError) {
    return new VisionServiceError('model', error.status);
  }
  if (error instanceof Anthropic.RateLimitError) return new VisionServiceError('busy', error.status);
  if (error instanceof Anthropic.APIConnectionError) return new VisionServiceError('unreachable');
  if (error instanceof Anthropic.APIError) return new VisionServiceError('other', error.status ?? null);
  return error;
}

/** The provider for one service, model and key. A failure to use the service is always a VisionServiceError. */
export function createVisionProvider({ service, model, apiKey, retry }: ServiceChoice): VisionProvider {
  if (service === 'openai') return new OpenAIVisionProvider({ apiKey, model, retry });
  if (service === 'google') return new GeminiVisionProvider({ apiKey, model, retry });
  // A photo is checked in a race against other buyers, so a slow answer is not worth waiting for.
  const claude = new AnthropicVisionProvider({ client: new Anthropic({ apiKey, timeout: 30_000, maxRetries: retry === false ? 0 : 1 }), model });
  return {
    id: claude.id,
    classify: (request) =>
      claude.classify(request).catch((error: unknown) => {
        throw fromAnthropic(error);
      }),
  };
}

/** Checks that the key works and can use the model, without spending anything. Throws a VisionServiceError if not. */
export async function checkVisionKey({ service, model, apiKey }: ServiceChoice): Promise<void> {
  if (service === 'openai') return checkOpenAIKey({ apiKey, model });
  if (service === 'google') return checkGeminiKey({ apiKey, model });
  try {
    await new Anthropic({ apiKey, timeout: 15_000, maxRetries: 0 }).models.retrieve(model);
  } catch (error) {
    throw fromAnthropic(error);
  }
}
