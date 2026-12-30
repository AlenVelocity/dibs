import { describe, expect, it } from 'vitest';
import { Classifier } from '../../src/core/classifier.ts';
import { decide, decideFigure } from '../../src/core/decide.ts';
import {
  addShared,
  addStarterPack,
  ASSUMED_DAY_LIMIT,
  budgetFor,
  emptyProfile,
  findKnownSeries,
  hasBudgets,
  hasWords,
  InterestSchema,
  knownBySight,
  neverBlocks,
  previewShared,
  ProfileSchema,
  repliesByItself,
  sameName,
  slugify,
  STARTER_PACKS,
  withoutBudgets,
  type Profile,
} from '../../src/core/interests.ts';
import { withinBudget } from '../../src/core/budget.ts';
import { localDay, SpendLedger, type SpendFile } from '../../src/core/spend.ts';
import { readSuggestion, suggestionRequest } from '../../src/core/vision/suggest.ts';
import { claimedNumbers, cleanClaimText, parseSale, priceAt, suggestClaim } from '../../src/core/listing.ts';
import { defaultGroupSettings, defaultSettings, isClaimText, SettingsSchema } from '../../src/core/settings.ts';
import type { Confidence, FigureView, ItemView } from '../../src/core/types.ts';
import { buildSystemPrompt } from '../../src/core/vision/prompt.ts';
import type { VisionMatch, VisionProvider, VisionVerdict } from '../../src/core/vision/provider.ts';
import { jrpgProfile, replying } from './helpers.ts';

