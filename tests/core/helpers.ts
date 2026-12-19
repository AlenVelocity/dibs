import { createHash } from 'node:crypto';
import type { Classifier } from '../../src/core/classifier.ts';
import { createDibs, type Dibs } from '../../src/core/compose.ts';
import { DEMO_GROUPS, demoImages, teachDemo } from '../../src/core/demo.ts';
import { addStarterPack, emptyProfile, STARTER_PACKS, type Profile } from '../../src/core/interests.ts';
import { MockTransport, type ScenarioStep } from '../../src/core/mock-transport.ts';
import { defaultGroupSettings, defaultSettings, type Settings } from '../../src/core/settings.ts';
import { SpendLedger, type SpendFile } from '../../src/core/spend.ts';
import { MemoryAuditLog, type ItemImage, type ItemView } from '../../src/core/types.ts';
import { StubVisionProvider } from '../../src/core/vision/stub.ts';

export const BAZAAR = DEMO_GROUPS[0]!.id;
export const MARKET = DEMO_GROUPS[1]!.id;
export const START = Date.UTC(2026, 11, 17, 12, 0, 0);

export const jrpgProfile = (): Profile => addStarterPack(emptyProfile(), STARTER_PACKS[0]!);

/** Switches replying by itself on, with a limit for the day. A price beside a series is still needed. */
export const replying = (profile: Profile, dayLimit = 5000): Profile => Object.assign(profile, { budgetsOn: true, dayLimit });

export interface Harness {
  dibs: Dibs;
  transport: MockTransport;
  vision: StubVisionProvider;
  audit: MemoryAuditLog;
  images: Map<string, ItemImage>;
  settings: Settings;
  profile: Profile;
  clock: { now: number };
  /** What Dibs has spent by itself, and the file it would be kept in. */
  spend: SpendLedger;
  spendFile: { saved: SpendFile | null };
  /** The times of posted replies, as they would be kept on disk. */
  sentTimes: { saved: number[] };
  /** Called instead of really waiting between claims. */
  onSleep: { fn: (ms: number) => void };
  post(key: string, extra?: Partial<Extract<ScenarioStep, { type: 'item' }>>): Promise<ItemView>;
  item(key: string): ItemView;
  promptFor(key: string): string;
}

export function harness(
  options: { mode?: Settings['mode']; profile?: Profile; classifier?: Classifier; clock?: { now: number }; spendFile?: { saved: SpendFile | null }; sentTimes?: { saved: number[] } } = {},
): Harness {
  const clock = options.clock ?? { now: START };
  const now = () => clock.now;
  const settings = defaultSettings();
  settings.mode = options.mode ?? 'live';
  for (const group of DEMO_GROUPS) settings.groups[group.id] = { ...defaultGroupSettings(group.name), watching: true };
  const profile = options.profile ?? jrpgProfile();

  const images = demoImages();
  const vision = new StubVisionProvider();
  teachDemo(vision, images);

  const transport = new MockTransport({ groups: DEMO_GROUPS, now });
  const audit = new MemoryAuditLog();
  const spendFile = options.spendFile ?? { saved: null };
  const sentTimes = options.sentTimes ?? { saved: [] };
  const spend = new SpendLedger({ now, load: () => spendFile.saved, save: (file) => void (spendFile.saved = file) });
  const onSleep = { fn: (_ms: number) => {} };
  const dibs = createDibs({
    transport,
    vision,
    classifier: options.classifier,
    audit,
    // A photo's id is 32 hex characters, the way the app names its file.
    media: { put: (image) => createHash('sha256').update(image.bytes).digest('hex').slice(0, 32) },
    settings: () => settings,
    profile: () => profile,
    spend,
    sentTimes: { load: () => sentTimes.saved, save: (times) => void (sentTimes.saved = times) },
    now,
    sleep: async (ms) => {
      onSleep.fn(ms);
      clock.now += ms;
    },
  });

  // Subscribes synchronously; the mock connection opens at once.
  void dibs.engine.start();

  const messageId = (key: string) => `m-${key}`;
  const item = (key: string): ItemView => {
    const found = dibs.engine.snapshot().items.find((candidate) => candidate.ref.messageId === messageId(key));
    if (!found) throw new Error(`No item for ${key}`);
    return found;
  };

  return {
    dibs,
    transport,
    vision,
    audit,
    images,
    settings,
    profile,
    clock,
    spend,
    spendFile,
    sentTimes,
    onSleep,
    item,
    async post(key, extra = {}) {
      transport.step(
        { atMs: 0, type: 'item', groupId: BAZAAR, messageId: messageId(key), senderId: 'seller-mina', image: key, ...extra },
        images,
      );
      await dibs.engine.settled();
      return item(key);
    },
    promptFor(key) {
      const prompt = dibs.engine.snapshot().prompts.find((candidate) => candidate.itemId === item(key).id);
      if (!prompt) throw new Error(`No open prompt for ${key}`);
      return prompt.id;
    },
  };
}
