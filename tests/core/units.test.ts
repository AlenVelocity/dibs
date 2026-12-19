import { describe, expect, it } from 'vitest';
import { Classifier } from '../../src/core/classifier.ts';
import { decide } from '../../src/core/decide.ts';
import {
  addStarterPack,
  emptyProfile,
  InterestSchema,
  ProfileSchema,
  slugify,
  STARTER_PACKS,
  type Profile,
} from '../../src/core/interests.ts';
import { withinBudget } from '../../src/core/budget.ts';
import { budgetFor, hasBudgets, withoutBudgets } from '../../src/core/interests.ts';
import { claimedNumbers, cleanClaimText, parseSale, priceAt, suggestClaim } from '../../src/core/listing.ts';
import { defaultGroupSettings, defaultSettings, isClaimText, SettingsSchema } from '../../src/core/settings.ts';
import type { Confidence, FigureView, ItemView } from '../../src/core/types.ts';
import { buildSystemPrompt } from '../../src/core/vision/prompt.ts';
import type { VisionMatch, VisionProvider, VisionVerdict } from '../../src/core/vision/provider.ts';
import { jrpgProfile } from './helpers.ts';

const image = (text: string) => ({ mime: 'image/png', bytes: new TextEncoder().encode(text) });
/** One verdict figure per argument; a bare list of matches is a one-figure photo. */
const scene = (...figures: (VisionMatch[] | { matches: VisionMatch[]; crossedOut: boolean })[]): VisionVerdict => ({
  numbered: figures.length > 1,
  sale: 'unclear',
  figures: figures.map((figure, index) => ({
    number: index + 1,
    crossedOut: Array.isArray(figure) ? false : figure.crossedOut,
    identified: 'x',
    matches: Array.isArray(figure) ? figure : figure.matches,
  })),
});
const verdict = (matches: VisionMatch[]): VisionVerdict => scene(matches);
const match = (interestId: string, character: string | null, confidence: VisionMatch['confidence']): VisionMatch => ({
  interestId,
  character,
  confidence,
  reason: 'test',
});

describe('interests', () => {
  it('the starter pack is a valid profile and is not added twice', () => {
    const once = jrpgProfile();
    const twice = addStarterPack(once, STARTER_PACKS[0]!);
    expect(ProfileSchema.safeParse(once).success).toBe(true);
    expect(twice.interests).toHaveLength(once.interests.length);
    expect(twice.lookalikes).toHaveLength(once.lookalikes.length);
    expect(once.interests.map((interest) => interest.name)).toEqual([
      'Final Fantasy VII',
      'Final Fantasy VIII',
      'Final Fantasy XV',
      'Final Fantasy XVI',
      'Persona',
      'Shin Megami Tensei',
      'Pokémon',
      'The Legend of Zelda',
    ]);
  });

  it('adding a pack keeps what the person already had', () => {
    const mine: Profile = { ...emptyProfile(), interests: [InterestSchema.parse({ id: 'ff7', name: 'My FF7', scope: 'any' })] };
    const merged = addStarterPack(mine, STARTER_PACKS[0]!);
    expect(merged.interests.find((interest) => interest.id === 'ff7')!.name).toBe('My FF7');
  });

  it('rejects "only these characters" with no characters, and duplicate ids', () => {
    expect(InterestSchema.safeParse({ id: 'a', name: 'A', scope: 'listed', characters: [] }).success).toBe(false);
    const one = InterestSchema.parse({ id: 'a', name: 'A' });
    expect(ProfileSchema.safeParse({ ...emptyProfile(), interests: [one, one] }).success).toBe(false);
  });

  it('makes unique ids from names', () => {
    expect(slugify('Dragon Quest XI')).toBe('dragon-quest-xi');
    expect(slugify('Pokémon', ['pokemon'])).toBe('pokemon-2');
    expect(slugify('!!!')).toBe('interest');
  });
});

