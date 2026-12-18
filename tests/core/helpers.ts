import { createHash } from 'node:crypto';
import type { Classifier } from '../../src/core/classifier.ts';
import { createDibs, type Dibs } from '../../src/core/compose.ts';
import { DEMO_GROUPS, demoImages, teachDemo } from '../../src/core/demo.ts';
import { addStarterPack, emptyProfile, STARTER_PACKS, type Profile } from '../../src/core/interests.ts';
import { MockTransport, type ScenarioStep } from '../../src/core/mock-transport.ts';
import { defaultGroupSettings, defaultSettings, type Settings } from '../../src/core/settings.ts';
import { MemoryAuditLog, type ItemImage, type ItemView } from '../../src/core/types.ts';
import { StubVisionProvider } from '../../src/core/vision/stub.ts';

export const BAZAAR = DEMO_GROUPS[0]!.id;
export const MARKET = DEMO_GROUPS[1]!.id;
export const START = Date.UTC(2026, 11, 17, 12, 0, 0);

export const jrpgProfile = (): Profile => addStarterPack(emptyProfile(), STARTER_PACKS[0]!);

export interface Harness {
  dibs: Dibs;
  transport: MockTransport;
  vision: StubVisionProvider;
  audit: MemoryAuditLog;
  images: Map<string, ItemImage>;
  settings: Settings;
  profile: Profile;
  clock: { now: number };
  /** Called instead of really waiting between claims. */
  onSleep: { fn: (ms: number) => void };
  post(key: string, extra?: Partial<Extract<ScenarioStep, { type: 'item' }>>): Promise<ItemView>;
  item(key: string): ItemView;
  promptFor(key: string): string;
}

export function harness(options: { mode?: Settings['mode']; profile?: Profile; classifier?: Classifier } = {}): Harness {
  const clock = { now: START };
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
