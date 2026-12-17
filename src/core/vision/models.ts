/**
 * The services that can look at a photo, and the models offered for each.
 * Three per service, named by what you trade: speed and cost against accuracy.
 * Nothing here calls anything, so the windows can import it.
 */
export const VISION_SERVICES = ['anthropic', 'openai', 'google'] as const;
export type VisionService = (typeof VISION_SERVICES)[number];

export const VISION_TIERS = ['fast', 'balanced', 'sharp'] as const;
export type VisionTier = (typeof VISION_TIERS)[number];

export interface VisionModel {
  id: string;
  tier: VisionTier;
  name: string;
  /** US dollars per million tokens, at the standard rate for short prompts. */
  input: number;
  output: number;
  /** The service lets a key use this model without paying, within its own limits. */
  freeTier?: boolean;
}

export interface VisionServiceInfo {
  /** What the service is called in the app. */
  name: string;
  /** Who makes it, for sentences like "sent to Google". */
  maker: string;
  models: readonly [VisionModel, VisionModel, VisionModel];
}

/** Prices and model names as published in December 2026. */
export const VISION_CATALOGUE: Record<VisionService, VisionServiceInfo> = {
  anthropic: {
    name: 'Claude',
    maker: 'Anthropic',
    models: [
      { id: 'claude-haiku-5-5', tier: 'fast', name: 'Haiku 5.5', input: 0.1, output: 0.5 },
      { id: 'claude-sonnet-5-5', tier: 'balanced', name: 'Sonnet 5.5', input: 2, output: 10 },
      { id: 'claude-opus-5-5', tier: 'sharp', name: 'Opus 5.5', input: 4, output: 20 },
    ],
  },
  openai: {
    name: 'OpenAI',
    maker: 'OpenAI',
    models: [
      { id: 'gpt-6-luna', tier: 'fast', name: 'GPT-6 Luna', input: 0.1, output: 0.5 },
      { id: 'gpt-6.1-terra', tier: 'balanced', name: 'GPT-6.1 Terra', input: 1, output: 5 },
      { id: 'gpt-6.2-sol', tier: 'sharp', name: 'GPT-6.2 Sol', input: 2, output: 10 },
    ],
  },
  google: {
    name: 'Gemini',
    maker: 'Google',
    models: [
      { id: 'gemini-3.5-flash-lite', tier: 'fast', name: 'Gemini 3.5 Flash-Lite', input: 0.3, output: 2.5, freeTier: true },
      { id: 'gemini-4-hydrogen', tier: 'balanced', name: 'Gemini 4 Hydrogen', input: 1.5, output: 7.5, freeTier: true },
      { id: 'gemini-4-carbon', tier: 'sharp', name: 'Gemini 4 Carbon', input: 4, output: 20 },
    ],
  },
};

export const TIER_NAME: Record<VisionTier, string> = {
  fast: 'Fast',
  balanced: 'Balanced',
  sharp: 'Sharpest',
};

export const isVisionService = (value: unknown): value is VisionService => (VISION_SERVICES as readonly unknown[]).includes(value);

export const modelIds = (service: VisionService): string[] => VISION_CATALOGUE[service].models.map((model) => model.id);

export const defaultModel = (service: VisionService): string => VISION_CATALOGUE[service].models[0].id;

export function findModel(id: string): (VisionModel & { service: VisionService }) | null {
  for (const service of VISION_SERVICES) {
    const model = VISION_CATALOGUE[service].models.find((entry) => entry.id === id);
    if (model) return { ...model, service };
  }
  return null;
}

export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number {
  const price = findModel(model);
  if (!price) return 0;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

/**
 * Roughly what a thousand photos cost on a model, in whole dollars. A photo
 * with the instructions is about 5,000 tokens in and 600 out; that is what
 * Haiku and Sonnet used on real sale photos. It is a guide for choosing, not a bill.
 */
export function roughCostPerThousand(model: VisionModel): number {
  const dollars = estimateCostUsd(model.id, 5000, 600) * 1000;
  if (dollars < 10) return Math.max(1, Math.round(dollars));
  return Math.round(dollars / 5) * 5;
}
