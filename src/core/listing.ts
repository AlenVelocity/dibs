import { normalize } from './interests.ts';
import type { FigureView, Sale } from './types.ts';

/**
 * Reading what sellers and buyers type. Sellers caption a photo with a price:
 * "450" for one figure, "550/220/650" for one price per numbered figure, or
 * "2000 for all" when the photo is sold as a set. Buyers claim with "Sold",
 * or "Sold 1 3" for particular figures.
 */

const SET_WORDS = /\b(all|set|lot|together|combo|bundle|whole|complete)\b/i;
const EACH_WORDS = /\b(each|ea|per\s*(piece|pc|fig|figure|head)|a\s*piece|apiece)\b|\/\s*(pc|piece|fig)\b/i;
const NUMBER = /\d[\d,]*(?:\.\d+)?\s*k?\b/gi;

function toNumber(raw: string): number {
  const thousands = /k$/i.test(raw.trim());
  const value = Number(raw.replace(/[,\sk]/gi, ''));
  return thousands ? value * 1000 : value;
}

const numbersIn = (text: string): number[] => (text.match(NUMBER) ?? []).map(toNumber).filter(Number.isFinite);

/** "1) 550  2) 220" or "1-550, 2-220": a price beside each figure number. */
function numberedPrices(text: string): number[] | null {
  const pairs = [...text.matchAll(/(?<![\d.])#?(\d{1,2})\s*[).:=-]\s*(\d[\d,]*(?:\.\d+)?k?)\b/gi)];
  if (pairs.length < 2) return null;
  const prices: number[] = [];
  for (const [index, pair] of pairs.entries()) {
    if (Number(pair[1]) !== index + 1) return null;
    prices.push(toNumber(pair[2]!));
  }
  return prices;
}

/** "550/220/650": a run of prices separated by slashes. */
function slashPrices(text: string): number[] | null {
  const run = text.match(/\d[\d,.]*\s*k?(?:\s*[/|]\s*\d[\d,.]*\s*k?)+/i);
  if (!run) return null;
  const prices = run[0].split(/[/|]/).map((part) => toNumber(part.trim()));
  return prices.every(Number.isFinite) ? prices : null;
}

/**
 * Works out how a photo is priced from its caption and how many figures it
 * shows. When the caption does not settle it, `hint` (the vision step's own
 * reading of the caption) is used.
 */
export function parseSale(caption: string | null | undefined, figureCount: number, hint?: Sale['mode']): Sale {
  const text = caption?.trim() || null;
  const base = { prices: [] as number[], total: null as number | null, caption: text };
  if (figureCount <= 1) {
    const [only] = text ? numbersIn(text) : [];
    return { ...base, mode: 'single', total: only ?? null };
  }
  if (!text) return { ...base, mode: hint === 'set' || hint === 'each' ? hint : 'unclear' };

  const listed = numberedPrices(text) ?? slashPrices(text);
  if (listed && listed.length >= 2) return { ...base, mode: 'each', prices: listed };

  const numbers = numbersIn(text);
  if (SET_WORDS.test(text) && !EACH_WORDS.test(text)) {
    // "2000 for these 5": the price is the big number, not the count.
    return { ...base, mode: 'set', total: numbers.length > 0 ? Math.max(...numbers) : null };
  }
  if (EACH_WORDS.test(text) && numbers.length > 0) {
    return { ...base, mode: 'each', prices: Array.from({ length: figureCount }, () => numbers[0]!) };
  }
  const total = numbers.length === 1 ? numbers[0]! : null;
  if (hint === 'set') return { ...base, mode: 'set', total };
  if (hint === 'each') return { ...base, mode: 'each', prices: total === null ? [] : Array.from({ length: figureCount }, () => total) };
  return { ...base, mode: 'unclear', total };
}

/** The price of the figure at `index` (counting from 0), when it has its own. */
export const priceAt = (sale: Sale, index: number): number | null =>
  sale.mode === 'each' ? (sale.prices[index] ?? null) : null;

/** Which figure numbers a claim reply names. No numbers means the whole photo. */
export function claimedNumbers(text: string): { all: boolean; numbers: number[] } {
  const words = normalize(text).split(' ');
  const numbers = [...new Set(words.filter((word) => /^\d{1,2}$/.test(word)).map(Number))].filter((n) => n > 0);
  const all = numbers.length === 0 || words.includes('all') || words.includes('both');
  return { all, numbers: all ? [] : numbers.sort((a, b) => a - b) };
}

/** A figure that can still be claimed. */
export const isAvailable = (figure: FigureView): boolean => !figure.crossedOut && figure.takenBy === null;

/** The wanted figures that can still be claimed. */
export const wantedFigures = (figures: FigureView[]): FigureView[] =>
  figures.filter((figure) => figure.outcome === 'match' && isAvailable(figure));

/**
 * What to reply to claim the wanted figures: the group's claim word, plus the
 * figure numbers when the photo holds several that are sold separately.
 */
export function suggestClaim(figures: FigureView[], sale: Sale, claimWord: string): string {
  if (figures.length <= 1 || sale.mode === 'set') return claimWord;
  const numbers = wantedFigures(figures).map((figure) => figure.number);
  return numbers.length > 0 ? `${claimWord} ${numbers.join(' ')}` : claimWord;
}

/** Tidies what the person typed into one line. */
export const cleanClaimText = (text: string): string => text.replace(/\s+/g, ' ').trim();

export const MAX_CLAIM_LENGTH = 200;