describe('deciding', () => {
  const profile = jrpgProfile();

  it('prompts at or above the chosen level and keeps weaker ones as maybes', () => {
    expect(decide(verdict([match('ff7', 'Cloud Strife', 'likely')]), profile).outcome).toBe('match');
    expect(decide(verdict([match('ff7', 'Cloud Strife', 'possible')]), profile).outcome).toBe('maybe');
    expect(decide(verdict([match('ff7', 'Cloud Strife', 'unlikely')]), profile).outcome).toBe('skip');
    expect(decide(verdict([]), profile).outcome).toBe('skip');
    expect(decide(verdict([match('ff7', 'Cloud Strife', 'likely')]), { ...profile, promptAt: 'certain' }).outcome).toBe('maybe');
    expect(decide(verdict([match('ff7', 'Cloud Strife', 'possible')]), { ...profile, promptAt: 'possible' }).outcome).toBe('match');
  });

  it('ignores interest ids the model made up or the person turned off', () => {
    expect(decide(verdict([match('kingdom-hearts', 'Sora', 'certain')]), profile).outcome).toBe('skip');
    const off = structuredClone(profile);
    off.interests[0]!.enabled = false;
    expect(decide(verdict([match('ff7', 'Cloud Strife', 'certain')]), off).outcome).toBe('skip');
  });

  it('decides each figure in a photo and names the photo after the strongest', () => {
    const result = decide(scene([match('persona', 'Joker', 'possible')], [match('zelda', 'Link', 'certain')], []), profile);
    expect(result.figures.map((figure) => figure.outcome)).toEqual(['maybe', 'match', 'skip']);
    expect(result.outcome).toBe('match');
    expect(result.best).toMatchObject({ interestId: 'zelda', character: 'Link' });
  });

  it('a crossed-out figure cannot make a photo wanted', () => {
    const cloud = { matches: [match('ff7', 'Cloud Strife', 'certain')], crossedOut: true };
    expect(decide(scene(cloud, []), profile)).toMatchObject({ outcome: 'skip', best: null });
    expect(decide(scene(cloud, [match('persona', 'Joker', 'likely')]), profile).best).toMatchObject({ character: 'Joker' });
  });

  it('with "only these characters": other characters are skipped, unknown ones are a maybe', () => {
    const listed = structuredClone(profile);
    listed.interests[0]!.scope = 'listed';
    listed.interests[0]!.characters = [{ name: 'Cloud Strife', cues: '' }];
    expect(decide(verdict([match('ff7', 'Cloud', 'certain')]), listed).outcome).toBe('match');
    expect(decide(verdict([match('ff7', 'Sephiroth', 'certain')]), listed).outcome).toBe('skip');
    expect(decide(verdict([match('ff7', null, 'certain')]), listed).outcome).toBe('maybe');
  });
});

describe('vision instructions', () => {
  it('are built from the profile and leave out what is turned off', () => {
    const profile = jrpgProfile();
    profile.interests[1]!.enabled = false;
    profile.interests.push(InterestSchema.parse({ id: 'dq', name: 'Dragon Quest', scope: 'listed', characters: [{ name: 'Slime', cues: 'blue teardrop blob' }], notes: 'Not Dragon Ball.' }));
    const prompt = buildSystemPrompt(profile);
    expect(prompt).toContain('id: ff7');
    expect(prompt).toContain('- Slime: blue teardrop blob');
    expect(prompt).toContain('Not Dragon Ball.');
    expect(prompt).toContain('only the characters named here');
    expect(prompt).toContain('- Jujutsu Kaisen');
    expect(prompt).not.toContain('Final Fantasy VIII');
    expect(buildSystemPrompt(profile)).toBe(prompt);
  });
});

describe('group settings', () => {
  it('recognises short claim replies and nothing longer', () => {
    const group = defaultGroupSettings('G');
    for (const text of ['Sold', 'sold!!', 'SOLD pls', 'mine', 'Taken 🙋', 'Sold 2', 'sold 1 and 3', 'Sold 1, 2 & 4 pls', 'sold all']) {
      expect(isClaimText(text, group), text).toBe(true);
    }
    for (const text of ['', 'how much?', 'is this one sold or still available today?', 'solder', '2', 'is 2 sold to someone already']) {
      expect(isClaimText(text, group), text).toBe(false);
    }
    expect(isClaimText('dibs', { ...group, claimText: 'Dibs' })).toBe(true);
  });

  it('starts in practice mode and refuses a multi-line claim text', () => {
    expect(defaultSettings().mode).toBe('practice');
    const bad = { version: 1, groups: { g: { name: 'G', claimText: 'Sold\nand more' } } };
    expect(SettingsSchema.safeParse(bad).success).toBe(false);
  });
});

