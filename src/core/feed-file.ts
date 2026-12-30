import { z } from 'zod';
import { CONFIDENCE_LEVELS, refKey, REFUSAL_TEXT, type ItemView, type RefusalReason } from './types.ts';

/**
 * The feed as it is kept on disk between launches: the photos' details, not
 * the photos themselves, which are files beside it named by `imageId`.
 */

const BestSchema = z.object({
  interestId: z.string(),
  interestName: z.string(),
  character: z.string().nullable(),
  confidence: z.enum(CONFIDENCE_LEVELS),
  reason: z.string(),
});

// Feeds kept by an earlier build do not say who took anything. A buyer that no longer reads right is dropped, not the photo.
const BuyerSchema = z.object({ name: z.string().max(80).nullable(), phone: z.string().regex(/^\d{8,15}$/).nullable() });

const FigureSchema = z.object({
  number: z.number(),
  crossedOut: z.boolean(),
  takenBy: z.enum(['other', 'me']).nullable(),
  buyer: BuyerSchema.nullable().catch(null),
  identified: z.string(),
  outcome: z.enum(['match', 'maybe', 'skip']),
  best: BestSchema.nullable(),
  price: z.number().nullable(),
  // Feeds kept by an earlier build have no reasons. Nothing is made up for them.
  rule: z.string().nullable().default(null),
});

const ClaimSchema = z.discriminatedUnion('kind', [
  // A reply kept by an earlier build was always the person's own.
  z.object({ kind: z.literal('sent'), at: z.number(), text: z.string(), sentMessageId: z.string(), by: z.enum(['you', 'budget']).default('you') }),
  z.object({ kind: z.literal('practice'), at: z.number(), text: z.string(), by: z.enum(['you', 'budget']).default('you') }),
  z.object({ kind: z.literal('failed'), at: z.number(), message: z.string() }),
  z.object({ kind: z.literal('refused'), at: z.number(), reason: z.enum(Object.keys(REFUSAL_TEXT) as [RefusalReason, ...RefusalReason[]]) }),
]);

const ItemSchema = z.object({
  id: z.string().min(1),
  ref: z.object({ groupId: z.string().min(1), messageId: z.string().min(1), senderId: z.string() }),
  groupName: z.string(),
  lotId: z.string().min(1),
  timestamp: z.number().finite(),
  // The photo's file is named by this, so it can only be what the app itself would have made.
  imageId: z.string().regex(/^[0-9a-f]{32}$/),
  status: z.enum(['checking', 'match', 'maybe', 'skip', 'unchecked', 'error']),
  identified: z.string().nullable(),
  figures: z.array(FigureSchema),
  numbered: z.boolean(),
  sale: z.object({
    mode: z.enum(['single', 'each', 'set', 'unclear']),
    prices: z.array(z.number()),
    total: z.number().nullable(),
    // Feeds kept by an earlier build have neither. Their prices were read without them.
    itemNo: z.number().nullable().default(null),
    sure: z.boolean().default(false),
    caption: z.string().nullable(),
  }),
  best: BestSchema.nullable(),
  note: z.string().nullable(),
  why: z.string().nullable().default(null),
  part: z
    .object({ text: z.string(), amount: z.number(), numbers: z.array(z.number()), at: z.number(), practice: z.boolean() })
    .nullable()
    .default(null),
  availability: z.enum(['open', 'claimed-by-other', 'claimed-by-me', 'removed', 'not-for-sale']),
  buyer: BuyerSchema.nullable().catch(null),
  missed: z.boolean(),
  promptState: z.enum(['open', 'declined', 'expired', 'withdrawn', 'approved']).nullable(),
  claim: ClaimSchema.nullable(),
  forwards: z.array(z.object({ to: z.string(), phone: z.string(), at: z.number(), practice: z.boolean() })),
  earlier: z.boolean(),
});

// The file and the feed describe the same thing. If one gains a field, this stops compiling until the other has it.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
const sameShape: Same<z.infer<typeof ItemSchema>, ItemView> = true;
void sameShape;

/** What is written to the file. `items` is the feed, newest first. */
export const packFeed = (items: readonly ItemView[]): { version: 1; items: readonly ItemView[] } => ({ version: 1, items });

/**
 * Reads a kept feed, newest first as it was written. A photo whose details no
 * longer make sense is left out; the rest are kept. Throws if this is not a
 * feed file at all.
 */
export function readFeed(raw: unknown): ItemView[] {
  const file = z.object({ version: z.literal(1), items: z.array(z.unknown()) }).parse(raw);
  const seen = new Set<string>();
  const items: ItemView[] = [];
  for (const entry of file.items) {
    const item = ItemSchema.safeParse(entry);
    if (!item.success || item.data.id !== refKey(item.data.ref) || seen.has(item.data.id)) continue;
    seen.add(item.data.id);
    items.push(item.data);
  }
  return items;
}
