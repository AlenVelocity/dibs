import { createHash } from 'node:crypto';
import { enabledInterests, normalize } from '../interests.ts';
import type { Confidence } from '../types.ts';
import type { VisionFigure, VisionProvider, VisionRequest, VisionResponse } from './provider.ts';

export const imageHash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** What one mock figure really is, used in place of a model in demos and tests. */
export interface StubTruth {
  series: string | null;
  character: string | null;
  confidence: Confidence;
  /** Shown as the description when the figure is from no listed series. */
  label?: string;
  crossedOut?: boolean;
}

/** A mock photo with several figures, numbered in order from 1. */
export interface StubScene {
  numbered: boolean;
  figures: StubTruth[];
  /** The picture is a summary of what was sold, or a notice: nothing in it is on offer. */
  notForSale?: boolean;
}

/**
 * A stand-in vision step for mock data. It knows what each mock photo shows
 * and answers the way a model would for the person's current interests.
 */
export class StubVisionProvider implements VisionProvider {
  readonly id = 'stub';
  calls = 0;
  private readonly scenes = new Map<string, StubScene>();
  private readonly delayMs: number;

  constructor(options: { delayMs?: number } = {}) {
    this.delayMs = options.delayMs ?? 0;
  }

  learn(bytes: Uint8Array, truth: StubTruth | StubScene): void {
    this.scenes.set(imageHash(bytes), 'figures' in truth ? truth : { numbered: false, figures: [truth] });
  }

  async classify(request: VisionRequest): Promise<VisionResponse> {
    this.calls += 1;
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));

    const scene = this.scenes.get(imageHash(request.image.bytes));
    if (!scene) {
      return {
        verdict: { forSale: true, numbered: false, sale: 'unclear', figures: [{ number: 1, crossedOut: false, identified: 'unclear', matches: [] }] },
        usage: null,
      };
    }

    const figures = scene.figures.map((truth, index): VisionFigure => {
      const series = truth.series ? normalize(truth.series) : null;
      const interest = series
        ? enabledInterests(request.profile).find((candidate) =>
            [candidate.name, ...candidate.aliases].some((name) => normalize(name) === series),
          )
        : undefined;
      // Like a model, it names the series and the character and leaves the person's rules to the app.
      return {
        number: index + 1,
        crossedOut: truth.crossedOut === true,
        identified: truth.series ? `${truth.character ?? 'Unknown character'} (${truth.series})` : (truth.label ?? 'unclear'),
        matches: interest
          ? [{ interestId: interest.id, character: truth.character, confidence: truth.confidence, reason: 'Matches the mock label for this photo.' }]
          : [],
      };
    });
    // The stub leaves pricing to the caption reader, as a cautious model would.
    return { verdict: { forSale: scene.notForSale !== true, numbered: scene.numbered, sale: 'unclear', figures }, usage: null };
  }
}