describe('reading captions and claims', () => {
  it('reads a single price', () => {
    expect(parseSale('450', 1)).toMatchObject({ mode: 'single', total: 450 });
    expect(parseSale('₹1,250/-', 1)).toMatchObject({ mode: 'single', total: 1250 });
    expect(parseSale('2.5k', 1)).toMatchObject({ mode: 'single', total: 2500 });
    expect(parseSale(undefined, 1)).toMatchObject({ mode: 'single', total: null, caption: null });
  });

  it('takes the seller’s item number off the front, and reads the price after it', () => {
    // The two captions the Bidheaven seller really typed.
    expect(parseSale('457- 250', 1)).toMatchObject({ mode: 'single', itemNo: 457, total: 250, sure: true });
    expect(parseSale('458- 250', 1)).toMatchObject({ mode: 'single', itemNo: 458, total: 250, sure: true });
    for (const caption of ['457 - 250', '457-250', '457-250/-', '457) 250 fixed', '457: ₹250', '#457 250', 'No. 457 Rs 250', 'Item 457 - 250']) {
      expect(parseSale(caption, 1), caption).toMatchObject({ itemNo: 457, total: 250, sure: true });
    }
    expect(parseSale('Item 12: 1.5k', 1)).toMatchObject({ itemNo: 12, total: 1500 });
    // The number is the item's whatever the photo holds.
    expect(parseSale('457- 550/220/650', 3)).toMatchObject({ mode: 'each', itemNo: 457, prices: [550, 220, 650], sure: true });
    expect(parseSale('457- 2000 for all', 5)).toMatchObject({ mode: 'set', itemNo: 457, total: 2000 });
    expect(parseSale('457- 250', 3)).toMatchObject({ mode: 'unclear', itemNo: 457, total: 250, sure: false });
    expect(parseSale('457- 250', 3, 'each')).toMatchObject({ mode: 'each', itemNo: 457, prices: [250, 250, 250], sure: false });
  });

  it('does not mistake a price, or a figure number, for an item number', () => {
    expect(parseSale('450', 1)).toMatchObject({ itemNo: null, total: 450, sure: true });
    expect(parseSale('250 - Cloud Strife', 1)).toMatchObject({ itemNo: null, total: 250 });
    expect(parseSale('250/-', 1)).toMatchObject({ itemNo: null, total: 250, sure: true });
    expect(parseSale('2.5k', 1)).toMatchObject({ itemNo: null, total: 2500 });
    expect(parseSale('1) 550  2) 220  3) 650', 3)).toMatchObject({ itemNo: null, prices: [550, 220, 650] });
    expect(parseSale('12- 1) 550 2) 220', 2)).toMatchObject({ itemNo: 12, prices: [550, 220] });
    expect(parseSale('Set of 5 - 2000', 5)).toMatchObject({ mode: 'set', itemNo: null, total: 2000 });
  });

  it('guesses when two bare numbers are all there is, and says it is a guess', () => {
    expect(parseSale('457 250', 1)).toMatchObject({ itemNo: 457, total: 250, sure: false });
    expect(parseSale('457 550/220/650', 3)).toMatchObject({ itemNo: 457, prices: [550, 220, 650], sure: false });
    // Written as money, the second number is the price for certain.
    expect(parseSale('457 ₹250', 1)).toMatchObject({ itemNo: 457, total: 250, sure: true });
    expect(parseSale('250 + 50 shipping', 1)).toMatchObject({ itemNo: null, total: 250, sure: false });
  });

  it('reads a lone number as the item’s when it carries on the seller’s numbering', () => {
    expect(parseSale('459', 1, undefined, { after: 458 })).toMatchObject({ itemNo: 459, total: null, sure: false });
    expect(parseSale('461', 1, undefined, { after: 458 })).toMatchObject({ itemNo: 461, total: null });
    // Not the next few numbers, so it is a price.
    expect(parseSale('500', 1, undefined, { after: 458 })).toMatchObject({ itemNo: null, total: 500, sure: true });
    expect(parseSale('459', 1)).toMatchObject({ itemNo: null, total: 459 });
    expect(parseSale('₹459', 1, undefined, { after: 458 })).toMatchObject({ itemNo: null, total: 459 });
    // With a price after it, the numbering changes nothing.
    expect(parseSale('459- 300', 1, undefined, { after: 458 })).toMatchObject({ itemNo: 459, total: 300, sure: true });
  });

  it('is only sure of a price when the caption says nothing else', () => {
    for (const caption of ['450', '₹1,250/-', '250 fixed', 'Rs. 250 only', '457- 250', 'Cloud Strife ₹250']) {
      expect(parseSale(caption, 1).sure, caption).toBe(true);
    }
    for (const caption of ['Cloud Strife 250', '2 pcs', '2 pcs 250', '457- 2 pcs 250', '457- 250 Cloud', '1/7 scale 3500', 'was 300 now 250']) {
      expect(parseSale(caption, 1).sure, caption).toBe(false);
    }
    // With several numbers and nothing to tell them apart, the largest is shown.
    expect(parseSale('2 pcs 250', 1).total).toBe(250);
    expect(parseSale('1/7 scale 3500', 1).total).toBe(3500);
    expect(parseSale('15cm figure', 1).total).toBeNull();

    expect(parseSale('550/220/650', 3).sure).toBe(true);
    expect(parseSale('300 each', 4).sure).toBe(true);
    expect(parseSale('2000 for all', 5).sure).toBe(true);
    // One price short, a name in the caption, a reading taken from the vision step: not sure.
    expect(parseSale('550/220', 3).sure).toBe(false);
    expect(parseSale('550/220/650 cloud tifa naruto', 3).sure).toBe(false);
    expect(parseSale('2000 for these 5 together', 5).sure).toBe(false);
    expect(parseSale('900', 3, 'each').sure).toBe(false);
    expect(parseSale(undefined, 1).sure).toBe(false);
  });

  it('reads a price for each numbered figure', () => {
    expect(parseSale('550/220/650', 3)).toMatchObject({ mode: 'each', prices: [550, 220, 650] });
    expect(parseSale('550 / 220 / 650 only', 3)).toMatchObject({ mode: 'each', prices: [550, 220, 650] });
    expect(parseSale('1) 550  2) 220  3) 650', 3)).toMatchObject({ mode: 'each', prices: [550, 220, 650] });
    expect(parseSale('1-550, 2-220', 2)).toMatchObject({ mode: 'each', prices: [550, 220] });
    expect(parseSale('300 each', 4)).toMatchObject({ mode: 'each', prices: [300, 300, 300, 300] });
    expect(priceAt(parseSale('550/220/650', 3), 1)).toBe(220);
    expect(priceAt(parseSale('550/220', 3), 2)).toBeNull();
  });

  it('reads one price for a whole set', () => {
    expect(parseSale('2000 for all', 5)).toMatchObject({ mode: 'set', total: 2000 });
    expect(parseSale('Set of 5 - 2000', 5)).toMatchObject({ mode: 'set', total: 2000 });
    expect(parseSale('2000 for these 5 together', 5)).toMatchObject({ mode: 'set', total: 2000 });
  });

  it('says so when a caption does not settle it, and then takes the vision step’s reading', () => {
    expect(parseSale('900', 3)).toMatchObject({ mode: 'unclear', total: 900 });
    expect(parseSale(undefined, 3)).toMatchObject({ mode: 'unclear' });
    expect(parseSale('900', 3, 'set')).toMatchObject({ mode: 'set', total: 900 });
    expect(parseSale('900', 3, 'each')).toMatchObject({ mode: 'each', prices: [900, 900, 900] });
    // A clear caption wins over the hint.
    expect(parseSale('550/220/650', 3, 'set').mode).toBe('each');
  });

  it('reads which figures a claim names', () => {
    expect(claimedNumbers('Sold')).toEqual({ all: true, numbers: [] });
    expect(claimedNumbers('sold 2')).toEqual({ all: false, numbers: [2] });
    expect(claimedNumbers('Sold 3, 1 & 3')).toEqual({ all: false, numbers: [1, 3] });
    expect(claimedNumbers('sold all 3')).toEqual({ all: true, numbers: [] });
  });

  it('suggests the claim word, with numbers only when figures sell separately', () => {
    const figure = (number: number, outcome: FigureView['outcome'], extra: Partial<FigureView> = {}): FigureView => ({
      number, outcome, crossedOut: false, takenBy: null, identified: 'x', best: null, price: null, ...extra,
    });
    const trio = [figure(1, 'match'), figure(2, 'match'), figure(3, 'skip')];
    expect(suggestClaim([figure(1, 'match')], parseSale('450', 1), 'Sold')).toBe('Sold');
    expect(suggestClaim(trio, parseSale('550/220/650', 3), 'Sold')).toBe('Sold 1 2');
    expect(suggestClaim(trio, parseSale('2000 for all', 3), 'Sold')).toBe('Sold');
    expect(suggestClaim(trio, parseSale('900', 3), 'Mine')).toBe('Mine 1 2');
    expect(suggestClaim([figure(1, 'match'), figure(2, 'match', { takenBy: 'other' }), figure(3, 'match', { crossedOut: true })], parseSale('1/2/3', 3), 'Sold')).toBe('Sold 1');
    expect(cleanClaimText('  Sold\n 1   2 ')).toBe('Sold 1 2');
  });
});

