import { shownPhone } from '../core/people.ts';
import type { Buyer, FigureView, ItemView, Sale } from '../core/types.ts';

/** What to call one figure: the character if known, else what it looks like. */
export function figureName(figure: FigureView): string {
  if (figure.best) return figure.best.character ?? figure.best.interestName;
  return figure.identified && figure.identified !== 'unclear' ? figure.identified : 'Unrecognised figure';
}

const RANK = { match: 0, maybe: 1, skip: 2 } as const;

/** The name to show for an item: the wanted figures in it, else what it looks like. */
export function itemName(item: ItemView): string {
  if (item.status === 'checking') return 'Looking…';
  if (item.status === 'unchecked' || item.status === 'error') return 'Not checked';
  const wanted = item.figures
    .filter((figure) => figure.best && figure.outcome !== 'skip' && !figure.crossedOut)
    .sort((a, b) => RANK[a.outcome] - RANK[b.outcome] || a.number - b.number)
    .map(figureName);
  if (wanted.length === 1) return wanted[0]!;
  if (wanted.length === 2) return `${wanted[0]} and ${wanted[1]}`;
  if (wanted.length > 2) return `${wanted[0]}, ${wanted[1]} and ${wanted.length - 2} more`;
  if (item.best) return item.best.character ?? item.best.interestName;
  if (item.figures.length > 1) return `${item.figures.length} figures`;
  return item.identified && item.identified !== 'unclear' ? item.identified : 'Unrecognised figure';
}

/** What to call a buyer in a sentence: their name, else their number. */
export const buyerName = (buyer: Buyer): string => buyer.name ?? (buyer.phone ? shownPhone(buyer.phone) : 'Someone');

const sameBuyer = (a: Buyer, b: Buyer): boolean => (a.phone && b.phone ? a.phone === b.phone : a.name === b.name);

/**
 * The one other buyer a whole photo went to, when WhatsApp said who: whoever
 * claimed it outright, or the one person who took every figure in it that was
 * not crossed out. Null while anything in it is still up, or some of it is yours.
 */
export function takerOf(item: ItemView): Buyer | null {
  if (item.buyer) return item.buyer;
  const left = item.figures.filter((figure) => !figure.crossedOut);
  if (left.length === 0 || left.some((figure) => figure.takenBy !== 'other')) return null;
  return oneBuyer(left);
}

/** The buyer of these figures, if every one of them went to the same person and WhatsApp said who. */
export function oneBuyer(figures: FigureView[]): Buyer | null {
  const first = figures[0]?.buyer;
  if (!first || figures.some((figure) => !figure.buyer || !sameBuyer(figure.buyer, first))) return null;
  return first;
}

/** The price as the seller typed it, tidied: "450", "550/220/650" or "2000 for all". */
export function priceLabel(sale: Sale): string | null {
  if (sale.mode === 'each' && sale.prices.length > 0) {
    const same = sale.prices.every((price) => price === sale.prices[0]);
    return same && sale.prices.length > 1 ? `${sale.prices[0]} each` : sale.prices.join('/');
  }
  if (sale.total === null) return null;
  return sale.mode === 'set' ? `${sale.total} for all` : String(sale.total);
}

/** One sentence on how a photo of several figures is sold. */
export function saleSentence(item: ItemView): string | null {
  const count = item.figures.length;
  if (count <= 1) return null;
  const wanted = item.figures.filter((figure) => figure.outcome === 'match' && !figure.crossedOut).length;
  const yours = wanted === 0 ? '' : wanted === 1 ? ' One is on your list.' : ` ${wanted} are on your list.`;
  switch (item.sale.mode) {
    case 'set':
      return `Sold together as a set of ${count}${item.sale.total === null ? '' : ` for ${item.sale.total}`}.${yours}`;
    case 'each':
      return `${count} figures, priced separately.${yours}`;
    default:
      return `${count} figures. The caption does not say if they sell separately.${yours}`;
  }
}
