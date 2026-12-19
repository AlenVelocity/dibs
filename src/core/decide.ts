import { enabledInterests, hasWords, isAskedFor, neverBlocks, onNever, sameName, type Profile } from './interests.ts';
import { confidenceRank, type BestMatch } from './types.ts';
import type { VisionMatch, VisionVerdict } from './vision/provider.ts';

export type Outcome = 'match' | 'maybe' | 'skip';

export interface FigureDecision {
  outcome: Outcome;
  best: BestMatch | null;
  /** The rule of the person's own that kept Dibs from asking, in words. Null when none did. */
  rule: string | null;
}

export interface Decision {
  /** What the photo as a whole deserves, counting only figures still for sale. */
  outcome: Outcome;
  best: BestMatch | null;
  /** One decision per figure, in the order the verdict lists them. */
  figures: FigureDecision[];
}

/**
 * Decides one figure. The model's answer is checked against the list again
 * here, in the order the list itself states: a series that is off, Never
 * these, the series' own exceptions, Only these, then how sure Dibs is. So a
 * made-up series, something the person ruled out or a character they did not
 * ask for can never produce a prompt, whatever the model says.
 *
 * `identified` is the model's own description of the figure. It is read for
 * names on Never these and for a series' exceptions, which the model may
 * mention without filling in the character.
 */
export function decideFigure(matches: VisionMatch[], profile: Profile, identified = ''): FigureDecision {
  const never = onNever(profile, identified);
  if (never) return { outcome: 'skip', best: null, rule: `“${never}” is on Never these.` };

  const interests = new Map(enabledInterests(profile).map((interest) => [interest.id, interest]));
  let best: (BestMatch & { quiet: boolean }) | null = null;
  let rule: string | null = null;

  for (const match of matches) {
    const interest = interests.get(match.interestId);
    if (!interest) continue;

    const ruledOut = onNever(profile, match.character) ?? neverBlocks(profile, interest);
    if (ruledOut) {
      rule ??= `“${ruledOut}” is on Never these.`;
      continue;
    }

    let quiet = false;
    if (interest.want === 'all') {
      const excepted = interest.except.find((name) => (match.character ? sameName(match.character, name) : hasWords(identified, name)));
      if (excepted) {
        rule ??= `${excepted} is one you skip in ${interest.name}.`;
        continue;
      }
    } else if (!isAskedFor(interest, match.character)) {
      // Right series, but not someone asked for. A different named character is
      // not wanted. One Dibs cannot name is worth a quiet look and never a prompt.
      if (match.character) {
        rule ??= `${match.character} is not one of the ${interest.name} characters you asked for.`;
        continue;
      }
      quiet = true;
    }

    if (!best || confidenceRank(match.confidence) > confidenceRank(best.confidence)) {
      best = {
        interestId: interest.id,
        interestName: interest.name,
        character: match.character,
        confidence: match.confidence,
        reason: match.reason,
        quiet,
      };
    }
  }

  if (!best || best.confidence === 'unlikely') return { outcome: 'skip', best: null, rule };
  const { quiet, ...match } = best;
  if (quiet) {
    return { outcome: 'maybe', best: match, rule: `Dibs could not tell which ${match.interestName} character this is, so it only shows here.` };
  }
  if (confidenceRank(match.confidence) >= confidenceRank(profile.promptAt)) return { outcome: 'match', best: match, rule: null };
  return { outcome: 'maybe', best: match, rule: null };
}

const RANK: Record<Outcome, number> = { skip: 0, maybe: 1, match: 2 };

/** Turns what the vision step saw into what the app does. */
export function decide(verdict: VisionVerdict, profile: Profile): Decision {
  // A picture that is no offer, such as the seller's summary of a sale, is wanted by nobody, whatever is in it.
  if (!verdict.forSale) return { outcome: 'skip', best: null, figures: verdict.figures.map(() => ({ outcome: 'skip', best: null, rule: null })) };
  const figures = verdict.figures.map((figure) => decideFigure(figure.matches, profile, figure.identified));
  let top: FigureDecision = { outcome: 'skip', best: null, rule: null };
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
