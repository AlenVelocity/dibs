import { enabledInterests, isListedCharacter, type Profile } from './interests.ts';
import { confidenceRank, type BestMatch } from './types.ts';
import type { VisionMatch, VisionVerdict } from './vision/provider.ts';

export type Outcome = 'match' | 'maybe' | 'skip';

export interface FigureDecision {
  outcome: Outcome;
  best: BestMatch | null;
}

export interface Decision {
  /** What the photo as a whole deserves, counting only figures still for sale. */
  outcome: Outcome;
  best: BestMatch | null;
  /** One decision per figure, in the order the verdict lists them. */
  figures: FigureDecision[];
}

/**
 * Decides one figure. The model's answer is checked against the profile again
 * here, so a made-up interest id, a disabled interest or an unlisted character
 * can never produce a prompt.
 */
export function decideFigure(matches: VisionMatch[], profile: Profile): FigureDecision {
  const interests = new Map(enabledInterests(profile).map((interest) => [interest.id, interest]));
  let best: BestMatch | null = null;

  for (const match of matches) {
    const interest = interests.get(match.interestId);
    if (!interest) continue;

    let confidence = match.confidence;
    if (interest.scope === 'listed' && !isListedCharacter(interest, match.character)) {
      // Right series, but not a named character. Unknown character: worth a
      // quiet look. A different named character: not wanted.
      if (match.character) continue;
      if (confidenceRank(confidence) > confidenceRank('possible')) confidence = 'possible';
    }

    if (!best || confidenceRank(confidence) > confidenceRank(best.confidence)) {
      best = {
        interestId: interest.id,
        interestName: interest.name,
        character: match.character,
        confidence,
        reason: match.reason,
      };
    }
  }

  if (!best || best.confidence === 'unlikely') return { outcome: 'skip', best: null };
  if (confidenceRank(best.confidence) >= confidenceRank(profile.promptAt)) return { outcome: 'match', best };
  return { outcome: 'maybe', best };
}

const RANK: Record<Outcome, number> = { skip: 0, maybe: 1, match: 2 };

/** Turns what the vision step saw into what the app does. */
export function decide(verdict: VisionVerdict, profile: Profile): Decision {
  const figures = verdict.figures.map((figure) => decideFigure(figure.matches, profile));
  let top: FigureDecision = { outcome: 'skip', best: null };
  for (const [index, figure] of figures.entries()) {
    // A crossed-out figure is already gone, so it cannot make the photo wanted.
    if (verdict.figures[index]!.crossedOut || !figure.best) continue;
    const stronger =
      RANK[figure.outcome] > RANK[top.outcome] ||
      (RANK[figure.outcome] === RANK[top.outcome] &&
        top.best !== null &&
        confidenceRank(figure.best.confidence) > confidenceRank(top.best.confidence));
    if (stronger) top = figure;
  }
  return { outcome: top.outcome, best: top.best, figures };
}
