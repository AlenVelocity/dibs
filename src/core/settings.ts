import { z } from 'zod';
import { normalize } from './interests.ts';
import { defaultModel, isVisionService, modelIds, VISION_SERVICES, type VisionService } from './vision/models.ts';

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !/[\r\n]/.test(value), 'Must be a single line.');

export const GroupSettingsSchema = z.object({
  name: z.string(),
  /** Only watched groups are read at all. */
  watching: z.boolean().default(false),
  /** The exact reply this group expects when you claim an item. */
  claimText: line(40).default('Sold'),
  /** Words that mean another member has claimed an item. */
  claimWords: z.array(line(30)).min(1).max(12).default(['sold', 'mine', 'taken', 'claimed']),
  /** If set, only images from these senders count as items. Empty means anyone. */
  sellerIds: z.array(z.string().min(1)).max(20).default([]),
});

export const APPEARANCES = ['system', 'light', 'dark'] as const;

const modelFor = (service: VisionService) => z.enum(modelIds(service) as [string, ...string[]]).catch(defaultModel(service));

/** Every service once: the ones given, in the order given, then the rest. */
export const completeOrder = (given: readonly unknown[]): VisionService[] => {
  const kept = given.filter(isVisionService).filter((service, at, all) => all.indexOf(service) === at);
  return [...kept, ...VISION_SERVICES.filter((service) => !kept.includes(service))];
};

/**
 * Settings from earlier builds: first one Claude model, then one chosen
 * service. Both become the first place in the order.
 */
const fromEarlier = (value: unknown): unknown => {
  if (!value || typeof value !== 'object') return value;
  let next = value as Record<string, unknown>;
  if ('model' in next && !('models' in next)) {
    const { model, ...rest } = next;
    next = { ...rest, order: ['anthropic'], models: { anthropic: model } };
  }
  if ('service' in next && !('order' in next)) {
    const { service, ...rest } = next;
    next = { ...rest, order: [service] };
  }
  return next;
};

const VisionSettingsSchema = z.object({
  /**
   * The services in the order to try them. One without a key is skipped, and
   * the next is asked when one fails. Each keeps its own key and its own model.
   */
  order: z.array(z.unknown()).catch([]).transform(completeOrder),
  models: z
    .object({
      anthropic: modelFor('anthropic'),
      openai: modelFor('openai'),
      google: modelFor('google'),
    })
    .catch({ anthropic: defaultModel('anthropic'), openai: defaultModel('openai'), google: defaultModel('google') }),
  maxChecksPerDay: z.number().int().min(1).max(20000).default(500),
});


/** Someone photos can be forwarded to. The number is digits only, country code first. */
export const FriendSchema = z.object({
  id: z.string().min(1).max(40),
  name: line(40),
  phone: z.string().regex(/^\d{8,15}$/, 'Use the full number with its country code, digits only.'),
});

export type Friend = z.infer<typeof FriendSchema>;

export const SettingsSchema = z.object({
  version: z.literal(1),
  /** 'practice' never sends. 'live' sends, and only after a click. */
  mode: z.enum(['practice', 'live']).default('practice'),
  groups: z.record(z.string(), GroupSettingsSchema).default({}),
  prompt: z
    .object({
      timeoutSec: z.number().int().min(15).max(600).default(120),
      sound: z.boolean().default(true),
    })
    .default({ timeoutSec: 120, sound: true }),
  vision: z.preprocess((value) => fromEarlier(value ?? {}), VisionSettingsSchema),
  limits: z
    .object({
      /** Claims sent close together are spaced out by at least this much. */
      minGapSec: z.number().int().min(1).max(60).default(2),
      maxClaimsPerDay: z.number().int().min(1).max(200).default(15),
    })
    .default({ minGapSec: 2, maxClaimsPerDay: 15 }),
  /** Items from one seller this close together are shown as one lot. */
  lotGapMin: z.number().int().min(1).max(120).default(10),
  /** The people a photo can be forwarded to. The same list for every linked account. */
  friends: z.array(FriendSchema).max(20).default([]),
  /** Light or dark, or whatever the computer is set to. */
  appearance: z.enum(APPEARANCES).default('system'),
});

/** The part that belongs to one linked account: its groups and whether its replies are really sent. */
export const AccountSettingsSchema = SettingsSchema.pick({ version: true, mode: true, groups: true });

/** The part that is the same for every account linked on this computer. */
export const SharedSettingsSchema = SettingsSchema.omit({ mode: true, groups: true });

export type GroupSettings = z.infer<typeof GroupSettingsSchema>;
export type Settings = z.infer<typeof SettingsSchema>;
export type AccountSettings = z.infer<typeof AccountSettingsSchema>;
export type SharedSettings = z.infer<typeof SharedSettingsSchema>;

export const defaultAccountSettings = (): AccountSettings => AccountSettingsSchema.parse({ version: 1 });
export const defaultSharedSettings = (): SharedSettings => SharedSettingsSchema.parse({ version: 1 });

/** The settings one account runs with: the shared ones plus its own. */
export const settingsFor = (shared: SharedSettings, account: AccountSettings): Settings => ({
  ...shared,
  mode: account.mode,
  groups: account.groups,
});

export const defaultSettings = (): Settings => SettingsSchema.parse({ version: 1 });

/** The model the first service in the order will use. */
export const chosenModel = (vision: Settings['vision']): string => vision.models[vision.order[0]!];

export const defaultGroupSettings = (name: string): GroupSettings => GroupSettingsSchema.parse({ name });

/** Words that go with a claim word without making it a sentence: "Sold 1 and 3". */
const FILLER = new Set(['and', 'n', 'no', 'num', 'number', 'all', 'both', 'pls', 'please']);

/**
 * True when `text` reads as a claim in this group, e.g. "Sold", "sold!!",
 * "SOLD pls", "Sold 1 3". A long sentence that merely contains the word does
 * not count.
 */
export function isClaimText(text: string, group: Pick<GroupSettings, 'claimWords' | 'claimText'>): boolean {
  const words = normalize(text).split(' ').filter(Boolean);
  const claimWords = new Set([...group.claimWords, group.claimText].map(normalize));
  if (claimWords.has(words.join(' '))) return true;
  const meaningful = words.filter((word) => !/^\d{1,2}$/.test(word) && !FILLER.has(word));
  if (meaningful.length === 0 || meaningful.length > 3) return false;
  return meaningful.some((word) => claimWords.has(word));
}