describe('budgets', () => {
  const withBudgets = (): Profile => {
    const profile = jrpgProfile();
    const ff7 = profile.interests.find((interest) => interest.id === 'ff7')!;
    ff7.budget = 800;
    return profile;
  };
  const best = (interestId: string, character: string | null, confidence: Confidence) => ({ interestId, interestName: interestId, character, confidence, reason: 'test' });
  const figure = (number: number, character: string | null, confidence: Confidence, price: number | null = null, extra: Partial<FigureView> = {}): FigureView => ({
    number, outcome: 'match', crossedOut: false, takenBy: null, identified: 'x', best: best('ff7', character, confidence), price, ...extra,
  });
  const photo = (caption: string, figures: FigureView[], extra: Partial<ItemView> = {}): ItemView => ({
    id: 'g|m', ref: { groupId: 'g', messageId: 'm', senderId: 's' }, groupName: 'G', lotId: 'l', timestamp: 0, imageId: 'i', status: 'match', identified: null,
    figures, numbered: figures.length > 1, sale: parseSale(caption, figures.length), best: null, note: null, availability: 'open', missed: false,
    promptState: null, claim: null, forwards: [], earlier: false, ...extra,
  });

  it('belong to a series, and none means none', () => {
    const profile = withBudgets();
    expect(budgetFor(profile, 'ff7')).toBe(800);
    expect(budgetFor(profile, 'persona')).toBeNull();
    expect(budgetFor(profile, 'made-up')).toBeNull();
    expect(hasBudgets(profile)).toBe(true);
    expect(hasBudgets(jrpgProfile())).toBe(false);
  });

  it('are paused together, and a series that is switched off has none', () => {
    const paused = { ...withBudgets(), budgetsOn: false };
    expect(budgetFor(paused, 'ff7')).toBeNull();
    const off = withBudgets();
    off.interests.find((interest) => interest.id === 'ff7')!.enabled = false;
    expect(budgetFor(off, 'ff7')).toBeNull();
    expect(hasBudgets(off)).toBe(false);
  });

  it('are left out of a list that is shared, and a list saved before budgets existed still opens', () => {
    const shared = withoutBudgets({ ...withBudgets(), budgetsOn: false });
    expect(hasBudgets(shared)).toBe(false);
    expect(shared.budgetsOn).toBe(true);
    expect(JSON.stringify(shared)).not.toContain('800');
    expect(shared.interests.map((interest) => interest.name)).toEqual(jrpgProfile().interests.map((interest) => interest.name));

    const old = { version: 1, promptAt: 'likely', lookalikes: [], interests: [{ id: 'ff7', name: 'Final Fantasy VII', characters: [{ name: 'Cloud Strife', cues: '' }] }] };
    const opened = ProfileSchema.parse(old);
    expect(opened.budgetsOn).toBe(true);
    expect(opened.interests[0]).toMatchObject({ budget: null, characters: [{ name: 'Cloud Strife' }] });
    // For a day a character could have a budget of its own. Such a file still opens, and that number is dropped.
    const perCharacter = ProfileSchema.parse({ ...old, interests: [{ ...old.interests[0], budget: 300, characters: [{ name: 'Cloud Strife', cues: '', budget: 900 }] }] });
    expect(perCharacter.interests[0]).toEqual(expect.objectContaining({ budget: 300, characters: [{ name: 'Cloud Strife', cues: '' }] }));
    expect(budgetFor(perCharacter, 'ff7')).toBe(300);
    expect(InterestSchema.safeParse({ id: 'a', name: 'A', budget: 0 }).success).toBe(false);
    expect(InterestSchema.safeParse({ id: 'a', name: 'A', budget: 250.5 }).success).toBe(false);
  });

  it('reply without asking only for a certain match at a sure price within budget', () => {
    const profile = withBudgets();
    expect(withinBudget(photo('457- 650', [figure(1, 'Cloud Strife', 'certain')]), profile, 'Sold')).toEqual({
      claim: { text: 'Sold', why: 'Cloud Strife at 650 (budget 800)' },
    });
    expect(withinBudget(photo('800', [figure(1, 'Cloud Strife', 'certain')]), profile, 'Mine').claim?.text).toBe('Mine');

    const asks = (caption: string, one: FigureView, extra: Partial<ItemView> = {}) => {
      const decision = withinBudget(photo(caption, [one], extra), profile, 'Sold');
      expect(decision.claim, caption).toBeNull();
      return decision.claim === null ? decision.why : null;
    };
    expect(asks('801', figure(1, 'Cloud Strife', 'certain'))).toBe('801 is over your budget of 800.');
    expect(asks('801', figure(1, 'Sephiroth', 'certain'))).toBe('801 is over your budget of 800.');
    expect(asks('250', figure(1, 'Cloud Strife', 'likely'))).toMatch(/not certain/);
    expect(asks('Cloud 250', figure(1, 'Cloud Strife', 'certain'))).toMatch(/price clear/);
    expect(asks('457 250', figure(1, 'Cloud Strife', 'certain'))).toMatch(/price clear/);
    expect(asks('', figure(1, 'Cloud Strife', 'certain'))).toMatch(/price clear/);
    // Gone already, crossed out, or nothing budgeted: no reply, and nothing to explain.
    expect(asks('250', figure(1, 'Cloud Strife', 'certain'), { availability: 'claimed-by-other' })).toBeNull();
    expect(asks('250', figure(1, 'Cloud Strife', 'certain', null, { crossedOut: true }))).toBeNull();
    expect(asks('250', figure(1, 'Cloud Strife', 'certain', null, { best: best('persona', 'Joker', 'certain') }))).toBeNull();
    expect(asks('250', figure(1, 'Cloud Strife', 'certain', null, { outcome: 'maybe' }))).toBeNull();
    expect(withinBudget(photo('250', [figure(1, 'Cloud Strife', 'certain')]), { ...profile, budgetsOn: false }, 'Sold')).toEqual({ claim: null, why: null });
  });

  it('in a photo of several, reply only when every wanted figure is numbered and within budget', () => {
    const profile = withBudgets();
    const trio = (caption: string, extra: Partial<ItemView> = {}, thirdIs: 'unwanted' | 'likely' | 'certain' = 'unwanted') => {
      const sale = parseSale(caption, 3);
      const third = (thirdIs === 'unwanted' ? { outcome: 'skip', best: null } : {}) satisfies Partial<FigureView>;
      const figures = [figure(1, 'Cloud Strife', 'certain'), figure(2, 'Tifa Lockhart', 'certain'), figure(3, 'Sephiroth', thirdIs === 'likely' ? 'likely' : 'certain', null, third)].map(
        (one, index) => ({ ...one, price: sale.mode === 'each' ? (sale.prices[index] ?? null) : null }),
      );
      return withinBudget(photo(caption, figures, extra), profile, 'Sold');
    };
    // Cloud at 550 and Tifa at 220 are both under the series' 800, and the third is not wanted.
    expect(trio('550/220/100')).toEqual({ claim: { text: 'Sold 1 2', why: 'Cloud Strife at 550 (budget 800), Tifa Lockhart at 220 (budget 800)' } });
    expect(trio('550/220/100', {}, 'certain').claim).toMatchObject({ text: 'Sold 1 2 3' });
    // A photo gets one reply. If any wanted figure would be left out of it, all of them are asked about.
    expect(trio('550/820/100')).toMatchObject({ claim: null, why: expect.stringMatching(/Not everything/) });
    expect(trio('550/220/100', {}, 'likely')).toMatchObject({ claim: null, why: expect.stringMatching(/Not everything/) });
    expect(trio('900/820/100')).toMatchObject({ claim: null, why: '900 is over your budget of 800.' });
    // Counted, not written on the photo: the number cannot be trusted enough to claim by.
    expect(trio('550/220/100', { numbered: false })).toMatchObject({ claim: null, why: expect.stringMatching(/not numbered/) });
    expect(trio('550/220')).toMatchObject({ claim: null, why: expect.stringMatching(/price clear/) });
    expect(trio('500 for all')).toMatchObject({ claim: null, why: expect.stringMatching(/set/) });
  });
});

