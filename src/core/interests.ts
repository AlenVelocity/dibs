import { z } from 'zod';

/**
 * What a person collects. This is data the user edits and can share as a file;
 * the vision prompt and the match rules are generated from it, so no series or
 * character name is written into code outside the starter packs below.
 *
 * The rules, in the order they are applied to a figure:
 *
 *   1. a series that is switched off finds nothing;
 *   2. anything on "Never these" is skipped, wherever it turns up;
 *   3. a series' own exceptions are skipped, in that series only;
 *   4. a series set to "Only these" asks about the characters named and
 *      nobody else;
 *   5. how sure Dibs is decides whether to interrupt;
 *   6. the price decides whether Dibs may reply by itself.
 */

const text = (max: number) => z.string().trim().max(max);
const names = z.array(text(80).min(1)).max(60).default([]);

/**
 * The most the person will pay for something without being asked first, in
 * the numbers sellers type. With none set, Dibs always asks.
 */
const budget = z.number().int().min(1).max(10_000_000).nullable().default(null);

export const CharacterSchema = z.object({
  name: text(80).min(1),
  /** How to recognise the figure: outfit, colours, accessories. */
  cues: text(240).default(''),
});

export const InterestSchema = z.object({
  id: z.string().min(1).max(60),
  name: text(80).min(1),
  aliases: z.array(text(60).min(1)).max(20).default([]),
  enabled: z.boolean().default(true),
  /** 'all': everything from the series. 'only': just the characters named in `only`. */
  want: z.enum(['all', 'only']).default('all'),
  /** The characters asked about when `want` is 'only'. Kept when it is not, so switching back loses nothing. */
  only: names,
  /** Characters skipped in this series when `want` is 'all'. */
  except: names,
  /** Who Dibs can tell apart by sight. It helps recognise the series and never limits what is asked about. */
  characters: z.array(CharacterSchema).max(60).default([]),
  /** Anything else, in the person's own words. The model reads it; no rule is made from it. */
  hint: text(400).default(''),
  /** The most to pay for anything from this series without being asked. */
  budget,
});

export const PROMPT_AT = ['certain', 'likely', 'possible'] as const;

/** What a list saved before the rules above existed is given as a day's limit, when it was already replying by itself. */
export const ASSUMED_DAY_LIMIT = 3000;

/**
 * Reads a list saved by an earlier build. Nothing is dropped: "any character"
 * becomes Everything with the characters kept to recognise the series by,
 * "only the ones I list" becomes Only these with the same names and the same
 * descriptions, look-alikes become Never these, and the note becomes the hint.
 */
function upgrade(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || (raw as { version?: unknown }).version !== 1) return raw;
  const old = raw as { interests?: unknown; lookalikes?: unknown; promptAt?: unknown; budgetsOn?: unknown };
  const interests = (Array.isArray(old.interests) ? old.interests : []).map((entry: Record<string, unknown>): Record<string, unknown> => {
    const characters = Array.isArray(entry['characters']) ? (entry['characters'] as { name?: unknown }[]) : [];
    const { scope, notes, ...rest } = entry;
    return {
      ...rest,
      want: scope === 'listed' ? 'only' : 'all',
      only: scope === 'listed' ? characters.map((character) => character.name) : [],
      except: [],
      hint: notes ?? '',
    };
  });
  // Replying by itself now needs a limit for the day. A list that was already doing it keeps going, with one.
  const replying = old.budgetsOn !== false && interests.some((entry) => entry['enabled'] !== false && typeof entry['budget'] === 'number');
  return {
    version: 2,
    interests,
    never: old.lookalikes ?? [],
    promptAt: old.promptAt,
    budgetsOn: replying,
    dayLimit: replying ? ASSUMED_DAY_LIMIT : null,
    dayLimitAssumed: replying,
  };
}

