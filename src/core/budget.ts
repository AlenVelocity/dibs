import { budgetFor, type Profile } from './interests.ts';
import { wantedFigures } from './listing.ts';
import type { Confidence, FigureView, ItemView } from './types.ts';

/**
 * Replying without asking. The person can put a price beside a series and set
 * the most Dibs may spend in a day. When a photo shows something from that
 * series, Dibs is certain of it, and the caption gives a plain price at or
 * under the series' price, the reply is posted straight away. Everything else
 * is asked about as usual.
 *
 * The rule is deliberately narrow, because a reply is a promise to buy:
 *
 *   - the match is "certain", never weaker;
 *   - the caption itself settles the price (`sale.sure`), with no guessing;
 *   - the reply has to fit in what is left of the day's limit;
 *   - several figures in one photo are claimed by number only when the seller
 *     wrote the numbers on the photo and priced each one. Dibs claims the ones
 *     that fit and asks about the rest;
 *   - a set is never taken this way: its price covers things nobody priced.
 *
 * Whenever a price applied and Dibs asks anyway, it says in one line what
 * stopped it.
 */

/** A number the way it is shown everywhere: 1,750. */
export const money = (amount: number): string => amount.toLocaleString('en-US');

const CONFIDENCE: Record<Confidence, string> = { certain: 'Certain', likely: 'Likely', possible: 'Possible', unlikely: 'Unlikely' };

export interface BudgetClaim {
  /** What to reply: the claim word, with the figure numbers when the photo has several. */
  text: string;
  /** What the reply commits to paying. Held against the day's limit. */
  amount: number;
  /** The figure numbers it names, when the photo has several. Null when it answers for the whole photo. */
  numbers: number[] | null;
  /** True when other wanted figures in the photo are left for the person to answer. */
  partial: boolean;
  /** Why this was within the rule, for the photo's details: "Certain, 650, within your 800 for Final Fantasy VII." */
  why: string;
  /** The same in passing, for the activity log: "at 650, within your 800". */
  log: string;
  /** What to say when Dibs is not replying by itself: "Within your 800." */
  within: string;
}

export interface BudgetDecision {
  /** A reply to post, or null when Dibs asks. */
  claim: BudgetClaim | null;
  /** Why Dibs asks instead. Null when no price applied, so there is nothing to explain. */
  why: string | null;
  /** True when only the day's limit was in the way. */
  overLimit: boolean;
}

export interface BudgetOptions {
  /** What is left of the day's limit. */
  room: number;
  /** Answer as if Dibs were replying by itself, to say what it would have done. The day's limit is left out of it. */
  rehearse?: boolean;
}

const nameOf = (figure: FigureView): string => figure.best?.character ?? figure.best?.interestName ?? figure.identified;
const asks = (why: string | null): BudgetDecision => ({ claim: null, why, overLimit: false });
const list = (parts: (string | number)[]): string => (parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`);

export function withinBudget(item: ItemView, profile: Profile, claimWord: string, options: BudgetOptions): BudgetDecision {
  const several = item.figures.length > 1;
  const wanted = wantedFigures(item.figures);
  const priced = wanted.flatMap((figure) => {
    const budget = figure.best ? budgetFor(profile, figure.best.interestId, options.rehearse) : null;
    return budget === null ? [] : [{ figure, budget, price: several ? figure.price : item.sale.total }];
  });
  if (item.availability !== 'open' || priced.length === 0) return asks(null);

  if (several && item.sale.mode === 'set') {
    const sum = priced.reduce((total, { budget }) => total + budget, 0);
    const whose = priced.length < item.figures.length ? ` for the ${priced.length} you want` : '';
    const price = item.sale.total === null ? 'Sold as a set.' : `Sold as a set: ${money(item.sale.total)} for ${item.figures.length}.`;
    return asks(`${price} Your prices${whose} add up to ${money(sum)}. A set is always asked.`);
  }
  if (!item.sale.sure) return asks('The caption has no plain price.');
  if (several && (item.sale.mode !== 'each' || !item.numbered)) {
    return asks('The figures are not numbered on the photo, so Dibs asks before naming one.');
  }

  const fits = priced.filter(({ figure, price, budget }) => figure.best?.confidence === 'certain' && price !== null && price > 0 && price <= budget);
  if (fits.length === 0) {
    const { figure, price, budget } = priced[0]!;
    const series = figure.best!.interestName;
    if (price === null || price <= 0) return asks('No price was given.');
    if (price > budget) return asks(`${money(price)} is over your ${money(budget)} for ${series}.`);
    return asks(`${CONFIDENCE[figure.best!.confidence]}, not certain. Dibs replies by itself only when certain.`);
  }

  const amount = fits.reduce((total, { price }) => total + price!, 0);
  if (!options.rehearse && amount > options.room) {
    const limit = profile.dayLimit ?? 0;
    const why = options.room <= 0 ? `Today’s ${money(limit)} is used up.` : `${money(amount)} would go over today’s ${money(limit)}.`;
    return { claim: null, why, overLimit: true };
  }

  const numbers = several ? fits.map(({ figure }) => figure.number) : null;
  const one = fits.length === 1 ? fits[0]! : null;
  return {
    claim: {
      text: numbers ? `${claimWord} ${numbers.join(' ')}` : claimWord,
      amount,
      numbers,
      partial: fits.length < wanted.length,
      why: one
        ? `Certain, ${money(one.price!)}, within your ${money(one.budget)} for ${one.figure.best!.interestName}.`
        : `Certain: ${fits.map(({ figure, price, budget }) => `${nameOf(figure)} ${money(price!)}, within your ${money(budget)}`).join('; ')}.`,
      log: one ? `at ${money(one.price!)}, within your ${money(one.budget)}` : `at ${money(amount)} in all, each within its price`,
      within: one && !several ? `Within your ${money(one.budget)}.` : `${numbers!.length === 1 ? 'Number' : 'Numbers'} ${list(numbers!)} ${numbers!.length === 1 ? 'is' : 'are'} within your prices.`,
    },
    why: null,
    overLimit: false,
  };
}

/**
 * What Dibs would have replied to this photo by itself with the prices as they
 * are now, whether or not it may. For showing only: it reads the photo as it
 * was posted, so one that has gone since still counts, and it leaves the day's
 * limit out. Nothing is approved or sent from here.
 */
export function wouldReply(item: ItemView, profile: Profile, claimWord: string): BudgetClaim | null {
  if (item.figures.length === 0) return null;
  const asPosted: ItemView = { ...item, availability: 'open', figures: item.figures.map((figure) => ({ ...figure, takenBy: null })) };
  return withinBudget(asPosted, profile, claimWord, { room: Infinity, rehearse: true }).claim;
}