describe('classifier guards', () => {
  const provider = (overrides: Partial<VisionProvider> = {}) => {
    const state = { calls: 0, running: 0, peak: 0 };
    const impl: VisionProvider = {
      id: 'fake',
      async classify() {
        state.calls += 1;
        state.running += 1;
        state.peak = Math.max(state.peak, state.running);
        await new Promise((resolve) => setTimeout(resolve, 5));
        state.running -= 1;
        return { verdict: verdict([]), usage: { inputTokens: 1000, outputTokens: 100, costUsd: 0.001 } };
      },
      ...overrides,
    };
    return { impl, state };
  };

  it('checks the same photo once, and again only if the interests change', async () => {
    const { impl, state } = provider();
    const classifier = new Classifier({ provider: impl, maxChecksPerDay: () => 100 });
    const profile = jrpgProfile();
    await classifier.classify(image('a'), profile);
    expect(await classifier.classify(image('a'), profile)).toMatchObject({ status: 'ok', cached: true });
    expect(state.calls).toBe(1);

    const changed = structuredClone(profile);
    changed.interests[0]!.enabled = false;
    await classifier.classify(image('a'), changed);
    expect(state.calls).toBe(2);
    expect(classifier.stats.spentUsd).toBeCloseTo(0.002);
  });

  it('stops at the daily limit and starts again the next day', async () => {
    const { impl, state } = provider();
    let now = Date.UTC(2026, 11, 17, 23, 0);
    const classifier = new Classifier({ provider: impl, maxChecksPerDay: () => 2, now: () => now });
    const profile = jrpgProfile();
    await classifier.classify(image('a'), profile);
    await classifier.classify(image('b'), profile);
    expect(await classifier.classify(image('c'), profile)).toEqual({ status: 'over-limit' });
    expect(state.calls).toBe(2);
    now += 2 * 60 * 60 * 1000;
    expect((await classifier.classify(image('c'), profile)).status).toBe('ok');
  });

  it('runs a burst a few at a time', async () => {
    const { impl, state } = provider();
    const classifier = new Classifier({ provider: impl, maxConcurrent: 3, maxChecksPerDay: () => 100 });
    const profile = jrpgProfile();
    await Promise.all(Array.from({ length: 10 }, (_, index) => classifier.classify(image(`p${index}`), profile)));
    expect(state.calls).toBe(10);
    expect(state.peak).toBe(3);
  });

  it('reports a failed check instead of throwing, and does not cache it', async () => {
    let fail = true;
    const { impl } = provider({
      async classify() {
        if (fail) throw new Error('network down');
        return { verdict: verdict([]), usage: null };
      },
    });
    const classifier = new Classifier({ provider: impl, maxChecksPerDay: () => 100 });
    expect(await classifier.classify(image('a'), jrpgProfile())).toEqual({ status: 'error', message: 'network down' });
    fail = false;
    expect(await classifier.classify(image('a'), jrpgProfile())).toMatchObject({ status: 'ok', cached: false });
  });
});
