import type { ScenarioStep } from './mock-transport.ts';
import type { Person } from './people.ts';
import type { GroupInfo, ItemImage } from './types.ts';
import type { StubScene, StubTruth } from './vision/stub.ts';

/**
 * Made-up sale data for practice mode and tests. The "photos" are simple
 * drawings of blocky figures, and each one carries a label saying what it
 * stands for, which the stub vision step uses in place of a real model.
 */

interface Look {
  table: string;
  hair: 'spiky' | 'long' | 'short' | 'cap' | 'helmet' | 'none';
  hairColor: string;
  torso: string;
  trim?: string;
  legs: string;
  hands?: string;
  accessory?: 'sword' | 'greatsword' | 'longsword' | 'shield' | 'staff';
  mask?: 'domino' | 'blindfold';
  creature?: { body: string; ears: 'pointed' | 'round' | 'hat'; accent: string };
  bagged?: boolean;
}

export interface DemoFigure {
  key: string;
  look: Look;
  truth: StubTruth;
}

const SKIN = '#f2c94c';

function hairPath(hair: Look['hair']): string {
  switch (hair) {
    case 'spiky':
      return 'M150 118 L138 70 L166 96 L176 52 L196 92 L214 48 L226 94 L252 62 L250 118 Z';
    case 'long':
      return 'M148 120 Q150 70 200 68 Q250 70 252 120 L262 250 L236 250 L240 130 L160 130 L164 250 L138 250 Z';
    case 'short':
      return 'M148 122 Q146 74 200 72 Q254 74 252 122 L236 108 L164 108 Z';
    case 'cap':
      return 'M146 112 Q150 66 200 64 Q250 66 254 112 L290 120 L290 128 L146 128 Z';
    case 'helmet':
      return 'M140 150 Q138 62 200 60 Q262 62 260 150 L244 150 L244 112 L156 112 L156 150 Z';
    case 'none':
      return '';
  }
}

function accessory(kind: NonNullable<Look['accessory']>): string {
  switch (kind) {
    case 'sword':
      return '<rect x="286" y="96" width="10" height="120" rx="3" fill="#cfd6dc"/><rect x="274" y="212" width="34" height="8" rx="3" fill="#6b5137"/>';
    case 'greatsword':
      return '<path d="M276 60 L318 60 L318 236 L276 236 Z" fill="#b9c2ca"/><circle cx="297" cy="92" r="6" fill="#7d8790"/><circle cx="297" cy="116" r="6" fill="#7d8790"/><rect x="266" y="236" width="62" height="10" rx="3" fill="#6b5137"/>';
    case 'longsword':
      return '<rect x="292" y="24" width="6" height="210" rx="2" fill="#dfe5ea"/><rect x="280" y="232" width="30" height="7" rx="3" fill="#2b2b30"/>';
    case 'shield':
      return '<path d="M84 190 L128 190 L128 236 Q106 262 84 236 Z" fill="#3b63b0" stroke="#d9dde2" stroke-width="5"/>';
    case 'staff':
      return '<rect x="290" y="60" width="8" height="250" rx="3" fill="#8a6a45"/><circle cx="294" cy="56" r="14" fill="#e58fb0"/>';
  }
}

function creatureSvg(creature: NonNullable<Look['creature']>): string {
  const ears =
    creature.ears === 'pointed'
      ? `<path d="M150 150 L128 62 L182 128 Z" fill="${creature.body}"/><path d="M250 150 L272 62 L218 128 Z" fill="${creature.body}"/><path d="M128 62 L140 96 L152 88 Z" fill="#222"/><path d="M272 62 L260 96 L248 88 Z" fill="#222"/>`
      : creature.ears === 'hat'
        ? `<path d="M140 132 Q200 40 262 132 Z" fill="${creature.accent}"/><circle cx="200" cy="74" r="12" fill="#fff"/>`
        : `<circle cx="150" cy="118" r="26" fill="${creature.body}"/><circle cx="250" cy="118" r="26" fill="${creature.body}"/>`;
  return `${ears}
    <ellipse cx="200" cy="218" rx="84" ry="96" fill="${creature.body}"/>
    <circle cx="170" cy="196" r="9" fill="#222"/><circle cx="230" cy="196" r="9" fill="#222"/>
    <circle cx="148" cy="228" r="13" fill="${creature.accent}"/><circle cx="252" cy="228" r="13" fill="${creature.accent}"/>
    <path d="M184 232 Q200 246 216 232" stroke="#222" stroke-width="4" fill="none" stroke-linecap="round"/>`;
}