const image = (text: string) => ({ mime: 'image/png', bytes: new TextEncoder().encode(text) });
/** One verdict figure per argument; a bare list of matches is a one-figure photo. */
const scene = (...figures: (VisionMatch[] | { matches: VisionMatch[]; crossedOut: boolean })[]): VisionVerdict => ({
  forSale: true,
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
    expect(twice.never).toHaveLength(once.never.length);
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
    const mine: Profile = { ...emptyProfile(), interests: [InterestSchema.parse({ id: 'ff7', name: 'My FF7' })] };
    const merged = addStarterPack(mine, STARTER_PACKS[0]!);
    expect(merged.interests.find((interest) => interest.id === 'ff7')!.name).toBe('My FF7');
  });

  it('rejects duplicate ids, and saves "only these" before anyone is named', () => {
    // One unfinished field never keeps the rest of the list from being saved.
    expect(InterestSchema.safeParse({ id: 'a', name: 'A', want: 'only', only: [] }).success).toBe(true);
    const one = InterestSchema.parse({ id: 'a', name: 'A' });
    expect(one).toMatchObject({ want: 'all', only: [], except: [], characters: [], hint: '', budget: null });
    expect(ProfileSchema.safeParse({ ...emptyProfile(), interests: [one, one] }).success).toBe(false);
  });

  it('starts with replying by itself off, and needs a price and a limit for the day before it is on', () => {
    const fresh = emptyProfile();
    expect(fresh).toMatchObject({ budgetsOn: false, dayLimit: null });
    const profile = jrpgProfile();
    profile.interests[0]!.budget = 800;
    expect(repliesByItself(profile)).toBe(false);
    expect(repliesByItself({ ...profile, budgetsOn: true })).toBe(false);
    expect(repliesByItself({ ...profile, budgetsOn: true, dayLimit: 3000 })).toBe(true);
    expect(repliesByItself({ ...jrpgProfile(), budgetsOn: true, dayLimit: 3000 })).toBe(false);
  });

  it('matches names by whole words, not by letters inside them', () => {
    expect(hasWords('Sora keychain (Kingdom Hearts)', 'Kingdom Hearts')).toBe(true);
    expect(hasWords('Dark Link', 'Link')).toBe(true);
    expect(hasWords('Linkin Park', 'Link')).toBe(false);
    expect(hasWords('Pokémon plush', 'pokemon')).toBe(true);
    expect(hasWords('anything', '  ')).toBe(false);
    expect(sameName('Cloud', 'Cloud Strife')).toBe(true);
    expect(sameName('Cloud Strife', 'Cloud')).toBe(true);
    expect(sameName('Ann', 'Joanna')).toBe(false);
    expect(sameName(null, 'Cloud')).toBe(false);
  });

  it('knows a series from the packs by its name or another name for it', () => {
    expect(findKnownSeries('ff7')?.id).toBe('ff7');
    expect(findKnownSeries('  the legend of ZELDA ')?.id).toBe('zelda');
    expect(findKnownSeries('Chainsaw Man')).toBeNull();
    expect(knownBySight(findKnownSeries('Persona')!)).toHaveLength(6);
  });

  it('reads a list saved by an earlier build without losing anything', () => {
    // The shape of a list in use: a series with every character, one with only some, prices, and look-alikes.
    const old = {
      version: 1,
      promptAt: 'likely',
      budgetsOn: true,
      lookalikes: ['Kingdom Hearts', 'Naruto'],
      interests: [
        { id: 'ff7', name: 'Final Fantasy VII', aliases: ['FF7'], enabled: true, scope: 'any', characters: [{ name: 'Cloud Strife', cues: 'spiky blond hair' }], notes: 'any outfit', budget: 800 },
        { id: 'vocaloid', name: 'Vocaloid', aliases: [], enabled: true, scope: 'listed', characters: [{ name: 'Hatsune Miku', cues: 'long teal twin tails' }, { name: 'Kasane Teto', cues: '' }], notes: '', budget: 300 },
        { id: 'eva', name: 'Evangelion', aliases: [], enabled: false, scope: 'any', characters: [], notes: '', budget: null },
      ],
    };
    const now = ProfileSchema.parse(old);
    expect(now).toMatchObject({ version: 2, promptAt: 'likely', never: ['Kingdom Hearts', 'Naruto'], budgetsOn: true, dayLimit: ASSUMED_DAY_LIMIT, dayLimitAssumed: true });
    expect(now.interests[0]).toEqual({
      id: 'ff7', name: 'Final Fantasy VII', aliases: ['FF7'], enabled: true, want: 'all', only: [], except: [],
      characters: [{ name: 'Cloud Strife', cues: 'spiky blond hair' }], hint: 'any outfit', budget: 800,
    });
    // "Only the ones I list" keeps the same names to ask about, and their descriptions to recognise them by.
    expect(now.interests[1]).toMatchObject({ want: 'only', only: ['Hatsune Miku', 'Kasane Teto'], characters: old.interests[1]!.characters, budget: 300 });
    expect(now.interests[2]).toMatchObject({ enabled: false, want: 'all', budget: null });
    // It was replying by itself, so it still is, and it asks about the same things as before.
    expect(repliesByItself(now)).toBe(true);
    expect(decide(verdict([match('vocaloid', 'Hatsune Miku', 'certain')]), now).outcome).toBe('match');
    expect(decide(verdict([match('vocaloid', 'Kagamine Rin', 'certain')]), now).outcome).toBe('skip');
    // Reading it twice changes nothing more.
    expect(ProfileSchema.parse(now)).toEqual(now);

    // A list that was not replying by itself is not switched on, and gets no limit made up for it.
    expect(ProfileSchema.parse({ ...old, budgetsOn: false })).toMatchObject({ budgetsOn: false, dayLimit: null, dayLimitAssumed: false });
    const noPrices = { ...old, interests: old.interests.map((entry) => ({ ...entry, budget: null })) };
    expect(ProfileSchema.parse(noPrices)).toMatchObject({ budgetsOn: false, dayLimit: null });
  });

  it('adds a shared list without touching the person’s own entries, prices or switch', () => {
    const mine = replying(jrpgProfile(), 3000);
    mine.interests[0]!.budget = 800;
    const theirs = ProfileSchema.parse({
      version: 2,
      promptAt: 'possible',
      budgetsOn: true,
      dayLimit: 99999,
      never: ['Naruto', 'Bleach'],
      interests: [
        { id: 'ff7', name: 'FF7 but theirs', budget: 5000 },
        { id: 'other-id', name: 'persona', budget: 5000 },
        { id: 'csm', name: 'Chainsaw Man', budget: 5000, characters: [{ name: 'Denji', cues: 'chainsaw head' }] },
      ],
    });
    const preview = previewShared(mine, theirs);
    expect(preview.adds.map((interest) => interest.name)).toEqual(['Chainsaw Man']);
    expect(preview.skips.map((interest) => interest.name)).toEqual(['FF7 but theirs', 'persona']);
    expect(preview.never).toEqual(['Bleach']);

    const merged = addShared(mine, theirs);
    expect(merged.interests).toHaveLength(9);
    expect(merged.interests[0]).toMatchObject({ name: 'Final Fantasy VII', budget: 800 });
    expect(merged.interests.at(-1)).toMatchObject({ id: 'csm', budget: null, characters: [{ name: 'Denji' }] });
    expect(merged).toMatchObject({ promptAt: 'likely', budgetsOn: true, dayLimit: 3000 });
    expect(merged.never.at(-1)).toBe('Bleach');
    expect(ProfileSchema.safeParse(merged).success).toBe(true);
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

  it('with "only these": other characters are skipped, and one Dibs cannot name never asks', () => {
    const listed = structuredClone(profile);
    listed.interests[0]!.want = 'only';
    listed.interests[0]!.only = ['Cloud Strife'];
    expect(decide(verdict([match('ff7', 'Cloud', 'certain')]), listed).outcome).toBe('match');
    expect(decideFigure([match('ff7', 'Sephiroth', 'certain')], listed)).toEqual({
      outcome: 'skip',
      best: null,
      rule: 'Sephiroth is not one of the Final Fantasy VII characters you asked for.',
    });
    // Shown in the feed, with its confidence as it was, and never a prompt. Not even when "possible" is enough to be asked.
    const unknown = decideFigure([match('ff7', null, 'certain')], { ...listed, promptAt: 'possible' });
    expect(unknown).toMatchObject({ outcome: 'maybe', best: { confidence: 'certain', character: null } });
    expect(unknown.rule).toMatch(/could not tell which Final Fantasy VII character/);
    // Who Dibs can describe does not limit what is asked about.
    expect(listed.interests[0]!.characters.length).toBeGreaterThan(1);
    // The names are kept when the series goes back to everything, and stop counting.
    listed.interests[0]!.want = 'all';
    expect(decide(verdict([match('ff7', 'Sephiroth', 'certain')]), listed).outcome).toBe('match');
  });

  it('skips a series’ own exceptions, in that series only', () => {
    const picky = structuredClone(profile);
    picky.interests[0]!.except = ['Sephiroth'];
    expect(decideFigure([match('ff7', 'Sephiroth', 'certain')], picky)).toEqual({ outcome: 'skip', best: null, rule: 'Sephiroth is one you skip in Final Fantasy VII.' });
    expect(decide(verdict([match('ff7', 'Cloud Strife', 'certain')]), picky).outcome).toBe('match');
    // The model left the name out of the match but wrote it in its description.
    expect(decideFigure([match('ff7', null, 'certain')], picky, 'Sephiroth keychain (Final Fantasy VII)').outcome).toBe('skip');
    // Another series is not affected by it.
    picky.interests[4]!.characters.push({ name: 'Sephiroth', cues: '' });
    expect(decide(verdict([match('persona', 'Sephiroth', 'certain')]), picky).outcome).toBe('match');
  });

  it('skips anything on Never these, wherever it turns up, before every other rule', () => {
    const never = structuredClone(profile);
    never.never = ['Kingdom Hearts', 'Sephiroth'];
    // In the model's own description, even when it also claims a match.
    expect(decideFigure([match('ff7', 'Cloud Strife', 'certain')], never, 'Cloud Strife (Kingdom Hearts version)')).toEqual({
      outcome: 'skip',
      best: null,
      rule: '“Kingdom Hearts” is on Never these.',
    });
    // As the character, inside a series that is wanted.
    expect(decideFigure([match('ff7', 'Sephiroth', 'certain')], never, 'x').rule).toBe('“Sephiroth” is on Never these.');
    expect(decide(verdict([match('ff7', 'Cloud Strife', 'certain')]), never).outcome).toBe('match');

    // A series that is itself on the list finds nothing, and says so. Nothing is removed for the person.
    never.never = ['FF7'];
    expect(neverBlocks(never, never.interests[0]!)).toBe('FF7');
    expect(decide(verdict([match('ff7', 'Cloud Strife', 'certain')]), never).outcome).toBe('skip');
    expect(neverBlocks(never, never.interests[1]!)).toBeNull();
  });
});

