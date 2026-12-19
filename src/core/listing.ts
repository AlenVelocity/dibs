import { normalize } from './interests.ts';
import type { FigureView, Sale } from './types.ts';

/**
 * Reading what sellers and buyers type. Sellers caption a photo with a price:
 * "450" for one figure, "550/220/650" for one price per numbered figure, or
 * "2000 for all" when the photo is sold as a set. Many put their own item
 * number first, "457 - 250", which names the item in their list and is not a
 * price. Buyers claim with "Sold", or "Sold 1 3" for particular figures.
 */

const SET_WORDS = /\b(all|set|lot|together|combo|bundle|whole|complete)\b/i;
const EACH_WORDS = /\b(each|ea|per\s*(piece|pc|fig|figure|head)|a\s*piece|apiece)\b|\/\s*(pc|piece|fig)\b/i;
const EVERY_EACH_WORD = new RegExp(EACH_WORDS.source, 'gi');
const NUMBER = /\d[\d,]*(?:\.\d+)?\s*k?\b/gi;
const AMOUNT = String.raw`\d[\d,]*(?:\.\d+)?\s*k?`;
/** A number written as money: "₹250", "Rs. 250", "250/-", "250 rs". */
const MONEY_BEFORE = new RegExp(String.raw`(?:[₹$€£¥]|(?<![a-z])(?:rs\.?|inr))\s*(${AMOUNT})\b`, 'gi');
const MONEY_AFTER = new RegExp(String.raw`(${AMOUNT})\s*(?:\/-|₹|(?:rs|inr|rupees?)\b)`, 'gi');
/** Marks and words that go with a price without saying anything about the item. */
const PRICE_DRESSING = /[₹$€£¥]|\/-|(?<![a-z])(?:rs|inr|rupees?|only|fixed|firm|final|nett?|price|plus|shipping|ship|extra)\b/gi;

function toNumber(raw: string): number {
  const thousands = /k$/i.test(raw.trim());
  const value = Number(raw.replace(/[,\sk]/gi, ''));
  return thousands ? value * 1000 : value;
}

const numbersIn = (text: string): number[] => (text.match(NUMBER) ?? []).map(toNumber).filter(Number.isFinite);

/** The numbers in a caption that are written as money. Each is counted once. */
function moneyIn(text: string): number[] {
  const found = new Map<number, number>();
  for (const match of text.matchAll(MONEY_BEFORE)) found.set(match.index + match[0].length - match[1]!.length, toNumber(match[1]!));
  for (const match of text.matchAll(MONEY_AFTER)) found.set(match.index, toNumber(match[1]!));
  return [...found.values()].filter(Number.isFinite);
}

/**
 * True when a caption is nothing but numbers and what goes with a price:
 * "250", "₹1,250/-", "250 fixed", "550/220/650". Anything that says more
 * ("2 pcs", "15cm", a name) is not, because the number may not be the price.
 */
const isBare = (text: string): boolean => !/\p{L}/u.test(text.replace(NUMBER, ' ').replace(PRICE_DRESSING, ' '));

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

/** What is known about the seller when a caption is read. */
export interface CaptionContext {
  /** The item number on this seller's photo before this one, when they number their items. */
  after?: number | null;
}

/** How far a seller's numbering may jump between two photos and still be the same run. */
const NUMBERING_STEP = 3;

const SPACE = String.raw`[^\S\n]*`;
/** "#457", "No. 457", "Item 457", "Code: 457": a number the seller says is the item's. */
const MARKED_NO = new RegExp(String.raw`^${SPACE}(?:#|(?:item|lot|code|sr|sl|no)\b\.?${SPACE}(?:no\b\.?|#)?${SPACE}[:#]?)${SPACE}(\d{1,6})\b${SPACE}[-–—:).=,]*`, 'im');
/** "457 - 250", "457) 250", "457: 250": a number set apart from what follows it. */
const SEPARATED_NO = new RegExp(String.raw`^${SPACE}(\d{1,6})${SPACE}(?:[-–—:)=\]>]|\.(?!\d))${SPACE}(?=\S)`, 'm');
/** "457 250": a number, a gap, then another number. Only a guess, and only in a caption of bare numbers. */
const LEADING_NO = /^\s*(\d{1,6})\s+(?=(?:[₹$€£¥]|rs\.?|inr)?\s*\d)/i;

interface Split {
  itemNo: number | null;
  /** The caption without the item number. */
  rest: string;
  /** True when nothing in the caption marks the number as the item's: it only looks like one. */
  guessed: boolean;
}

/**
 * Takes the seller's item number off a caption. A number is the item's when
 * the seller marks it ("#457", "No. 457") or sets it apart from a price that
 * follows ("457 - 250"). Two bare numbers ("457 250") are read the same way,
 * as a guess. A lone number that carries on the seller's numbering ("459"
 * after 458) is the item's, with no price given.
 */
