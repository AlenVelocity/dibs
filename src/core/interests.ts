import { z } from 'zod';

/**
 * What a person collects. This is data the user edits and can share as a file;
 * the vision prompt and the match rules are generated from it, so no series or
 * character name is written into code outside the starter packs below.
 */

const text = (max: number) => z.string().trim().max(max);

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

export const InterestSchema = z
  .object({
    id: z.string().min(1).max(60),
    name: text(80).min(1),
    aliases: z.array(text(60).min(1)).max(20).default([]),
    enabled: z.boolean().default(true),
    /** 'any': every character from the series. 'listed': only the ones named. */
    scope: z.enum(['any', 'listed']).default('any'),
    characters: z.array(CharacterSchema).max(60).default([]),
    notes: text(400).default(''),
    /** A budget for anything from this series. */
    budget,
  })
  .refine((interest) => interest.scope === 'any' || interest.characters.length > 0, {
    message: 'Add at least one character, or switch to "any character".',
    path: ['characters'],
  });

export const PROMPT_AT = ['certain', 'likely', 'possible'] as const;

export const ProfileSchema = z
  .object({
    version: z.literal(1),
    interests: z.array(InterestSchema).max(80),
    /** Things that get mistaken for the above and are never wanted. */
    lookalikes: z.array(text(80).min(1)).max(60),
    /** The lowest confidence that interrupts with a prompt. */
    promptAt: z.enum(PROMPT_AT),
    /** Off pauses every budget at once without losing them, so Dibs asks about everything again. */
    budgetsOn: z.boolean().default(true),
  })
  .refine((profile) => new Set(profile.interests.map((i) => i.id)).size === profile.interests.length, {
    message: 'Two interests share the same id.',
    path: ['interests'],
  });

export type Character = z.infer<typeof CharacterSchema>;
export type Interest = z.infer<typeof InterestSchema>;
export type Profile = z.infer<typeof ProfileSchema>;

export const emptyProfile = (): Profile => ({
  version: 1,
  interests: [],
  lookalikes: [],
  promptAt: 'likely',
  budgetsOn: true,
});

export const normalize = (value: string): string =>
  value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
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

/** True when `character` names one of the interest's listed characters. */
export function isListedCharacter(interest: Interest, character: string | null): boolean {
  if (!character) return false;
  const wanted = normalize(character);
  if (!wanted) return false;
  return interest.characters.some((entry) => {
    const name = normalize(entry.name);
    return name === wanted || name.includes(wanted) || wanted.includes(name);
  });
}

/**
 * The most to pay for a figure from this series without asking. Null when the
 * series has no budget, is not being looked for, or budgets are paused.
 */
export function budgetFor(profile: Profile, interestId: string): number | null {
  if (!profile.budgetsOn) return null;
  return enabledInterests(profile).find((candidate) => candidate.id === interestId)?.budget ?? null;
}

/** True when a budget is set on a series that is being looked for, paused or not. */
export const hasBudgets = (profile: Profile): boolean => enabledInterests(profile).some((interest) => interest.budget !== null);

/**
 * The same list with no budgets. A budget lets Dibs commit to buying, so it
 * never travels in a shared file: each person sets their own.
 */
export const withoutBudgets = (profile: Profile): Profile => ({
  ...profile,
  budgetsOn: true,
  interests: profile.interests.map((interest) => ({ ...interest, budget: null })),
});

/** A plain-language reason the profile cannot be saved yet, or null if it can. */
export function describeProblem(profile: Profile): string | null {
  for (const entry of profile.interests) {
    if (!entry.name.trim()) return 'Give every series a name.';
    if (entry.characters.some((character) => !character.name.trim())) {
      return `Name every character under ${entry.name}, or remove the empty row.`;
    }
    if (entry.scope === 'listed' && entry.characters.length === 0) {
      return `${entry.name} is set to "only the characters I list" but has none listed.`;
    }
  }
  const parsed = ProfileSchema.safeParse(profile);
  return parsed.success ? null : 'One of the entries is too long to save.';
}

export interface StarterPack {
  id: string;
  name: string;
  description: string;
  interests: Interest[];
  lookalikes: string[];
}

const interest = (
  id: string,
  name: string,
  aliases: string[],
  characters: [string, string][],
  notes = '',
): Interest => ({
  id,
  name,
  aliases,
  enabled: true,
  scope: 'any',
  characters: characters.map(([characterName, cues]) => ({ name: characterName, cues })),
  notes,
  budget: null,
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
    lookalikes: [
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

/** Adds a starter pack without overwriting anything the person already has. */
export function addStarterPack(profile: Profile, pack: StarterPack): Profile {
  const have = new Set(profile.interests.map((i) => i.id));
  const lookalikes = new Map(profile.lookalikes.map((label) => [normalize(label), label]));
  for (const label of pack.lookalikes) if (!lookalikes.has(normalize(label))) lookalikes.set(normalize(label), label);
  return {
    ...profile,
    interests: [...profile.interests, ...pack.interests.filter((i) => !have.has(i.id)).map((i) => structuredClone(i))],
    lookalikes: [...lookalikes.values()],
  };
}
