import { z } from 'zod';
import type { Profile } from '../interests.ts';
import { CONFIDENCE_LEVELS, type ItemImage } from '../types.ts';

const MatchSchema = z.object({
  interestId: z.string(),
  character: z.string().nullable(),
  confidence: z.enum(CONFIDENCE_LEVELS),
  reason: z.string(),
});

/**
 * What a vision step must return for one photo. Kept to plain strings, arrays
 * and enums so it works as a structured-output schema.
 */
export const VisionVerdictSchema = z.object({
  /** False when the picture is not an offer at all: a summary of what was sold, a notice, a screenshot. */
  forSale: z.boolean(),
  /** True when the seller wrote a number beside each figure. */
  numbered: z.boolean(),
  /** How the caption prices the photo, as far as it can be read. */
  sale: z.enum(['single', 'each', 'set', 'unclear']),
  figures: z.array(
    z.object({
      /** The number written beside the figure, else its place counting left to right, top to bottom, from 1. */
      number: z.number().int(),
      /** The seller struck this figure or its number through. */
      crossedOut: z.boolean(),
      /** Best plain description of the figure, wanted or not. */
      identified: z.string(),
      matches: z.array(MatchSchema),
    }),
  ),
});

export type VisionVerdict = z.infer<typeof VisionVerdictSchema>;
export type VisionFigure = VisionVerdict['figures'][number];
export type VisionMatch = z.infer<typeof MatchSchema>;

/** One line naming everything in the photo. */
export const describeVerdict = (verdict: VisionVerdict): string =>
  verdict.figures
    .map((figure) => figure.identified)
    .filter((label) => label && label !== 'unclear')
    .join(', ') || 'unclear';

export interface VisionUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface VisionRequest {
  image: ItemImage;
  profile: Profile;
  /** What the seller typed with the photo, usually the price. */
  caption?: string | null;
}

export interface VisionResponse {
  verdict: VisionVerdict;
  usage: VisionUsage | null;
}

export interface VisionProvider {
  readonly id: string;
  classify(request: VisionRequest): Promise<VisionResponse>;
}

/** The photo is a kind the service does not take. Nothing was sent. */
export class UnsupportedImageError extends Error {}

/** The service answered, but not with something usable: it declined, or ran out of room. */
export class NoVerdictError extends Error {}

export type ServiceFailure = 'key' | 'credit' | 'model' | 'busy' | 'unreachable' | 'other';

/** The service could not be used at all. `kind` says why, so the app can say what to do about it. */
export class VisionServiceError extends Error {
  readonly kind: ServiceFailure;
  readonly status: number | null;

  constructor(kind: ServiceFailure, status: number | null = null, detail = '') {
    super(detail || kind);
    this.kind = kind;
    this.status = status;
  }
}

const NULLABLE_STRING = { anyOf: [{ type: 'string' }, { type: 'null' }] };

/**
 * VisionVerdictSchema again, as the plain JSON Schema that services other than
 * Claude are given. Every property is required and nothing extra is allowed,
 * which is what strict structured output asks for. A test keeps the two in step.
 */
export const VERDICT_JSON_SCHEMA = {
  type: 'object',
  properties: {
    forSale: { type: 'boolean' },
    numbered: { type: 'boolean' },
    sale: { type: 'string', enum: ['single', 'each', 'set', 'unclear'] },
    figures: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          number: { type: 'integer' },
          crossedOut: { type: 'boolean' },
          identified: { type: 'string' },
          matches: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                interestId: { type: 'string' },
                character: NULLABLE_STRING,
                confidence: { type: 'string', enum: [...CONFIDENCE_LEVELS] },
                reason: { type: 'string' },
              },
              required: ['interestId', 'character', 'confidence', 'reason'],
              additionalProperties: false,
            },
          },
        },
        required: ['number', 'crossedOut', 'identified', 'matches'],
        additionalProperties: false,
      },
    },
  },
  required: ['forSale', 'numbered', 'sale', 'figures'],
  additionalProperties: false,
} as const;

/** Reads a service's JSON answer into a verdict, or says there was none. */
export function parseVerdict(text: string): VisionVerdict {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new NoVerdictError('The model gave an answer that could not be read.');
  }
  const parsed = VisionVerdictSchema.safeParse(data);
  if (!parsed.success) throw new NoVerdictError('The model gave an answer in the wrong shape.');
  return parsed.data;
}