function splitItemNo(text: string, after: number | null): Split {
  const cut = (match: RegExpMatchArray): string => text.slice(0, match.index) + text.slice(match.index! + match[0].length);
  const marked = text.match(MARKED_NO);
  if (marked) return { itemNo: Number(marked[1]), rest: cut(marked), guessed: false };

  const separated = text.match(SEPARATED_NO);
  // "250 - Cloud Strife" has nothing after the number that could be a price, so 250 is the price.
  if (separated && numbersIn(cut(separated)).length > 0) return { itemNo: Number(separated[1]), rest: cut(separated), guessed: false };

  if (isBare(text)) {
    const numbers = numbersIn(text);
    const leading = text.match(LEADING_NO);
    if (leading && numbers.length > 1) return { itemNo: Number(leading[1]), rest: cut(leading), guessed: true };
    const [only] = numbers;
    const carriesOn = after !== null && only !== undefined && Number.isInteger(only) && only > after && only - after <= NUMBERING_STEP;
    if (numbers.length === 1 && carriesOn && /^\D*\d{1,6}\D*$/.test(text) && moneyIn(text).length === 0) {
      return { itemNo: only, rest: '', guessed: true };
    }
  }
  return { itemNo: null, rest: text, guessed: false };
}

/**
 * True when the caption itself says the picture is a summary of what was sold,
 * and so not an offer: "Summary of 18th December (Lot 2612/075)". Sellers post
 * these after a sale, as one sheet of everything that went and to whom. The
 * rule is kept to captions that open with the word, or say "summary of", so a
 * price with a stray word in it is still read as a price.
 */
export function saysSummary(caption: string | null | undefined): boolean {
  const text = (caption ?? '').trim();
  return /^[^\p{L}\p{N}]*(summary|summaries|recap)\b/iu.test(text) || /\bsummary\s+of\b/i.test(text);
}

/**
 * Works out how a photo is priced from its caption and how many figures it
 * shows. When the caption does not settle it, `hint` (the vision step's own
 * reading of the caption) is used. `sure` in the answer says whether the
 * caption alone settled it.
 */
export function parseSale(caption: string | null | undefined, figureCount: number, hint?: Sale['mode'], context: CaptionContext = {}): Sale {
  const text = caption?.trim() || null;
  const base = { prices: [] as number[], total: null as number | null, itemNo: null as number | null, sure: false, caption: text };
  const several = figureCount > 1;
  if (!text) return { ...base, mode: !several ? 'single' : hint === 'set' || hint === 'each' ? hint : 'unclear' };

  // "1) 550  2) 220": the numbers in front are the figures', not the item's.
  const perFigure = several ? numberedPrices(text) : null;
  if (perFigure) {
    const sure = perFigure.length === figureCount && isBare(text) && numbersIn(text).length === perFigure.length * 2;
    return { ...base, mode: 'each', prices: perFigure, sure };
  }

  const { itemNo, rest, guessed } = splitItemNo(text, context.after ?? null);
  const numbers = numbersIn(rest);
  const money = moneyIn(rest);
  const found = { ...base, itemNo };

  if (!several) {
    if (numbers.length === 1) return { ...found, mode: 'single', total: numbers[0]!, sure: money.length === 1 || (!guessed && isBare(rest)) };
    // "2 pcs ₹250": only one of the numbers is written as money.
    if (money.length === 1) return { ...found, mode: 'single', total: money[0]!, sure: true };
    // Several numbers and nothing to tell them apart. The price is most often the largest.
    return { ...found, mode: 'single', total: numbers.length > 0 ? Math.max(...numbers) : null };
  }

  const byNumber = numberedPrices(rest);
  const listed = byNumber ?? slashPrices(rest);
  if (listed && listed.length >= 2) {
    // Nothing else in the caption: no stray number that could change what the list means.
    const nothingElse = isBare(rest) && numbers.length === listed.length * (byNumber ? 2 : 1);
    return { ...found, mode: 'each', prices: listed, sure: !guessed && listed.length === figureCount && nothingElse };
  }

  const each = EACH_WORDS.test(rest);
  if (SET_WORDS.test(rest) && !each) {
    // "2000 for these 5": the price is the big number, not the count.
    return { ...found, mode: 'set', total: numbers.length > 0 ? Math.max(...numbers) : null, sure: !guessed && numbers.length === 1 };
  }
  if (each && numbers.length > 0) {
    const sure = !guessed && numbers.length === 1 && isBare(rest.replace(EVERY_EACH_WORD, ' '));
    return { ...found, mode: 'each', prices: Array.from({ length: figureCount }, () => numbers[0]!), sure };
  }
  const total = numbers.length === 1 ? numbers[0]! : null;
  if (hint === 'set') return { ...found, mode: 'set', total };
  if (hint === 'each') return { ...found, mode: 'each', prices: total === null ? [] : Array.from({ length: figureCount }, () => total) };
  return { ...found, mode: 'unclear', total };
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
export function suggestClaim(figures: FigureView[], sale: Sale, claimWord: string, answered: readonly number[] = []): string {
  if (figures.length <= 1 || sale.mode === 'set') return claimWord;
  // `answered` are numbers a reply has gone for already, so they are not named again.
  const numbers = wantedFigures(figures)
    .map((figure) => figure.number)
    .filter((number) => !answered.includes(number));
  return numbers.length > 0 ? `${claimWord} ${numbers.join(' ')}` : claimWord;
}

/** Tidies what the person typed into one line. */
export const cleanClaimText = (text: string): string => text.replace(/\s+/g, ' ').trim();

export const MAX_CLAIM_LENGTH = 200;
