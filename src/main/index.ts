import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, nativeImage, nativeTheme, protocol, safeStorage, screen, shell, type IpcMainInvokeEvent } from 'electron';
import QRCode from 'qrcode';
import { Classifier } from '../core/classifier.ts';
import { createDibs } from '../core/compose.ts';
import { DEMO_ACCOUNTS, demoImages, demoScenario, teachDemo, type DemoAccount } from '../core/demo.ts';
import { emptyProfile, normalize, ProfileSchema, type Profile } from '../core/interests.ts';
import { MockTransport } from '../core/mock-transport.ts';
import {
  AccountSettingsSchema,
  defaultAccountSettings,
  defaultGroupSettings,
  defaultSharedSettings,
  settingsFor,
  SharedSettingsSchema,
  type AccountSettings,
  type SharedSettings,
  chosenModel,
} from '../core/settings.ts';
import type { Transport } from '../core/transport.ts';
import type { AuditEntry, AuditLog, GroupInfo, ItemImage } from '../core/types.ts';
import { checkVisionKey, createVisionProvider } from '../core/vision/create.ts';
import { checkFailureText, keyCheckText } from '../core/vision/failure.ts';
import { isVisionService, VISION_CATALOGUE, VISION_SERVICES, type VisionService } from '../core/vision/models.ts';
import { VisionServiceError, type VisionProvider } from '../core/vision/provider.ts';
import { StubVisionProvider } from '../core/vision/stub.ts';
import {
  nextAsking,
  type AccountInfo,
  type AppState,
  type Asking,
  type KeyTestResult,
  type LinkingView,
  type SaveResult,
} from '../shared/api.ts';
import { itemName } from '../shared/naming.ts';
import { BaileysTransport } from '../whatsapp/baileys-transport.ts';
import { beginLink, openSocket } from '../whatsapp/connect.ts';

const env = process.env;
if (env['DIBS_USER_DATA']) app.setPath('userData', env['DIBS_USER_DATA']);
const PRACTICE_SPEED = Number(env['DIBS_PRACTICE_SPEED'] ?? 1) || 1;
const QUIET = env['DIBS_QUIET'] === '1';