/** One figure with its shadow, drawn in a 400×400 box. */
function figureBody(look: Look): string {
  const hands = look.hands ?? SKIN;
  const body = look.creature
    ? creatureSvg(look.creature)
    : `
    <rect x="156" y="262" width="40" height="92" rx="4" fill="${look.legs}"/>
    <rect x="204" y="262" width="40" height="92" rx="4" fill="${look.legs}"/>
    <path d="M150 166 L250 166 L262 262 L138 262 Z" fill="${look.torso}"/>
    ${look.trim ? `<path d="M176 166 L224 166 L212 262 L188 262 Z" fill="${look.trim}"/>` : ''}
    <rect x="118" y="170" width="26" height="78" rx="12" fill="${look.torso}" transform="rotate(8 131 170)"/>
    <rect x="256" y="170" width="26" height="78" rx="12" fill="${look.torso}" transform="rotate(-8 269 170)"/>
    <circle cx="124" cy="252" r="13" fill="${hands}"/><circle cx="276" cy="252" r="13" fill="${hands}"/>
    <rect x="184" y="150" width="32" height="18" fill="${SKIN}"/>
    <rect x="156" y="84" width="88" height="72" rx="16" fill="${SKIN}"/>
    <circle cx="182" cy="118" r="5" fill="#222"/><circle cx="218" cy="118" r="5" fill="#222"/>
    <path d="M186 134 Q200 144 214 134" stroke="#222" stroke-width="3" fill="none" stroke-linecap="round"/>
    ${look.mask === 'domino' ? '<path d="M160 106 L240 106 L236 128 L204 124 L196 124 L164 128 Z" fill="#f4f4f4" stroke="#222" stroke-width="3"/>' : ''}
    ${look.mask === 'blindfold' ? '<rect x="156" y="106" width="88" height="22" fill="#18181c"/>' : ''}
    <path d="${hairPath(look.hair)}" fill="${look.hairColor}"/>
    ${look.accessory ? accessory(look.accessory) : ''}`;
  const bag = look.bagged
    ? '<rect x="40" y="28" width="320" height="344" rx="10" fill="#fff" opacity="0.16" stroke="#fff" stroke-opacity="0.5" stroke-width="2"/><path d="M60 60 L150 40 L110 360 L50 340 Z" fill="#fff" opacity="0.22"/>'
    : '';
  return `<ellipse cx="200" cy="360" rx="120" ry="16" fill="#000" opacity="0.14"/>
    ${body}
    ${bag}`;
}

const MARKER = "'Marker Felt','Segoe Print','Comic Sans MS',cursive";

/**
 * A seller's photo: one figure, or several laid out in rows. With `numbered`,
 * each figure gets a marker-pen number the way sellers write them, and a
 * crossed-out figure is struck through.
 */
