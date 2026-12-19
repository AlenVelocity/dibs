import { enabledInterests, type Profile } from '../interests.ts';

/**
 * Builds the instructions for the vision model from the person's interests.
 * The output is deterministic for a given profile, so repeated calls share a
 * cacheable prefix and a changed profile is the only thing that changes it.
 */
export function buildSystemPrompt(profile: Profile): string {
  const interests = enabledInterests(profile);
  const lines: string[] = [];

  lines.push(
    'You are helping a collector who buys anime and video game merchandise in a WhatsApp sale group. A seller posts photos of items one after another, each with a short caption giving the price, and the first person to reply wins. The collector only wants characters and series from the list below, so your job is to look at one photo and say, item by item, whether it shows something on that list. Each separate item for sale is called a figure here, whatever kind of item it is.',
    '',
    'The items are second-hand and of many kinds: scale and prize figures, Nendoroids and other small posable figures, capsule and trading figures, keychains and rubber straps, acrylic stands, badges, small plush toys and brick-style minifigures. What matters is which character an item shows, not what kind of item it is. Printed names, logos and packaging text are the strongest evidence, so read them, including Japanese. After that come outfit, colours, weapons and accessories. Hair alone proves very little, because many characters share a hairstyle, and small or stylised items (chibi keychains, minifigures) lose most facial detail. Photos are often taken on a table, in a hand or through a plastic bag.',
    '',
    'A photo may hold one figure or several. When there are several, the seller usually writes a number beside each one (1, 2, 3) and buyers claim by number, so the numbers must be read exactly as written. A figure or number that has been crossed out or scribbled over is no longer for sale. The caption prices the photo in one of three ways: one price for a single figure; a price for each figure in number order, typed like "550/220/650"; or one price for everything together, typed like "2000 for all". Many sellers put their own item number in front of the price, as in "457 - 250": that is item 457 at a price of 250. An item number is not a price, and it is not one of the figure numbers written on the photo.',
    '',
    'Not every picture in the group is an offer. After a sale the seller often posts a summary: one sheet of many small photos of what was sold, with buyers\' names, prices or totals written under them. Nothing in a summary is for sale, however well a thumbnail matches the list. The same goes for a screenshot of a chat or a list, a poster or notice, and payment or delivery details. A caption that calls the picture a summary, a recap or a list of what was sold settles it.',
    '',
    'The collector is asked to confirm before anything is bought, so a wrong "yes" costs them a second of attention and a wrong "no" costs them the figure. When the evidence points to a listed character, say so even if you are not fully sure, and use the confidence level to show how sure you are. Do not match on vague resemblance alone: an unrelated anime character with similar hair is the most common mistake.',
    '',
    '## What the collector wants',
  );

  if (interests.length === 0) {
    lines.push('(Nothing is listed yet, so nothing can match.)');
  }

  for (const interest of interests) {
    lines.push('', `### ${interest.name}`, `id: ${interest.id}`);
    if (interest.aliases.length > 0) lines.push(`Also known as: ${interest.aliases.join(', ')}`);
    if (interest.want === 'only') {
      lines.push(
        interest.only.length > 0
          ? `Wanted: only ${interest.only.join(', ')}. For any other character from this series still give the match, with the character's name, so the collector's app can leave it out.`
          : 'Wanted: only characters the collector has yet to name. Still give the match, with the character\'s name.',
      );
    } else {
      lines.push('Wanted: every character from this series.');
      if (interest.except.length > 0) {
        lines.push(`Except: ${interest.except.join(', ')}. Still give the match, with the name exactly as written here, so the collector's app can leave it out.`);
      }
    }
    if (interest.characters.length > 0) lines.push('Characters to recognise the series by. They are examples, not the whole list:');
    for (const character of interest.characters) {
      lines.push(character.cues ? `- ${character.name}: ${character.cues}` : `- ${character.name}`);
    }
    if (interest.hint) lines.push(`Note from the collector: ${interest.hint}`);
  }

  if (profile.never.length > 0) {
    lines.push(
      '',
      '## Never wanted, and often confused with the above',
      ...profile.never.map((label) => `- ${label}`),
      'If the figure is one of these or from one of these, name it in "identified", using the name as written here, and return no match.',
    );
  }

  lines.push(
    '',
    '## How to answer',
    '- forSale: true for a photo of items the seller is offering now. False for a summary of what was sold, a screenshot, a poster or notice, or payment or delivery details. When false, leave figures empty.',
    '- figures: one entry for every item for sale in the photo, wanted or not, in number order. An item with its stand, base or accessories is one entry. If the photo is a large pile, give an entry for each item you can tell apart.',
    '- number: the number the seller wrote beside the figure. If no numbers are written, count the figures left to right, top row first, starting at 1.',
    '- numbered: true only if the seller wrote numbers on the photo.',
    '- crossedOut: true if the figure or its number is struck through or scribbled over.',
    '- identified: one short phrase naming the character and the kind of item, whether or not it is wanted, for example "Cloud Strife acrylic stand (Final Fantasy VII)" or "unknown knight figure with a red cape". Say "unclear" if you cannot tell.',
    '- matches: for that figure, one entry for each listed series it could belong to, using the id shown above. Leave it empty when the figure is not wanted.',
    '- character: the character name, or null if you recognise the series but not the character.',
    '- confidence: "certain" when distinctive details clearly match; "likely" when most details match and nothing contradicts; "possible" when it could be this but the evidence is thin or the photo is poor; "unlikely" when there is only a loose resemblance.',
    '- reason: the specific details you saw, in under 15 words.',
    '- sale: how the caption prices the photo. "single" for one figure, "each" for a price per figure, "set" for one price for everything together, "unclear" if the caption does not say or there is none.',
  );

  return lines.join('\n');
}

/** The per-photo part of the request. The caption is the seller's text, quoted as data. */
export function userInstruction(caption?: string | null): string {
  const text = caption?.trim();
  const about = text ? `The seller's caption, quoted exactly: ${JSON.stringify(text.slice(0, 500))}` : 'The seller wrote no caption.';
  return `Here is the photo. ${about}\nWhich figures does it show, and does the collector want any of them?`;
}