protocol.registerSchemesAsPrivileged([
  { scheme: 'dibs-media', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// ---------------------------------------------------------------- storage

const dataDir = () => app.getPath('userData');

/** Reads a JSON file. A file that no longer validates is kept aside, not overwritten. */
function readJson<T>(path: string, parse: (raw: unknown) => T, fallback: () => T): T {
  if (!existsSync(path)) return fallback();
  try {
    return parse(JSON.parse(readFileSync(path, 'utf8')));
  } catch {
    renameSync(path, `${path}.unreadable-${Date.now()}`);
    return fallback();
  }
}

function writeJson(path: string, value: unknown): void {
  writeFileSync(`${path}.tmp`, JSON.stringify(value, null, 2));
  renameSync(`${path}.tmp`, path);
}

class FileAuditLog implements AuditLog {
  private readonly entries: AuditEntry[] = [];
  private readonly path: string;
  private closed = false;

  constructor(path: string) {
    this.path = path;
    if (!existsSync(path)) return;
    for (const line of readFileSync(path, 'utf8').split('\n').slice(-500)) {
      try {
        if (line) this.entries.push(JSON.parse(line) as AuditEntry);
      } catch {
        // A half-written last line after a crash is skipped.
      }
    }
  }

  /** Set once the engine exists, so each line can name the figure it is about. */
  nameOf: (itemId: string) => string | undefined = () => undefined;

  append(entry: AuditEntry): void {
    const subject = this.nameOf(entry.itemId);
    const named = subject ? { ...entry, subject } : entry;
    this.entries.push(named);
    if (!this.closed) appendFileSync(this.path, `${JSON.stringify(named)}\n`);
  }

  /** Stops writing to disk. For an account that is being removed along with its files. */
  close(): void {
    this.closed = true;
  }

  recent(limit: number): AuditEntry[] {
    return this.entries.slice(-limit).reverse();
  }
}

/** Photos for the items on screen, served to the windows by id. */
class MemoryMedia {
  private readonly images = new Map<string, ItemImage>();

  put(image: ItemImage): string {
    const id = createHash('sha256').update(image.bytes).digest('hex').slice(0, 32);
    this.images.delete(id);
    this.images.set(id, image);
    if (this.images.size > 800) this.images.delete(this.images.keys().next().value as string);
    return id;
  }

  get(id: string): ItemImage | undefined {
    return this.images.get(id);
  }
}

// ---------------------------------------------------------------- accounts

/**
 * What you collect, the API key and the general settings belong to this
 * computer and are there before any account is. WhatsApp accounts are linked
 * next to them, any number, and each keeps its own groups, mode and activity
 * in its own folder. Each can be listening or not, on its own.
 */
const profileFile = () => join(dataDir(), 'interests.json');
const settingsFile = () => join(dataDir(), 'settings.json');
/** One encrypted key per service. Claude's keeps the name it had when it was the only one. */
const keyFile = (service: VisionService) => join(dataDir(), service === 'anthropic' ? 'vision-key.bin' : `vision-key-${service}.bin`);
const readKey = async (service: VisionService): Promise<string> => (await safeStorage.decryptStringAsync(readFileSync(keyFile(service)))).result;
const registryFile = () => join(dataDir(), 'accounts.json');
const accountDir = (id: string) => join(dataDir(), 'accounts', id);

const PRACTICE_ACCOUNTS: AccountInfo[] = DEMO_ACCOUNTS.map(({ id, name }) => ({ id, name, kind: 'practice' }));
const SWITCHED_OFF = 'Listening was switched off.';

interface Session {
  account: AccountInfo;
  listening: boolean;
  settingsFile: string;
  settings: AccountSettings;
  groups: GroupInfo[];
  media: MemoryMedia;
  audit: FileAuditLog;
  transport: Transport;
  /** Whether "live" can be chosen for this account at all. */
  canSend: boolean;
  /** Only on practice accounts: the made-up group and who plays in it. */
  practice: { transport: MockTransport; demo: DemoAccount } | null;
  /** Only on WhatsApp accounts. */
  whatsapp: BaileysTransport | null;
  dibs: ReturnType<typeof createDibs>;
  practiceRunning: boolean;
  problem: string | null;
  ticker: ReturnType<typeof setInterval>;
}

/** Linked accounts, in the order they were linked. That is the order of the tabs. */
const sessions = new Map<string, Session>();
const opening = new Set<string>();
let shared: SharedSettings = defaultSharedSettings();
let profile: Profile = emptyProfile();
let mainWindow: BrowserWindow | null = null;
let promptWindow: BrowserWindow | null = null;
let practiceRuns = 0;
let broadcastTimer: ReturnType<typeof setTimeout> | null = null;
let holdPromptUntil = 0;
let started = false;

/** Lets live mode post to the made-up practice group. For tests. */
const PRACTICE_SENDING = env['DIBS_ALLOW_LIVE_PRACTICE'] === '1';
/**
 * Whether a linked WhatsApp account may post at all. Off unless the app is
 * started with DIBS_WHATSAPP_SEND=1: until then a real account only reads.
 */
const WHATSAPP_SENDING = env['DIBS_WHATSAPP_SEND'] === '1';

/**
 * Practice accounts recognise the demo photos from labels, without calling
 * anything. They share one classifier, so the daily limit counts once.
 */
const practiceImages = demoImages();
let practiceVision: { provider: StubVisionProvider; classifier: Classifier } | null = null;
function practice(): NonNullable<typeof practiceVision> {
  if (!practiceVision) {
    const provider = new StubVisionProvider({ delayMs: 700 / PRACTICE_SPEED });
    teachDemo(provider, practiceImages);
    practiceVision = { provider, classifier: new Classifier({ provider, maxChecksPerDay: () => shared.vision.maxChecksPerDay }) };
  }
  return practiceVision;
}

/**
 * WhatsApp accounts have their photos looked at by the service chosen in
 * Settings, with the key saved for it. One classifier for all of them, so the
 * daily limit and the cache are shared.
 */
let service: { id: string; provider: VisionProvider } | null = null;
let whatsappVision: { provider: VisionProvider; classifier: Classifier } | null = null;

const serviceId = () => `${shared.vision.service}:${chosenModel(shared.vision)}`;

async function serviceProvider(): Promise<VisionProvider> {
  const id = serviceId();
  if (service?.id === id) return service.provider;
  const chosen = shared.vision.service;
  if (!existsSync(keyFile(chosen))) throw new Error(`no ${VISION_CATALOGUE[chosen].name} API key is saved. Add one in Settings.`);
  const provider = createVisionProvider({ service: chosen, model: chosenModel(shared.vision), apiKey: await readKey(chosen) });
  service = { id, provider };
  return provider;
}

function realVision(): NonNullable<typeof whatsappVision> {
  if (!whatsappVision) {
    const provider: VisionProvider = {
      get id() {
        return serviceId();
      },
      async classify(request) {
        const chosen = shared.vision.service;
        const model = chosenModel(shared.vision);
        try {
          return await (await serviceProvider()).classify(request);
        } catch (error) {
          // Said in words that fit after "Could not check this photo:".
          if (error instanceof VisionServiceError) throw new Error(checkFailureText(error, chosen, model));
          throw error instanceof Error ? error : new Error(String(error));
        }
      },
    };
    whatsappVision = { provider, classifier: new Classifier({ provider, maxChecksPerDay: () => shared.vision.maxChecksPerDay }) };
  }
  return whatsappVision;
}

interface LinkedEntry {
  id: string;
  listening: boolean;
  kind: 'practice' | 'whatsapp';
  name?: string;
  phone?: string;
}

const SAFE_ID = /^[a-z0-9-]{1,40}$/;

/** Which accounts are linked and whether each is listening. Kept between launches. */
function readRegistry(): LinkedEntry[] {
  return readJson(
    registryFile(),
    (raw): LinkedEntry[] => {
      const file = raw as { version?: unknown; current?: unknown; accounts?: unknown };
      // An earlier build opened one account at a time and remembered only which.
      if (file.version === 1) return typeof file.current === 'string' ? [{ id: file.current, listening: true, kind: 'practice' }] : [];
      if (file.version !== 2 || !Array.isArray(file.accounts)) throw new Error('Not an account list.');
      return file.accounts
        .map((entry: Record<string, unknown>): LinkedEntry => ({
          id: String(entry['id']),
          listening: entry['listening'] !== false,
          kind: entry['kind'] === 'whatsapp' ? 'whatsapp' : 'practice',
          name: typeof entry['name'] === 'string' ? entry['name'] : undefined,
          phone: typeof entry['phone'] === 'string' ? entry['phone'] : undefined,
        }))
        .filter((entry) => SAFE_ID.test(entry.id));
    },
    () => [],
  );
}

function saveRegistry(): void {
  const accounts = [...sessions.values()].map(({ account, listening }) =>
    account.kind === 'whatsapp'
      ? { id: account.id, listening, kind: account.kind, name: account.name, phone: account.phone }
      : { id: account.id, listening },
  );
  writeJson(registryFile(), { version: 2, accounts });
}

const UNLINKED = 'This account was removed from your phone’s linked devices. Remove it here and link it again.';

async function openSession(account: AccountInfo, listening: boolean): Promise<void> {
  if (sessions.has(account.id) || opening.has(account.id)) return;
  const demo = DEMO_ACCOUNTS.find((candidate) => candidate.id === account.id);
  if (account.kind === 'practice' && !demo) throw new Error('That account cannot be linked in this build.');
  opening.add(account.id);

  try {
    const dir = accountDir(account.id);
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'settings.json');
    const settings = readJson(file, (raw) => AccountSettingsSchema.parse(raw), defaultAccountSettings);
    const canSend = account.kind === 'practice' ? PRACTICE_SENDING : WHATSAPP_SENDING;
    if (!canSend) settings.mode = 'practice';
    const media = new MemoryMedia();
    const audit = new FileAuditLog(join(dir, 'activity.jsonl'));

    const mock = demo ? new MockTransport({ groups: demo.groups }) : null;
    const whatsapp = mock
      ? null
      : new BaileysTransport({
          open: () => openSocket(join(dir, 'auth')),
          // Nothing is read from a group, and no photo leaves it, until it is switched on.
          wants: (groupId) => opened.settings.groups[groupId]?.watching === true,
          sending: WHATSAPP_SENDING,
          onGroups: (groups) => adoptGroups(opened, groups),
          onLoggedOut: () => {
            opened.problem = UNLINKED;
            scheduleBroadcast();
          },
        });
    const transport: Transport = mock ?? whatsapp!;
    const { provider, classifier } = mock ? practice() : realVision();

    const opened: Session = {
      account,
      listening,
      settingsFile: file,
      settings,
      groups: [],
      media,
      audit,
      transport,
      canSend,
      practice: mock && demo ? { transport: mock, demo } : null,
      whatsapp,
      practiceRunning: false,
      problem: null,
      dibs: createDibs({
        transport,
        vision: provider,
        classifier,
        media,
        audit,
        settings: () => settingsFor(shared, opened.settings),
        profile: () => profile,
        onChange: scheduleBroadcast,
        onPrompt: () => {
          if (shared.prompt.sound && !QUIET) shell.beep();
        },
      }),
      ticker: setInterval(() => opened.dibs.engine.tick(), 1000),
    };
    audit.nameOf = (itemId) => {
      const item = opened.dibs.engine.snapshot().items.find((candidate) => candidate.id === itemId);
      return item ? itemName(item) : undefined;
    };

    sessions.set(account.id, opened);
    if (listening) await opened.dibs.engine.start();
    // A practice account knows its groups at once. A WhatsApp account reports them when it connects.
    if (mock) adoptGroups(opened, await mock.listGroups());
    else adoptGroups(opened, Object.entries(settings.groups).map(([id, group]) => ({ id, name: group.name })));
  } finally {
    opening.delete(account.id);
  }
}

/** Takes the account's list of groups and gives any new one its default settings. */
function adoptGroups(target: Session, groups: GroupInfo[]): void {
  target.groups = groups;
  let changed = false;
  for (const group of groups) {
    const known = target.settings.groups[group.id];
    if (known) {
      if (known.name !== group.name) {
        known.name = group.name;
        changed = true;
      }
      continue;
    }
    // Practice groups start watched so there is something to see. Real groups start off:
    // most of a person's groups are not sales, and their photos are nobody else's business.
    target.settings.groups[group.id] = { ...defaultGroupSettings(group.name), watching: target.account.kind === 'practice' };
    changed = true;
  }
  if (changed) writeJson(target.settingsFile, target.settings);
  scheduleBroadcast();
}

/** Stops reading the account's groups and closes anything it was asking. The feed stays. */
async function stopListening(target: Session): Promise<void> {
  target.practice?.transport.cancel();
  target.practiceRunning = false;
  await target.dibs.engine.stop();
  target.dibs.engine.closePrompts(SWITCHED_OFF);
}

// ---------------------------------------------------------------- linking WhatsApp

interface LinkAttempt {
  id: string;
  dir: string;
  cancel: (() => Promise<void>) | null;
  view: LinkingView;
}

let linking: LinkAttempt | null = null;

/** Ends the current attempt, if any, and removes what it left on disk unless it became an account. */
async function dropLink(): Promise<void> {
  const attempt = linking;
  if (!attempt) return;
  linking = null;
  await attempt.cancel?.().catch(() => {});
  if (!sessions.has(attempt.id)) rmSync(attempt.dir, { recursive: true, force: true });
  scheduleBroadcast();
}

async function startLink(): Promise<void> {
  if (linking && (linking.view.status === 'starting' || linking.view.status === 'code' || linking.view.status === 'finishing')) return;
  await dropLink();

  const id = `wa-${randomBytes(5).toString('hex')}`;
  const dir = accountDir(id);
  const authDir = join(dir, 'auth');
  mkdirSync(authDir, { recursive: true, mode: 0o700 });
  const attempt: LinkAttempt = { id, dir, cancel: null, view: { status: 'starting' } };
  linking = attempt;
  scheduleBroadcast();

  const show = (view: LinkingView) => {
    if (linking !== attempt) return;
    attempt.view = view;
    scheduleBroadcast();
  };

  try {
    const handle = await beginLink(authDir, {
      onCode: (code) => {
        const { modules } = QRCode.create(code, { errorCorrectionLevel: 'L' });
        show({ status: 'code', size: modules.size, cells: Array.from(modules.data, (bit) => (bit ? '1' : '0')).join('') });
      },
      onLinked: (user) => {
        if (linking !== attempt) return false;
        if ([...sessions.values()].some((session) => session.account.phone === user.phone)) {
          show({ status: 'failed', error: 'That WhatsApp account is already linked here.' });
          return false;
        }
        show({ status: 'finishing' });
        return true;
      },
      onReady: async (user) => {
        if (linking !== attempt) return;
        await openSession({ id, kind: 'whatsapp', name: user.name ?? `+${user.phone}`, phone: user.phone }, true);
        saveRegistry();
        show({ status: 'done', accountId: id });
      },
      onFailed: (reason) => show({ status: 'failed', error: reason }),
    });
    attempt.cancel = handle.cancel;
    if (linking !== attempt) await handle.cancel();
  } catch {
    show({ status: 'failed', error: 'Linking could not be started. Try again.' });
  }
}

/** Folders left by a link that never finished, for example because the app was closed mid-scan. */
function sweepUnfinishedLinks(known: Set<string>): void {
  const root = join(dataDir(), 'accounts');
  if (!existsSync(root)) return;
  for (const name of readdirSync(root)) {
    if (name.startsWith('wa-') && !known.has(name)) rmSync(join(root, name), { recursive: true, force: true });
  }
}

function state(): AppState {
  const practised = practiceVision?.classifier.stats;
  const real = whatsappVision?.classifier.stats;
  return {
    platform: process.platform,
    whatsappReady: true,
    practiceAccounts: PRACTICE_ACCOUNTS.filter((account) => !sessions.has(account.id)),
    accounts: [...sessions.values()].map((session) => ({
      account: session.account,
      listening: session.listening,
      feed: session.dibs.engine.snapshot(),
      settings: session.settings,
      groups: session.groups,
      activity: session.audit.recent(200),
      liveAvailable: session.canSend,
      practiceRunning: session.practiceRunning,
      problem: session.problem,
    })),
    linking: linking?.view ?? null,
    profile,
    settings: shared,
    vision: {
      keys: Object.fromEntries(VISION_SERVICES.map((id) => [id, existsSync(keyFile(id))])) as Record<VisionService, boolean>,
      checksToday: (practised?.checksToday ?? 0) + (real?.checksToday ?? 0),
      spentUsd: real?.spentUsd ?? 0,
    },
  };
}

function broadcast(): void {
  broadcastTimer = null;
  const snapshot = state();
  for (const window of [mainWindow, promptWindow]) {
    if (window && !window.isDestroyed()) window.webContents.send('state', snapshot);
  }
  syncPromptWindow(snapshot);
}

function scheduleBroadcast(): void {
  broadcastTimer ??= setTimeout(broadcast, 30);
}

/** A linked account, by id. Ids from the windows are only ever looked up here. */
function linked(accountId: unknown): Session {
  const session = sessions.get(String(accountId));
  if (!session) throw new Error('That account is not linked.');
  return session;
}

async function start(): Promise<void> {
  started = true;
  mkdirSync(dataDir(), { recursive: true });
  shared = readJson(settingsFile(), (raw) => SharedSettingsSchema.parse(raw), defaultSharedSettings);
  applyAppearance();
  profile = readJson(profileFile(), (raw) => ProfileSchema.parse(raw), emptyProfile);

  // Only our own two windows may call in, and they cannot navigate elsewhere.
  const handle = <Args extends unknown[], Result>(channel: string, fn: (...args: Args) => Result | Promise<Result>) => {
    ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window || (window !== mainWindow && window !== promptWindow)) throw new Error('Unknown caller.');
      return fn(...(args as Args));
    });
  };

  handle('state:get', () => state());

  handle('account:link', async (accountId: string): Promise<SaveResult> => {
    const account = PRACTICE_ACCOUNTS.find((candidate) => candidate.id === String(accountId));
    if (!account) return { ok: false, error: 'That account is not available.' };
    await openSession(account, true);
    saveRegistry();
    scheduleBroadcast();
    return { ok: true };
  });

  handle('link:start', () => startLink());
  handle('link:cancel', () => dropLink());

  handle('account:remove', async (accountId: string) => {
    const target = linked(accountId);
    sessions.delete(target.account.id);
    clearInterval(target.ticker);
    target.audit.close();
    // Take the device off the phone's list too, where WhatsApp can be reached. Not worth hanging on.
    if (target.whatsapp) await Promise.race([target.whatsapp.unlink(), new Promise((resolve) => setTimeout(resolve, 4000))]);
    await stopListening(target);
    // Its group settings and activity go with it. The collection and key are not the account's.
    rmSync(accountDir(target.account.id), { recursive: true, force: true });
    saveRegistry();
    scheduleBroadcast();
  });

  handle('account:listen', async (accountId: string, listening: boolean) => {
    const target = linked(accountId);
    const on = listening === true;
    if (target.listening === on) return;
    target.listening = on;
    if (on) await target.dibs.engine.start();
    else await stopListening(target);
    saveRegistry();
    scheduleBroadcast();
  });

  handle('account:reconnect', async (accountId: string) => {
    const target = linked(accountId);
    if (!target.listening) return;
    target.practice?.transport.cancel();
    target.practiceRunning = false;
    await target.dibs.engine.stop();
    await target.dibs.engine.start();
    scheduleBroadcast();
  });

  handle('account:save-settings', (accountId: string, next: unknown): SaveResult => {
    const target = linked(accountId);
    const parsed = AccountSettingsSchema.safeParse(next);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'That could not be saved.' };
    target.settings = parsed.data;
    if (!target.canSend) target.settings.mode = 'practice';
    writeJson(target.settingsFile, target.settings);
    scheduleBroadcast();
    return { ok: true };
  });

  // The two answers a person can give to a prompt. Nothing else reaches the send path.
  handle('prompt:approve', async (accountId: string, promptId: string, text: string) => {
    const outcome = await linked(accountId).dibs.userApproves(String(promptId), String(text));
    const fixable = outcome.kind === 'refused' && (outcome.reason === 'no-text' || outcome.reason === 'text-too-long');
    if ((outcome.kind === 'refused' && !fixable) || outcome.kind === 'failed') {
      // Keep the card up long enough to read why nothing was sent.
      holdPromptUntil = Date.now() + 6000;
      setTimeout(scheduleBroadcast, 6100);
    }
    scheduleBroadcast();
    return outcome;
  });
  handle('prompt:decline', (accountId: string, promptId: string) => {
    linked(accountId).dibs.userDeclines(String(promptId));
    scheduleBroadcast();
  });
  handle('prompt:ask', (accountId: string, itemId: string): SaveResult => {
    const result = linked(accountId).dibs.userAsks(String(itemId));
    scheduleBroadcast();
    return result;
  });

  handle('profile:save', (next: unknown): SaveResult => {
    const parsed = ProfileSchema.safeParse(next);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'That could not be saved.' };
    profile = parsed.data;
    writeJson(profileFile(), profile);
    scheduleBroadcast();
    return { ok: true };
  });

  handle('settings:save', (next: unknown): SaveResult => {
    const parsed = SharedSettingsSchema.safeParse(next);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? 'That could not be saved.' };
    shared = parsed.data;
    writeJson(settingsFile(), shared);
    applyAppearance();
    scheduleBroadcast();
    return { ok: true };
  });

  handle('practice:run', async (accountId: string) => {
    const target = linked(accountId);
    const { practice: stage } = target;
    if (!stage || target.practiceRunning || !target.listening) return;
    target.practiceRunning = true;
    practiceRuns += 1;
    scheduleBroadcast();
    await stage.transport.play(demoScenario(Date.now() * 10 + practiceRuns, stage.demo.groups), practiceImages, PRACTICE_SPEED);
    target.practiceRunning = false;
    scheduleBroadcast();
  });

  handle('feed:clear', (accountId: string) => linked(accountId).dibs.engine.clear());

  handle('key:set', async (chosen: VisionService, key: string): Promise<SaveResult> => {
    if (!isVisionService(chosen)) return { ok: false, error: 'Unknown service.' };
    const trimmed = String(key).trim();
    if (!trimmed) return { ok: false, error: 'Paste a key first.' };
    if (!(await safeStorage.isAsyncEncryptionAvailable())) {
      return { ok: false, error: 'This computer has no secure storage available, so the key was not saved.' };
    }
    writeFileSync(keyFile(chosen), await safeStorage.encryptStringAsync(trimmed), { mode: 0o600 });
    service = null;
    scheduleBroadcast();
    return { ok: true };
  });

  handle('key:clear', (chosen: VisionService) => {
    if (!isVisionService(chosen)) return;
    rmSync(keyFile(chosen), { force: true });
    service = null;
    scheduleBroadcast();
  });

  handle('key:test', async (chosen: VisionService): Promise<KeyTestResult> => {
    if (!isVisionService(chosen)) return { ok: false, error: 'Unknown service.' };
    if (!existsSync(keyFile(chosen))) return { ok: false, error: 'No key is saved yet.' };
    const model = shared.vision.models[chosen];
    let apiKey: string;
    try {
      apiKey = await readKey(chosen);
    } catch {
      return { ok: false, error: 'The saved key could not be read. Save it again.' };
    }
    try {
      await checkVisionKey({ service: chosen, model, apiKey });
      return { ok: true, model };
    } catch (error) {
      if (error instanceof VisionServiceError) return { ok: false, error: keyCheckText(error, chosen, model) };
      return { ok: false, error: 'The key could not be checked.' };
    }
  });

  handle('profile:export', async (): Promise<SaveResult | null> => {
    const result = await dialog.showSaveDialog({
      title: 'Share what you collect',
      defaultPath: 'my-collection.dibs.json',
      filters: [{ name: 'Dibs collection', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return null;
    writeFileSync(result.filePath, JSON.stringify({ app: 'dibs', kind: 'collection', profile }, null, 2));
    return { ok: true };
  });

  handle('profile:import', async (): Promise<SaveResult | null> => {
    const result = await dialog.showOpenDialog({
      title: 'Add a shared collection',
      filters: [{ name: 'Dibs collection', extensions: ['json'] }],
      properties: ['openFile'],
    });
    const path = result.filePaths[0];
    if (result.canceled || !path) return null;
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8')) as { profile?: unknown };
      const incoming = ProfileSchema.parse(raw.profile ?? raw);
      // Adds what is new and leaves the person's own entries as they are.
      const have = new Set(profile.interests.map((interest) => interest.id));
      const lookalikes = new Set(profile.lookalikes.map(normalize));
      profile = ProfileSchema.parse({
        ...profile,
        interests: [...profile.interests, ...incoming.interests.filter((interest) => !have.has(interest.id))],
        lookalikes: [...profile.lookalikes, ...incoming.lookalikes.filter((label) => !lookalikes.has(normalize(label)))],
      });
      writeJson(profileFile(), profile);
      scheduleBroadcast();
      return { ok: true };
    } catch {
      return { ok: false, error: 'That file is not a Dibs collection.' };
    }
  });

  handle('window:show-main', () => showMainWindow());

  // A photo is served only while an account that received it is still linked.
  protocol.handle('dibs-media', (request) => {
    const id = new URL(request.url).pathname.slice(1);
    let image: ItemImage | undefined;
    for (const session of sessions.values()) {
      image = session.media.get(id);
      if (image) break;
    }
    if (!image) return new Response('Not found', { status: 404 });
    return new Response(Buffer.from(image.bytes), {
      headers: { 'content-type': image.mime, 'cache-control': 'max-age=31536000, immutable' },
    });
  });

  // Accounts stay linked between launches, each listening or not as it was left.
  const registry = readRegistry();
  sweepUnfinishedLinks(new Set(registry.map((entry) => entry.id)));
  for (const entry of registry) {
    const account: AccountInfo | undefined =
      entry.kind === 'whatsapp'
        ? { id: entry.id, kind: 'whatsapp', name: entry.name ?? (entry.phone ? `+${entry.phone}` : 'WhatsApp account'), phone: entry.phone }
        : PRACTICE_ACCOUNTS.find((candidate) => candidate.id === entry.id);
    // One account that will not open must not keep the others, or the app, from starting.
    if (account) await openSession(account, entry.listening).catch(() => {});
  }

  createPromptWindow();
  showMainWindow();
}

// ---------------------------------------------------------------- windows

const preload = join(import.meta.dirname, '../preload/index.cjs');

function load(window: BrowserWindow, page: 'index' | 'prompt'): void {
  const devServer = env['ELECTRON_RENDERER_URL'];
  if (devServer) void window.loadURL(`${devServer}/${page}.html`);
  else void window.loadFile(join(import.meta.dirname, `../renderer/${page}.html`));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

const backgroundColor = () => (nativeTheme.shouldUseDarkColors ? '#12181d' : '#e9edee');

/** Light, dark or the computer's own setting. The pages follow it through prefers-color-scheme. */
function applyAppearance(): void {
  nativeTheme.themeSource = shared.appearance;
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.setBackgroundColor(backgroundColor());
  }
}

function showMainWindow(): void {
  if (!started) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    return;
  }
  mainWindow = new BrowserWindow({
    width: 1120,
    height: 740,
    minWidth: 880,
    minHeight: 560,
    show: false,
    title: 'Dibs',
    backgroundColor: backgroundColor(),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  mainWindow.once('ready-to-show', () => mainWindow?.show());
  mainWindow.on('closed', () => {
    mainWindow = null;
    // On Windows and Linux, closing the main window ends the app.
    if (process.platform !== 'darwin') app.quit();
  });
  load(mainWindow, 'index');
}

const PROMPT_SIZE = { width: 360, height: 608 };
/** Height the card gives the photo: square by default, taller for a phone photo, shorter for a wide one. */
const PHOTO_HEIGHT = { min: 270, square: 360, max: 480 };
const photoHeights = new Map<string, number>();

function photoHeight(asking: Asking): number {
  const { imageId } = asking.item;
  const known = photoHeights.get(imageId);
  if (known !== undefined) return known;
  const image = sessions.get(asking.account.account.id)?.media.get(imageId);
  if (!image) return PHOTO_HEIGHT.square;
  const { width, height } = nativeImage.createFromBuffer(Buffer.from(image.bytes)).getSize();
  const fitted = width > 0 && height > 0 ? Math.round((PROMPT_SIZE.width * height) / width) : PHOTO_HEIGHT.square;
  const result = Math.min(PHOTO_HEIGHT.max, Math.max(PHOTO_HEIGHT.min, fitted));
  if (photoHeights.size > 200) photoHeights.clear();
  photoHeights.set(imageId, result);
  return result;
}

/**
 * The card is as tall as its photo needs, and grows to list the figures when a
 * photo holds several and to name the account when there is a choice.
 */
function promptHeight(snapshot: AppState, asking: Asking): number {
  const figures = asking.item.figures.length;
  const list = figures > 1 ? 8 + Math.min(figures, 5) * 29 : 0;
  const rest = PROMPT_SIZE.height - PHOTO_HEIGHT.square;
  return rest + photoHeight(asking) + list + (snapshot.accounts.length > 1 ? 22 : 0);
}

function createPromptWindow(): void {
  promptWindow = new BrowserWindow({
    ...PROMPT_SIZE,
    show: false,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    title: 'Dibs prompt',
    backgroundColor: backgroundColor(),
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  promptWindow.setAlwaysOnTop(true, 'floating');
  promptWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  // The card is hidden, never closed, so the next prompt appears at once.
  promptWindow.on('close', (event) => {
    if (!quitting) {
      event.preventDefault();
      promptWindow?.hide();
    }
  });
  load(promptWindow, 'prompt');
}

function syncPromptWindow(snapshot: AppState): void {
  if (!promptWindow || promptWindow.isDestroyed()) return;
  const asking = nextAsking(snapshot);
  if (!asking) {
    if (promptWindow.isVisible() && Date.now() >= holdPromptUntil) promptWindow.hide();
    return;
  }
  // Kept in the bottom-right corner, growing upwards.
  const area = screen.getPrimaryDisplay().workArea;
  const height = Math.min(promptHeight(snapshot, asking), area.height - 40);
  const bounds = {
    x: area.x + area.width - PROMPT_SIZE.width - 20,
    y: area.y + area.height - height - 20,
    width: PROMPT_SIZE.width,
    height,
  };
  const current = promptWindow.getBounds();
  if (current.height !== height || !promptWindow.isVisible()) promptWindow.setBounds(bounds);
  // Shown without taking focus, so it never swallows what the person is typing.
  if (!promptWindow.isVisible()) promptWindow.showInactive();
}

// ---------------------------------------------------------------- lifecycle

let quitting = false;
app.on('before-quit', () => {
  quitting = true;
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());
  app.on('activate', () => showMainWindow());
  void app.whenReady().then(() => start());
}