function photoSvg(table: string, figures: { look: Look; crossedOut?: boolean }[], numbered: boolean): string {
  const perRow = figures.length <= 3 ? figures.length : Math.ceil(figures.length / 2);
  const rows = Math.ceil(figures.length / perRow);
  const scale = figures.length === 1 ? 1 : Math.min(0.6, ((400 / perRow) * 0.95) / 220, ((400 / rows) * 0.9) / 330);
  const placed = figures.map((figure, index) => {
    const row = Math.floor(index / perRow);
    const inRow = row === rows - 1 ? figures.length - perRow * (rows - 1) : perRow;
    const cx = ((index % perRow) + 0.5) * (400 / inRow);
    const cy = ((row + 0.5) * 400) / rows;
    const x = cx - 200 * scale;
    const y = cy - 215 * scale;
    const tag = numbered
      ? `<text x="${cx - 84 * scale}" y="${cy + 150 * scale}" font-family="${MARKER}" font-size="${Math.round(92 * scale)}" font-weight="700" fill="#fff" stroke="#1d2328" stroke-width="${6 * scale}" paint-order="stroke" text-anchor="middle">${index + 1}</text>`
      : '';
    const cross = figure.crossedOut
      ? `<path d="M${cx - 96 * scale} ${cy - 150 * scale} L${cx + 104 * scale} ${cy + 160 * scale} M${cx + 100 * scale} ${cy - 144 * scale} L${cx - 104 * scale} ${cy + 152 * scale}" stroke="#c8372d" stroke-width="${16 * scale}" stroke-linecap="round" fill="none"/>`
      : '';
    return `<g transform="translate(${x} ${y}) scale(${scale})">${figureBody(figure.look)}</g>${cross}${tag}`;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" width="400" height="400">
    <rect width="400" height="400" fill="${table}"/>
    ${placed.join('\n    ')}
  </svg>`;
}

const WOOD = '#c9b08a';
const MAT = '#8fa3a0';
const CLOTH = '#d8d2c8';

export const DEMO_FIGURES: DemoFigure[] = [
  {
    key: 'cloud',
    look: { table: WOOD, hair: 'spiky', hairColor: '#f0d264', torso: '#2f3b57', legs: '#2f3b57', accessory: 'greatsword' },
    truth: { series: 'Final Fantasy VII', character: 'Cloud Strife', confidence: 'certain' },
  },
  {
    key: 'tanjiro',
    look: { table: WOOD, hair: 'short', hairColor: '#6e2a2a', torso: '#2f7d5b', trim: '#1c1c1c', legs: '#2a2a2e', accessory: 'sword' },
    truth: { series: null, character: null, confidence: 'unlikely', label: 'Tanjiro (Demon Slayer)' },
  },
  {
    key: 'pikachu',
    look: { table: WOOD, hair: 'none', hairColor: '', torso: '', legs: '', creature: { body: '#f6d743', ears: 'pointed', accent: '#e0483c' } },
    truth: { series: 'Pokémon', character: 'Pikachu', confidence: 'certain' },
  },
  {
    key: 'knight',
    look: { table: WOOD, hair: 'helmet', hairColor: '#9aa3ab', torso: '#a83232', legs: '#55595e', accessory: 'sword' },
    truth: { series: null, character: null, confidence: 'unlikely', label: 'unknown knight in a grey helmet' },
  },
  {
    key: 'sephiroth',
    look: { table: WOOD, hair: 'long', hairColor: '#d7dbe0', torso: '#1b1b20', trim: '#3a3a42', legs: '#1b1b20', accessory: 'longsword' },
    truth: { series: 'Final Fantasy VII', character: 'Sephiroth', confidence: 'certain' },
  },
  {
    key: 'gojo',
    look: { table: WOOD, hair: 'spiky', hairColor: '#f1f1f1', torso: '#1d2233', legs: '#1d2233', mask: 'blindfold', bagged: true },
    truth: { series: null, character: null, confidence: 'unlikely', label: 'Gojo (Jujutsu Kaisen)' },
  },
  {
    key: 'squall',
    look: { table: WOOD, hair: 'short', hairColor: '#6a4a32', torso: '#1c1c20', trim: '#efefef', legs: '#1c1c20', accessory: 'sword', bagged: true },
    truth: { series: 'Final Fantasy VIII', character: 'Squall Leonhart', confidence: 'possible' },
  },
  {
    key: 'astronaut',
    look: { table: WOOD, hair: 'helmet', hairColor: '#f4f4f4', torso: '#f4f4f4', trim: '#3b63b0', legs: '#f4f4f4' },
    truth: { series: null, character: null, confidence: 'unlikely', label: 'astronaut in a white suit' },
  },
  {
    key: 'link',
    look: { table: MAT, hair: 'cap', hairColor: '#3f8f4a', torso: '#3f8f4a', trim: '#8a6a45', legs: '#e8e1d0', accessory: 'sword' },
    truth: { series: 'The Legend of Zelda', character: 'Link', confidence: 'likely' },
  },
  {
    key: 'sora',
    look: { table: MAT, hair: 'spiky', hairColor: '#7a4f2c', torso: '#23232a', trim: '#c43a3a', legs: '#23232a', hands: '#f4f4f4' },
    truth: { series: null, character: null, confidence: 'unlikely', label: 'Sora (Kingdom Hearts)' },
  },
  {
    key: 'joker',
    look: { table: MAT, hair: 'short', hairColor: '#19191d', torso: '#19191d', trim: '#3c3c44', legs: '#19191d', hands: '#c43a3a', mask: 'domino' },
    truth: { series: 'Persona', character: 'Joker', confidence: 'likely' },
  },
  {
    key: 'jackfrost',
    look: { table: CLOTH, hair: 'none', hairColor: '', torso: '', legs: '', creature: { body: '#f7f7f7', ears: 'hat', accent: '#3b63b0' } },
    truth: { series: 'Shin Megami Tensei', character: 'Jack Frost', confidence: 'likely' },
  },
];

const LOOKS = {
  tifa: { table: WOOD, hair: 'long', hairColor: '#3b2a22', torso: '#f1f1f1', trim: '#2a2a2e', legs: '#1d1d22', hands: '#b03030' },
  naruto: { table: WOOD, hair: 'spiky', hairColor: '#f2cf3d', torso: '#e8842a', trim: '#22355e', legs: '#e8842a' },
  zelda: { table: MAT, hair: 'long', hairColor: '#e8cf72', torso: '#e9d3e6', trim: '#5a3f8a', legs: '#f1e9f0', accessory: 'staff' },
} satisfies Record<string, Look>;

const look = (key: string): Look => DEMO_FIGURES.find((figure) => figure.key === key)!.look;
const truth = (key: string): StubTruth => DEMO_FIGURES.find((figure) => figure.key === key)!.truth;

/** A photo of several figures, the way sellers post a tray or a set. */
export interface DemoPhoto {
  key: string;
  table: string;
  numbered: boolean;
  caption: string;
  figures: { look: Look; truth: StubTruth }[];
}

export const DEMO_PHOTOS: DemoPhoto[] = [
  {
    // Three numbered figures, each with its own price.
    key: 'trio',
    table: WOOD,
    numbered: true,
    caption: '550/220/650',
    figures: [
      { look: look('cloud'), truth: truth('cloud') },
      { look: LOOKS.tifa, truth: { series: 'Final Fantasy VII', character: 'Tifa Lockhart', confidence: 'likely' } },
      { look: LOOKS.naruto, truth: { series: null, character: null, confidence: 'unlikely', label: 'Naruto (Naruto)' } },
    ],
  },
  {
    // Five figures sold together for one price.
    key: 'set5',
    table: MAT,
    numbered: true,
    caption: '2000 for all',
    figures: [
      { look: look('link'), truth: truth('link') },
      { look: LOOKS.zelda, truth: { series: 'The Legend of Zelda', character: 'Princess Zelda', confidence: 'likely' } },
      { look: look('knight'), truth: truth('knight') },
      { look: look('astronaut'), truth: truth('astronaut') },
      { look: look('sora'), truth: truth('sora') },
    ],
  },
  {
    // The middle figure was already sold, so the seller crossed it out.
    key: 'crossed',
    table: CLOTH,
    numbered: true,
    caption: '400/600/300',
    figures: [
      { look: look('joker'), truth: truth('joker') },
      { look: look('sephiroth'), truth: { ...truth('sephiroth'), crossedOut: true } },
      { look: look('gojo'), truth: truth('gojo') },
    ],
  },
];

/** Prices typed with the single-figure demo photos. */
const DEMO_PRICES: Record<string, string> = {
  cloud: '650',
  tanjiro: '300',
  pikachu: '250',
  knight: '180',
  sephiroth: '700',
  gojo: '350',
  squall: '500',
  astronaut: '150',
  link: '450',
  sora: '400',
  joker: '550',
  jackfrost: '300',
};

export interface DemoAccount {
  id: string;
  name: string;
  groups: GroupInfo[];
}

/** Stand-ins for a linked WhatsApp account. Each has its own groups. */
export const DEMO_ACCOUNTS: DemoAccount[] = [
  {
    id: 'demo-alex',
    name: 'Alex (practice account)',
    groups: [
      { id: 'demo-brick-bazaar', name: 'Brick Bazaar (demo)' },
      { id: 'demo-minifig-market', name: 'Minifig Market (demo)' },
    ],
  },
  {
    id: 'demo-sam',
    name: 'Sam (practice account)',
    groups: [{ id: 'demo-tiny-heroes', name: 'Tiny Heroes Swap (demo)' }],
  },
];

export const DEMO_GROUPS: GroupInfo[] = DEMO_ACCOUNTS[0]!.groups;

const GIVEN = ['Aarav', 'Bea', 'Chidi', 'Dana', 'Emre', 'Farah', 'Gus', 'Hana', 'Ines', 'José', 'Kofi', 'Lena', 'Mateo', 'Noor', 'Omar', 'Priya', 'Quinn', 'Ravi', 'Sam', 'Tess'];
const FAMILY = ['Abara', 'Brandt', 'Castillo', 'Dlamini', 'Eriksen', 'Fontaine', 'Gupta', 'Haddad', 'Ito', 'Jansen', 'Kaya', 'Lindqvist', 'Moreau', 'Nakata', 'Okafor'];

/**
 * A practice account's address book: 300 made-up people, the size of a real
 * one, so searching can be tried. The numbers are from the range kept for
 * fiction (555-01xx) and reach nobody.
 */
export const DEMO_CONTACTS: Person[] = GIVEN.flatMap((given, g) =>
  FAMILY.map((family, f) => ({ name: `${given} ${family}`, phone: `1${202 + f}55501${String(g).padStart(2, '0')}` })),
);

/**
 * A practice account's profile pictures, so they can be seen without a real
 * account: a brick for a group, a minifigure head for a person. One person in
 * three has none, as in a real address book.
 */
export function demoPicture(kind: 'group' | 'user', id: string): Uint8Array | null {
  let hash = 0;
  for (const letter of id) hash = (hash * 31 + letter.codePointAt(0)!) % 9973;
  if (kind === 'user' && hash % 3 === 0) return null;
  const hue = (hash * 47) % 360;
  const art =
    kind === 'group'
      ? `<rect x="22" y="38" width="52" height="34" rx="4" fill="hsl(${hue} 55% 42%)"/><rect x="28" y="28" width="16" height="12" rx="3" fill="hsl(${hue} 55% 42%)"/><rect x="52" y="28" width="16" height="12" rx="3" fill="hsl(${hue} 55% 42%)"/>`
      : `<rect x="40" y="20" width="16" height="10" rx="3" fill="${SKIN}"/><rect x="26" y="28" width="44" height="40" rx="10" fill="${SKIN}"/><circle cx="40" cy="45" r="3" fill="#1d2328"/><circle cx="56" cy="45" r="3" fill="#1d2328"/><path d="M38 55 Q48 63 58 55" fill="none" stroke="#1d2328" stroke-width="3" stroke-linecap="round"/><rect x="18" y="72" width="60" height="24" rx="8" fill="hsl(${hue} 45% 38%)"/>`;
  return new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" fill="hsl(${hue} 42% 80%)"/>${art}</svg>`);
}

export function demoImages(): Map<string, ItemImage> {
  const encoder = new TextEncoder();
  const svg = (markup: string): ItemImage => ({ mime: 'image/svg+xml', bytes: encoder.encode(markup) });
  return new Map([
    ...DEMO_FIGURES.map((figure): [string, ItemImage] => [figure.key, svg(photoSvg(figure.look.table, [figure], false))]),
    ...DEMO_PHOTOS.map((photo): [string, ItemImage] => [
      photo.key,
      svg(photoSvg(photo.table, photo.figures.map((figure) => ({ look: figure.look, crossedOut: figure.truth.crossedOut })), photo.numbered)),
    ]),
  ]);
}

/** Tells a stub vision step what every demo photo shows. */
export function teachDemo(
  vision: { learn(bytes: Uint8Array, truth: StubTruth | StubScene): void },
  images: ReadonlyMap<string, ItemImage>,
): void {
  for (const figure of DEMO_FIGURES) vision.learn(images.get(figure.key)!.bytes, figure.truth);
  for (const photo of DEMO_PHOTOS) {
    vision.learn(images.get(photo.key)!.bytes, { numbered: photo.numbered, figures: photo.figures.map((figure) => figure.truth) });
  }
}

/** The other buyer in a practice sale, as WhatsApp would name them: not saved on the phone, so the name they set themselves. */
export const DEMO_BUYER = { name: 'Dev Malhotra', phone: '12025550147' };

/**
 * One practice sale: a lot in each demo group. Another buyer takes one whole
 * item and one numbered figure out of a photo of three, and the seller removes
 * an item. `run` keeps message ids unique. With one group, both lots go there.
 */
export function demoScenario(run: number, groups: GroupInfo[] = DEMO_GROUPS): ScenarioStep[] {
  const bazaar = groups[0]!;
  const market = groups[1] ?? bazaar;
  const id = (key: string) => `demo-${run}-${key}`;
  // The second seller numbers their items, as many do: "212- 450" is item 212 at 450.
  let itemNo = 211;
  const post = (atMs: number, group: GroupInfo, senderId: string, key: string): ScenarioStep => {
    const price = DEMO_PRICES[key] ?? DEMO_PHOTOS.find((photo) => photo.key === key)?.caption;
    return {
      atMs,
      type: 'item',
      groupId: group.id,
      messageId: id(key),
      senderId,
      image: key,
      caption: price && senderId === 'seller-okoro' ? `${(itemNo += 1)}- ${price}` : price,
    };
  };
  return [
    post(0, bazaar, 'seller-mina', 'cloud'),
    post(1500, bazaar, 'seller-mina', 'tanjiro'),
    post(3000, bazaar, 'seller-mina', 'pikachu'),
    post(4500, bazaar, 'seller-mina', 'knight'),
    post(5000, market, 'seller-okoro', 'link'),
    post(6000, bazaar, 'seller-mina', 'sephiroth'),
    post(6500, market, 'seller-okoro', 'sora'),
    post(7500, bazaar, 'seller-mina', 'gojo'),
    post(8000, market, 'seller-okoro', 'joker'),
    post(9000, bazaar, 'seller-mina', 'squall'),
    post(9500, market, 'seller-okoro', 'jackfrost'),
    { atMs: 10000, type: 'reply', groupId: bazaar.id, senderId: 'buyer-dev', quotes: id('sephiroth'), text: 'Sold', who: DEMO_BUYER },
    post(10500, bazaar, 'seller-mina', 'astronaut'),
    post(11500, bazaar, 'seller-mina', 'trio'),
    post(12500, market, 'seller-okoro', 'set5'),
    { atMs: 13000, type: 'revoked', groupId: bazaar.id, messageId: id('astronaut') },
    post(14000, market, 'seller-okoro', 'crossed'),
    { atMs: 17000, type: 'reply', groupId: bazaar.id, senderId: 'buyer-dev', quotes: id('trio'), text: 'Sold 2', who: DEMO_BUYER },
  ];
}