describe('vision instructions', () => {
  it('are built from the profile and leave out what is turned off', () => {
    const profile = jrpgProfile();
    profile.interests[1]!.enabled = false;
    profile.interests[0]!.except = ['Barret Wallace'];
    profile.interests.push(
      InterestSchema.parse({ id: 'dq', name: 'Dragon Quest', want: 'only', only: ['Slime', 'Erdrick'], characters: [{ name: 'Slime', cues: 'blue teardrop blob' }], hint: 'Not Dragon Ball.' }),
    );
    const prompt = buildSystemPrompt(profile);
    expect(prompt).toContain('id: ff7');
    expect(prompt).toContain('Wanted: every character from this series.');
    expect(prompt).toContain('Except: Barret Wallace.');
    expect(prompt).toContain('- Slime: blue teardrop blob');
    expect(prompt).toContain('Note from the collector: Not Dragon Ball.');
    expect(prompt).toContain('Wanted: only Slime, Erdrick.');
    expect(prompt).toContain('## Never wanted');
    expect(prompt).toContain('- Jujutsu Kaisen');
    // A price is nobody's business but the person's, and changing one must not make every photo be checked again.
    profile.interests[0]!.budget = 800;
    expect(buildSystemPrompt(replying(profile))).toBe(prompt);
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
      number, outcome, crossedOut: false, takenBy: null, buyer: null, identified: 'x', best: null, price: null, rule: null, ...extra,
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
    const profile = replying(jrpgProfile());
    const ff7 = profile.interests.find((interest) => interest.id === 'ff7')!;
    ff7.budget = 800;
    return profile;
  };
  const best = (interestId: string, character: string | null, confidence: Confidence) => ({ interestId, interestName: interestId === 'ff7' ? 'Final Fantasy VII' : interestId, character, confidence, reason: 'test' });
  const figure = (number: number, character: string | null, confidence: Confidence, price: number | null = null, extra: Partial<FigureView> = {}): FigureView => ({
    number, outcome: 'match', crossedOut: false, takenBy: null, buyer: null, identified: 'x', best: best('ff7', character, confidence), price, rule: null, ...extra,
  });
  const photo = (caption: string, figures: FigureView[], extra: Partial<ItemView> = {}): ItemView => ({
    id: 'g|m', ref: { groupId: 'g', messageId: 'm', senderId: 's' }, groupName: 'G', lotId: 'l', timestamp: 0, imageId: 'i', status: 'match', identified: null,
    figures, numbered: figures.length > 1, sale: parseSale(caption, figures.length), best: null, note: null, why: null, part: null, availability: 'open', buyer: null, missed: false,
    promptState: null, claim: null, forwards: [], earlier: false, ...extra,
  });
  const room = { room: 5000 };

  it('belong to a series, and none means none', () => {
    const profile = withBudgets();
    expect(budgetFor(profile, 'ff7')).toBe(800);
    expect(budgetFor(profile, 'persona')).toBeNull();
    expect(budgetFor(profile, 'made-up')).toBeNull();
    expect(hasBudgets(profile)).toBe(true);
    expect(hasBudgets(jrpgProfile())).toBe(false);
  });

  it('do nothing while the switch is off or there is no limit for the day, and a series that is switched off has none', () => {
    const paused = { ...withBudgets(), budgetsOn: false };
    expect(budgetFor(paused, 'ff7')).toBeNull();
    // Asked what it would have done, it still answers from the price.
    expect(budgetFor(paused, 'ff7', true)).toBe(800);
    expect(budgetFor({ ...withBudgets(), dayLimit: null }, 'ff7')).toBeNull();
    const off = withBudgets();
    off.interests.find((interest) => interest.id === 'ff7')!.enabled = false;
    expect(budgetFor(off, 'ff7')).toBeNull();
    expect(budgetFor(off, 'ff7', true)).toBeNull();
    expect(hasBudgets(off)).toBe(false);
  });

  it('are left out of a list that is shared, with the switch off, and a list saved before budgets existed still opens', () => {
    const shared = withoutBudgets(withBudgets());
    expect(hasBudgets(shared)).toBe(false);
    expect(shared).toMatchObject({ budgetsOn: false, dayLimit: null });
    expect(JSON.stringify(shared)).not.toContain('800');
    expect(JSON.stringify(shared)).not.toContain('5000');
    expect(shared.interests.map((interest) => interest.name)).toEqual(jrpgProfile().interests.map((interest) => interest.name));

    const old = { version: 1, promptAt: 'likely', lookalikes: [], interests: [{ id: 'ff7', name: 'Final Fantasy VII', characters: [{ name: 'Cloud Strife', cues: '' }] }] };
    const opened = ProfileSchema.parse(old);
    // It had no prices, so it was never replying by itself, and still is not.
    expect(opened.budgetsOn).toBe(false);
    expect(opened.interests[0]).toMatchObject({ budget: null, characters: [{ name: 'Cloud Strife' }] });
    // For a day a character could have a budget of its own. Such a file still opens, and that number is dropped.
    const perCharacter = ProfileSchema.parse({ ...old, interests: [{ ...old.interests[0], budget: 300, characters: [{ name: 'Cloud Strife', cues: '', budget: 900 }] }] });
    expect(perCharacter.interests[0]).toEqual(expect.objectContaining({ budget: 300, characters: [{ name: 'Cloud Strife', cues: '' }] }));
    expect(budgetFor(perCharacter, 'ff7')).toBe(300);
    expect(InterestSchema.safeParse({ id: 'a', name: 'A', budget: 0 }).success).toBe(false);
    expect(InterestSchema.safeParse({ id: 'a', name: 'A', budget: 250.5 }).success).toBe(false);
  });

  it('reply without asking only for a certain match at a plain price within the series’ price', () => {
    const profile = withBudgets();
    expect(withinBudget(photo('457- 650', [figure(1, 'Cloud Strife', 'certain')]), profile, 'Sold', room)).toEqual({
      claim: {
        text: 'Sold',
        amount: 650,
        numbers: null,
        partial: false,
        why: 'Certain, 650, within your 800 for Final Fantasy VII.',
        log: 'at 650, within your 800',
        within: 'Within your 800.',
      },
      why: null,
      overLimit: false,
    });
    expect(withinBudget(photo('800', [figure(1, 'Cloud Strife', 'certain')]), profile, 'Mine', room).claim?.text).toBe('Mine');

    const asks = (caption: string, one: FigureView, extra: Partial<ItemView> = {}) => {
      const decision = withinBudget(photo(caption, [one], extra), profile, 'Sold', room);
      expect(decision.claim, caption).toBeNull();
      return decision.why;
    };
    expect(asks('801', figure(1, 'Cloud Strife', 'certain'))).toBe('801 is over your 800 for Final Fantasy VII.');
    expect(asks('1250', figure(1, 'Sephiroth', 'certain'))).toBe('1,250 is over your 800 for Final Fantasy VII.');
    expect(asks('250', figure(1, 'Cloud Strife', 'likely'))).toBe('Likely, not certain. Dibs replies by itself only when certain.');
    expect(asks('Cloud 250', figure(1, 'Cloud Strife', 'certain'))).toBe('The caption has no plain price.');
    expect(asks('457 250', figure(1, 'Cloud Strife', 'certain'))).toBe('The caption has no plain price.');
    expect(asks('', figure(1, 'Cloud Strife', 'certain'))).toBe('The caption has no plain price.');
    // Gone already, crossed out, or nothing priced: no reply, and nothing to explain.
    expect(asks('250', figure(1, 'Cloud Strife', 'certain'), { availability: 'claimed-by-other' })).toBeNull();
    expect(asks('250', figure(1, 'Cloud Strife', 'certain', null, { crossedOut: true }))).toBeNull();
    expect(asks('250', figure(1, 'Cloud Strife', 'certain', null, { best: best('persona', 'Joker', 'certain') }))).toBeNull();
    expect(asks('250', figure(1, 'Cloud Strife', 'certain', null, { outcome: 'maybe' }))).toBeNull();
    const off = { ...profile, budgetsOn: false };
    expect(withinBudget(photo('250', [figure(1, 'Cloud Strife', 'certain')]), off, 'Sold', room)).toEqual({ claim: null, why: null, overLimit: false });
    // Off, it can still say what it would have done.
    expect(withinBudget(photo('250', [figure(1, 'Cloud Strife', 'certain')]), off, 'Sold', { room: 0, rehearse: true }).claim).toMatchObject({ text: 'Sold', amount: 250 });
  });

  it('never goes over what is left of the day’s limit, and says so', () => {
    const profile = replying(withBudgets(), 3000);
    const cloud = photo('650', [figure(1, 'Cloud Strife', 'certain')]);
    expect(withinBudget(cloud, profile, 'Sold', { room: 650 }).claim).toMatchObject({ amount: 650 });
    expect(withinBudget(cloud, profile, 'Sold', { room: 649 })).toEqual({ claim: null, why: '650 would go over today’s 3,000.', overLimit: true });
    expect(withinBudget(cloud, profile, 'Sold', { room: 0 })).toEqual({ claim: null, why: 'Today’s 3,000 is used up.', overLimit: true });
    // What stops it for another reason is not blamed on the limit.
    expect(withinBudget(photo('900', [figure(1, 'Cloud Strife', 'certain')]), profile, 'Sold', { room: 0 })).toMatchObject({ overLimit: false });
  });

  it('in a numbered photo, claims the figures that fit and leaves the rest to be asked about', () => {
    const profile = withBudgets();
    const trio = (caption: string, extra: Partial<ItemView> = {}, thirdIs: 'unwanted' | 'likely' | 'certain' = 'unwanted', left = 5000) => {
      const sale = parseSale(caption, 3);
      const third = (thirdIs === 'unwanted' ? { outcome: 'skip', best: null } : {}) satisfies Partial<FigureView>;
      const figures = [figure(1, 'Cloud Strife', 'certain'), figure(2, 'Tifa Lockhart', 'certain'), figure(3, 'Sephiroth', thirdIs === 'likely' ? 'likely' : 'certain', null, third)].map(
        (one, index) => ({ ...one, price: sale.mode === 'each' ? (sale.prices[index] ?? null) : null }),
      );
      return withinBudget(photo(caption, figures, extra), profile, 'Sold', { room: left });
    };
    // Cloud at 550 and Tifa at 220 are both under the series' 800, and the third is not wanted.
    expect(trio('550/220/100').claim).toEqual({
      text: 'Sold 1 2',
      amount: 770,
      numbers: [1, 2],
      partial: false,
      why: 'Certain: Cloud Strife 550, within your 800; Tifa Lockhart 220, within your 800.',
      log: 'at 770 in all, each within its price',
      within: 'Numbers 1 and 2 are within your prices.',
    });
    expect(trio('550/220/100', {}, 'certain').claim).toMatchObject({ text: 'Sold 1 2 3', amount: 870, partial: false });
    // One is over its price, or not certain: Dibs replies for the others, and the person is asked about that one.
    expect(trio('550/820/100').claim).toMatchObject({ text: 'Sold 1', amount: 550, numbers: [1], partial: true, within: 'Number 1 is within your prices.' });
    expect(trio('550/220/100', {}, 'likely').claim).toMatchObject({ text: 'Sold 1 2', numbers: [1, 2], partial: true });
    expect(trio('900/820/100')).toMatchObject({ claim: null, why: '900 is over your 800 for Final Fantasy VII.' });
    // If the day's limit cannot cover everything that fits, all of it is asked about.
    expect(trio('550/220/100', {}, 'unwanted', 600)).toMatchObject({ claim: null, overLimit: true });
    // Counted, not written on the photo: the number cannot be trusted enough to claim by.
    expect(trio('550/220/100', { numbered: false })).toMatchObject({ claim: null, why: expect.stringMatching(/not numbered/) });
    expect(trio('550/220')).toMatchObject({ claim: null, why: 'The caption has no plain price.' });
    // A set is always asked, with the sum so it can be judged at a glance.
    expect(trio('500 for all')).toMatchObject({ claim: null, why: 'Sold as a set: 500 for 3. Your prices for the 2 you want add up to 1,600. A set is always asked.' });
    expect(trio('2000 for all', {}, 'certain').why).toBe('Sold as a set: 2,000 for 3. Your prices add up to 2,400. A set is always asked.');
  });
});

describe('what Dibs has spent by itself', () => {
  const NOON = new Date(2026, 11, 19, 12, 0, 0).getTime();
  const entry = (at: number, amount: number, practice = false) => ({ at, amount, practice, itemId: `i${at}`, groupId: 'g', text: 'Sold' });
  const ledger = (clock: { now: number }, disk: { saved: SpendFile | null } = { saved: null }) =>
    new SpendLedger({ now: () => clock.now, load: () => disk.saved, save: (file) => void (disk.saved = file) });

  it('adds up today’s replies, keeps practice apart, and is still right after a restart', () => {
    const clock = { now: NOON };
    const disk: { saved: SpendFile | null } = { saved: null };
    const first = ledger(clock, disk);
    first.settle(first.hold(650, false), entry(NOON, 650));
    first.settle(first.hold(450, false), entry(NOON + 1, 450));
    first.settle(first.hold(300, true), entry(NOON + 2, 300, true));
    expect(first.today(false)).toEqual({ total: 1100, count: 2 });
    expect(first.today(true)).toEqual({ total: 300, count: 1 });
    expect(first.left(3000, false)).toBe(1900);

    const reopened = ledger(clock, disk);
    expect(reopened.today(false)).toEqual({ total: 1100, count: 2 });
    expect(reopened.left(1000, false)).toBe(0);
  });

  it('counts a reply that is on its way, and frees the amount again if it did not go', () => {
    const book = ledger({ now: NOON });
    const first = book.hold(2000, false);
    expect(book.left(3000, false)).toBe(1000);
    expect(book.left(3000, true)).toBe(3000);
    book.settle(first, null);
    expect(book.left(3000, false)).toBe(3000);
    expect(book.today(false)).toEqual({ total: 0, count: 0 });
  });

  it('starts again at the person’s own midnight, not Greenwich’s', () => {
    const clock = { now: new Date(2026, 11, 19, 23, 59, 0).getTime() };
    const book = ledger(clock);
    book.settle(book.hold(900, false), entry(clock.now, 900));
    expect(book.today(false).total).toBe(900);
    clock.now = new Date(2026, 11, 20, 0, 1, 0).getTime();
    expect(book.today(false)).toEqual({ total: 0, count: 0 });
    expect(localDay(new Date(2026, 0, 5, 0, 30).getTime())).toBe('2026-01-05');
    expect(localDay(new Date(2026, 0, 5, 23, 30).getTime())).toBe('2026-01-05');
  });

  it('can be stopped and started without touching the switch, and says once a day that the limit was reached', () => {
    const clock = { now: NOON };
    const disk: { saved: SpendFile | null } = { saved: null };
    const book = ledger(clock, disk);
    expect(book.stopped).toBeNull();
    book.stop('paused');
    expect(ledger(clock, disk).stopped).toEqual({ at: NOON, why: 'paused' });
    book.resume();
    book.stop('failed');
    // A pause does not paper over a reply that may not have gone.
    book.stop('paused');
    expect(book.stopped?.why).toBe('failed');
    book.resume();
    expect(ledger(clock, disk).stopped).toBeNull();

    expect(book.noteLimit()).toBe(true);
    expect(book.noteLimit()).toBe(false);
    expect(book.limitReachedToday).toBe(true);
    clock.now += 24 * 3600_000;
    expect(book.limitReachedToday).toBe(false);
    expect(book.noteLimit()).toBe(true);
  });
});

describe('suggesting characters', () => {
  it('sends only the name of the series, and tidies what comes back', () => {
    const ask = suggestionRequest('Chainsaw Man', ['CSM']);
    expect(ask).toContain('"Chainsaw Man"');
    expect(ask).toContain('"CSM"');
    const characters = readSuggestion({
      characters: [
        { name: ' Denji ', cues: 'blond hair,\n chainsaw   head' },
        { name: 'denji', cues: 'again' },
        { name: '', cues: 'nobody' },
        ...Array.from({ length: 20 }, (_, index) => ({ name: `Devil ${index}`, cues: 'x'.repeat(400) })),
      ],
    });
    expect(characters[0]).toEqual({ name: 'Denji', cues: 'blond hair, chainsaw head' });
    expect(characters).toHaveLength(12);
    expect(characters[1]!.cues).toHaveLength(240);
    expect(() => readSuggestion({ nothing: true })).toThrow();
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
