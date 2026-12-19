import { budgetFor, type Profile } from './interests.ts';
import { wantedFigures } from './listing.ts';
import type { FigureView, ItemView } from './types.ts';

/**
 * Replying without asking. The person can set a budget on a series. When a
 * photo shows something from it, Dibs is certain of it, and the
 * caption gives a clear price at or under the budget, the reply is posted
 * straight away. Everything else is asked about as usual.
 *
 * The rule is deliberately narrow, because a reply is a promise to buy:
 *
 *   - the match is "certain", never weaker;
 *   - the caption itself settles the price (`sale.sure`), with no guessing;
 *   - several figures in one photo are claimed by number only when the seller
 *     wrote the numbers on the photo and priced each one;
 *   - everything wanted in the photo has to be within budget. A photo gets one
 *     reply, so if any wanted figure would be left out, the person is asked
 *     about all of them instead;
 *   - a set is never taken this way: its price covers things nobody budgeted for.
 */

export interface BudgetClaim {
  /** What to reply: the claim word, with the figure numbers when the photo has several. */
  text: string;
  /** What was within budget, for the activity log: "Cloud Strife at 250 (budget 500)". */
  why: string;
}

/** Either a reply to post, or, when a budget applied and was not met, why Dibs asks instead. */
export type BudgetDecision = { claim: BudgetClaim } | { claim: null; why: string | null };

const nameOf = (figure: FigureView): string => figure.best?.character ?? figure.best?.interestName ?? figure.identified;

export function withinBudget(item: ItemView, profile: Profile, claimWord: string): BudgetDecision {
  const several = item.figures.length > 1;
  const wanted = wantedFigures(item.figures);
  const budgeted = wanted.flatMap((figure) => {
    const budget = figure.best ? budgetFor(profile, figure.best.interestId) : null;
    return budget === null ? [] : [{ figure, budget, price: several ? figure.price : item.sale.total }];
  });
  if (item.availability !== 'open' || budgeted.length === 0) return { claim: null, why: null };

  if (several && item.sale.mode === 'set') return { claim: null, why: 'It is sold as a set, so Dibs asks even though you set a budget.' };
  if (!item.sale.sure) return { claim: null, why: 'The caption does not make the price clear enough to reply without asking.' };
  if (several && (item.sale.mode !== 'each' || !item.numbered)) {
    return { claim: null, why: 'The figures are not numbered on the photo, so Dibs asks before naming one.' };
  }

  const sure = budgeted.filter(({ figure }) => figure.best?.confidence === 'certain');
  if (sure.length === 0) return { claim: null, why: 'Dibs is not certain enough of this one to reply without asking.' };
  const affordable = sure.filter(({ price, budget }) => price !== null && price > 0 && price <= budget);
  if (affordable.length === 0) {
    const { price, budget } = sure[0]!;
    return { claim: null, why: price === null || price <= 0 ? 'No price was given, so Dibs asks.' : `${price} is over your budget of ${budget}.` };
  }

  if (affordable.length < wanted.length) {
    return { claim: null, why: 'Not everything you want in this photo is within budget, so Dibs asks about all of it.' };
  }

  return {
    claim: {
      text: several ? `${claimWord} ${affordable.map(({ figure }) => figure.number).join(' ')}` : claimWord,
      why: affordable.map(({ figure, price, budget }) => `${nameOf(figure)} at ${price} (budget ${budget})`).join(', '),
    },
  };
}