export const ProfileSchema = z.preprocess(
  upgrade,
  z
    .object({
      version: z.literal(2),
      interests: z.array(InterestSchema).max(80),
      /** Never wanted, wherever they turn up, even inside a series that is. */
      never: z.array(text(80).min(1)).max(60).default([]),
      /** The lowest confidence that interrupts with a prompt. */
      promptAt: z.enum(PROMPT_AT),
      /** Whether Dibs may reply by itself at all. Off keeps every price, and Dibs asks about everything. */
      budgetsOn: z.boolean().default(false),
      /** The most Dibs may spend by itself in a day. Without one it never replies by itself. */
      dayLimit: z.number().int().min(1).max(100_000_000).nullable().default(null),
      /** True until the person has seen that the day's limit was filled in for them. */
      dayLimitAssumed: z.boolean().default(false),
    })
    .refine((profile) => new Set(profile.interests.map((i) => i.id)).size === profile.interests.length, {
      message: 'Two interests share the same id.',
      path: ['interests'],
    }),
);

export type Character = z.infer<typeof CharacterSchema>;
export type Interest = z.infer<typeof InterestSchema>;
export type Profile = z.infer<typeof ProfileSchema>;

export const emptyProfile = (): Profile => ({
  version: 2,
  interests: [],
  never: [],
  promptAt: 'likely',
  budgetsOn: false,
  dayLimit: null,
  dayLimitAssumed: false,
});

/** A series as it is first added: everything from it, nothing else said yet. */
export const newInterest = (id: string, name: string): Interest => ({
  id,
  name,
  aliases: [],
  enabled: true,
  want: 'all',
  only: [],
  except: [],
  characters: [],
  hint: '',
  budget: null,
});

export const normalize = (value: string): string =>
  value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

export function slugify(name: string, taken: Iterable<string> = []): string {
  const base = normalize(name).replace(/ /g, '-').slice(0, 40) || 'interest';
  const used = new Set(taken);
  let id = base;
  for (let n = 2; used.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

export const enabledInterests = (profile: Profile): Interest[] =>
  profile.interests.filter((interest) => interest.enabled);

/**
 * True when `phrase` appears in `text` as whole words, in order. "Link" is in
 * "Dark Link" and not in "Linkin Park".
 */
export function hasWords(text: string | null | undefined, phrase: string): boolean {
  const wanted = normalize(phrase);
  if (!wanted || !text) return false;
  return ` ${normalize(text)} `.includes(` ${wanted} `);
}

/** True when two names are the same, or one is the other with more words: "Cloud" and "Cloud Strife". */
export const sameName = (a: string | null | undefined, b: string): boolean => !!a && (hasWords(a, b) || hasWords(b, a));

/** The entry on Never these that any of `texts` names, if one does. */
export function onNever(profile: Profile, ...texts: (string | null | undefined)[]): string | null {
  return profile.never.find((label) => texts.some((text) => hasWords(text, label))) ?? null;
}

/** The entry on Never these that is this series itself, by its name or another name for it. A series like that finds nothing. */
export function neverBlocks(profile: Profile, interest: Interest): string | null {
  const own = [interest.name, ...interest.aliases].map(normalize);
  return profile.never.find((label) => own.includes(normalize(label))) ?? null;
}

/** True when `character` is one of the characters the series is set to ask about. */
export const isAskedFor = (interest: Interest, character: string | null): boolean =>
  interest.only.some((name) => sameName(character, name));

/** The characters with a description: the ones Dibs can tell apart by sight. */
export const knownBySight = (interest: Interest): Character[] => interest.characters.filter((character) => character.cues.trim() !== '');

/** True when a price is set on a series that is being looked for, whether or not Dibs may use it. */
export const hasBudgets = (profile: Profile): boolean => enabledInterests(profile).some((interest) => interest.budget !== null);

/** True when Dibs may reply by itself: the switch is on, a series has a price, and there is a limit for the day. */
export const repliesByItself = (profile: Profile): boolean => profile.budgetsOn && profile.dayLimit !== null && hasBudgets(profile);

/**
 * The most to pay for a figure from this series without asking. Null when the
 * series has no price, is not being looked for, or Dibs is not replying by
 * itself. `rehearse` answers as if it were, to say what it would have done.
 */
export function budgetFor(profile: Profile, interestId: string, rehearse = false): number | null {
  if (!rehearse && !repliesByItself(profile)) return null;
  return enabledInterests(profile).find((candidate) => candidate.id === interestId)?.budget ?? null;
}

/**
 * The same list with no prices and replying by itself off. A price lets Dibs
 * commit to buying, so it never travels in a shared file: each person sets
 * their own, and switches it on themselves.
 */
export const withoutBudgets = (profile: Profile): Profile => ({
  ...profile,
  budgetsOn: false,
  dayLimit: null,
  dayLimitAssumed: false,
  interests: profile.interests.map((interest) => ({ ...interest, budget: null })),
});

/** A plain-language reason the profile cannot be saved yet, or null if it can. */
export function describeProblem(profile: Profile): string | null {
  if (profile.interests.some((entry) => !entry.name.trim())) return 'Give every series a name.';
  const parsed = ProfileSchema.safeParse(profile);
  return parsed.success ? null : 'One of the entries is too long to save.';
}

/** What adding a shared list would do, worked out before anything is changed. */
export interface SharedPreview {
  /** Series the file has that are not in the list yet. */
  adds: Interest[];
  /** Series left out because the list already has them. */
  skips: Interest[];
  /** Entries that would be new on Never these. */
  never: string[];
}

export function previewShared(profile: Profile, incoming: Profile): SharedPreview {
  const have = new Set(profile.interests.map((interest) => interest.id));
  const names = new Set(profile.interests.map((interest) => normalize(interest.name)));
  const known = (interest: Interest) => have.has(interest.id) || names.has(normalize(interest.name));
  const never = new Set(profile.never.map(normalize));
  return {
    adds: incoming.interests.filter((interest) => !known(interest)),
    skips: incoming.interests.filter(known),
    never: incoming.never.filter((label) => !never.has(normalize(label))),
  };
}

/**
 * Adds a shared list. The person's own entries stay as they are, no price
 * comes with a file, and replying by itself stays as they have it.
 */
export function addShared(profile: Profile, incoming: Profile): Profile {
  const { adds, never } = previewShared(profile, incoming);
  return {
    ...profile,
    interests: [...profile.interests, ...withoutBudgets({ ...incoming, interests: adds }).interests.map((entry) => structuredClone(entry))],
    never: [...profile.never, ...never],
  };
}

export interface StarterPack {
  id: string;
  name: string;
  description: string;
  interests: Interest[];
  never: string[];
}

const interest = (
  id: string,
  name: string,
  aliases: string[],
  characters: [string, string][],
  hint = '',
): Interest => ({
  ...newInterest(id, name),
  aliases,
  characters: characters.map(([characterName, cues]) => ({ name: characterName, cues })),
  hint,
});

/** Ready-made sets a person can add and then edit. Nothing is added by default. */
export const STARTER_PACKS: StarterPack[] = [
  {
    id: 'jrpg',
    name: 'JRPG favourites',
    description: 'Final Fantasy VII, VIII, XV and XVI, Persona, Shin Megami Tensei, Pokémon and Zelda.',
    interests: [
      interest('ff7', 'Final Fantasy VII', ['FF7', 'FFVII', 'FF7 Remake', 'Rebirth', 'Crisis Core'], [
        ['Cloud Strife', 'spiky blond hair, huge wide Buster Sword, dark sleeveless top, one shoulder pauldron'],
        ['Sephiroth', 'very long silver hair, black long coat, extremely long thin katana, sometimes one black wing'],
        ['Tifa Lockhart', 'long dark hair, white top, black skirt, red gloves'],
        ['Aerith Gainsborough', 'brown braid with pink ribbon, pink dress, red jacket, staff'],
        ['Barret Wallace', 'gun in place of one arm, dark skin, vest'],
        ['Zack Fair', 'black spiky hair, Buster Sword, SOLDIER uniform'],
        ['Vincent Valentine', 'long black hair, tattered red cloak, gold claw'],
      ]),
      interest('ff8', 'Final Fantasy VIII', ['FF8', 'FFVIII'], [
        ['Squall Leonhart', 'brown hair, scar across the nose, black jacket with white fur collar, gunblade'],
        ['Rinoa Heartilly', 'long black hair, long blue sleeveless coat with white wings on the back'],
        ['Seifer Almasy', 'short blond hair, long grey coat, gunblade, scar across the nose'],
      ]),
      interest('ff15', 'Final Fantasy XV', ['FF15', 'FFXV'], [
        ['Noctis', 'dark blue-black spiky hair, all-black jacket and boots, engine-blade sword'],
        ['Prompto', 'blond hair, black sleeveless vest, pistols'],
        ['Gladiolus', 'long dark hair, open black jacket, tattoos, greatsword'],
        ['Ignis', 'glasses, swept light-brown hair, dark suit, daggers'],
      ]),
      interest('ff16', 'Final Fantasy XVI', ['FF16', 'FFXVI'], [
        ['Clive Rosfield', 'dark hair, facial brand on the cheek, black and red leather armour, broadsword'],
        ['Jill Warrick', 'long silver-grey hair, grey and white dress, rapier'],
        ['Joshua Rosfield', 'blond hair, red and white clothes, phoenix motif'],
      ]),
      interest('persona', 'Persona', ['Persona 3', 'Persona 4', 'Persona 5', 'P3', 'P4', 'P5', 'Phantom Thieves'], [
        ['Joker', 'black wavy hair, white domino mask, long black coat, red gloves'],
        ['Morgana', 'small black and white cat with a yellow scarf'],
        ['Ryuji Sakamoto', 'short blond hair, skull mask, black jacket'],
        ['Ann Takamaki', 'blonde twin tails, red catsuit, red cat mask'],
        ['Makoto Yuki', 'dark blue hair over one eye, school blazer, headphones'],
        ['Yu Narukami', 'grey bowl-cut hair, black school uniform, glasses'],
      ]),
      interest('smt', 'Shin Megami Tensei', ['SMT', 'Megaten', 'Megami Tensei'], [
        ['Jack Frost', 'white snowman-like demon, blue jester hat and collar'],
        ['Demi-fiend', 'bare chest with glowing blue-green tattoo lines, black shorts, horn at the neck'],
        ['Nahobino', 'very long flowing blue hair, white and gold bodysuit'],
      ]),
      interest(
        'pokemon',
        'Pokémon',
        ['Pokemon', 'Pocket Monsters'],
        [
          ['Pikachu', 'small yellow creature, pointed ears with black tips, red cheeks, lightning-bolt tail'],
          ['Ash Ketchum', 'red and white cap, blue vest, black hair'],
          ['Charizard', 'orange dragon, flame on the tail tip'],
          ['Eevee', 'small brown fox-like creature with a cream fur collar'],
        ],
        'Includes the creatures themselves as well as trainers, and Poké Ball accessories.',
      ),
      interest('zelda', 'The Legend of Zelda', ['Zelda', 'LoZ', 'Breath of the Wild', 'Tears of the Kingdom'], [
        ['Link', 'green tunic and pointed green cap, or blue Champion tunic; blond hair, pointed ears, Master Sword, Hylian Shield'],
        ['Princess Zelda', 'blonde hair, pointed ears, pink or white royal dress or blue tunic'],
        ['Ganondorf', 'red hair, dark green skin, dark armour'],
      ]),
    ],
    never: [
      'Kingdom Hearts',
      'Jujutsu Kaisen',
      'Demon Slayer',
      'Naruto',
      'One Piece',
      'Dragon Ball',
      'Genshin Impact',
      'generic anime swordsman',
    ],
  },
];

/** Every series the packs know, for suggesting one as its name is typed. */
export const knownSeries = (): Interest[] => STARTER_PACKS.flatMap((pack) => pack.interests);

/** A series the packs know by this name or another name for it, if any. */
export function findKnownSeries(name: string): Interest | null {
  const wanted = normalize(name);
  if (!wanted) return null;
  return knownSeries().find((entry) => [entry.name, ...entry.aliases].some((known) => normalize(known) === wanted)) ?? null;
}

/** Adds a starter pack without overwriting anything the person already has. */
export function addStarterPack(profile: Profile, pack: StarterPack): Profile {
  const have = new Set(profile.interests.map((i) => i.id));
  const never = new Map(profile.never.map((label) => [normalize(label), label]));
  for (const label of pack.never) if (!never.has(normalize(label))) never.set(normalize(label), label);
  return {
    ...profile,
    interests: [...profile.interests, ...pack.interests.filter((i) => !have.has(i.id)).map((i) => structuredClone(i))],
    never: [...never.values()],
  };
}
