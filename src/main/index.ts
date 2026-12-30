import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, protocol, safeStorage, screen, shell, type IpcMainInvokeEvent } from 'electron';
import QRCode from 'qrcode';
import { money } from '../core/budget.ts';
import { Classifier } from '../core/classifier.ts';
import { createDibs } from '../core/compose.ts';
import { packFeed, readFeed } from '../core/feed-file.ts';
import { DEMO_ACCOUNTS, DEMO_CONTACTS, demoImages, demoPicture, demoScenario, teachDemo, type DemoAccount } from '../core/demo.ts';
import { addShared, emptyProfile, findKnownSeries, previewShared, ProfileSchema, withoutBudgets, type Profile } from '../core/interests.ts';
import { MockTransport } from '../core/mock-transport.ts';
import { addContacts, emptyPeople, everyone, MAX_PICKED, noteRecent, PeopleFileSchema, recentPeople, type PeopleFile, type Person } from '../core/people.ts';
import { PictureIndexSchema, pictureKey, PictureStore, type PictureIndex, type PictureKind } from '../core/pictures.ts';
import {
  AccountSettingsSchema,
  defaultAccountSettings,
  defaultGroupSettings,
  defaultSharedSettings,
  settingsFor,
  SharedSettingsSchema,
  type AccountSettings,
  type SharedSettings,
} from '../core/settings.ts';
import { localDay, SpendFileSchema, SpendLedger } from '../core/spend.ts';
import type { Transport } from '../core/transport.ts';
import type { AuditEntry, AuditLog, ClaimOutcome, ForwardOutcome, GroupInfo, ItemImage, ItemView } from '../core/types.ts';
import { AllFailedError, ChainVisionProvider, NoServiceError, type ChainLink } from '../core/vision/chain.ts';
import { checkVisionKey, createVisionProvider } from '../core/vision/create.ts';
import { checkFailureText, keyCheckText } from '../core/vision/failure.ts';
import { isVisionService, VISION_CATALOGUE, VISION_SERVICES, type VisionService } from '../core/vision/models.ts';
import { VisionServiceError, type VisionProvider } from '../core/vision/provider.ts';
import { StubVisionProvider } from '../core/vision/stub.ts';
import { suggestCharacters } from '../core/vision/suggest.ts';
import {
  nextAsking,
  type AccountInfo,
  type AppState,
  type ImportPreview,
  type KeyTestResult,
  type LinkingView,
  type PeopleList,
  type SaveResult,
  type SuggestResult,
} from '../shared/api.ts';
import { itemName } from '../shared/naming.ts';
import { BaileysTransport } from '../whatsapp/baileys-transport.ts';
import { beginLink, openSocket } from '../whatsapp/connect.ts';
import { KeptOriginals } from '../whatsapp/originals.ts';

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

/**
 * What you collect. A list saved by an earlier build is read into today's
 * shape and written back, and the file as it was is kept beside it, untouched.
 */
function readProfile(): Profile {
  const path = profileFile();
  const read = readJson(path, (raw) => ({ data: ProfileSchema.parse(raw), old: (raw as { version?: unknown }).version !== 2 }), () => null);
  if (!read) return emptyProfile();
  if (read.old) {
    try {
      copyFileSync(path, join(dataDir(), 'interests.before-v2.json'));
      writeJson(path, read.data);
    } catch {
      // The list is read the same way next time, so nothing is lost if this could not be written.
    }
  }
  return read.data;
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

/**
 * The photos of the items in an account's feed, served to the windows by id.
 * Each is a file in the account's folder, named by what is in it, so the feed
 * still has its pictures the next time the app is opened. A photo is deleted
 * once nothing in the feed shows it.
 */
class PhotoStore {
  private readonly dir: string;
  /** Id to file name. The part after the id says what kind of image it is. */
  private readonly files = new Map<string, string>();
  /** Photos that could not be written, held so they still show until the app is closed. */
  private readonly unsaved = new Map<string, ItemImage>();
  private closed = false;

  constructor(dir: string) {
    this.dir = dir;
    mkdirSync(dir, { recursive: true });
    for (const name of readdirSync(dir)) {
      const id = /^([0-9a-f]{32})\.[a-z0-9.+-]{1,40}$/.exec(name)?.[1];
      if (id) this.files.set(id, name);
    }
  }

  put(image: ItemImage): string {
    const id = createHash('sha256').update(image.bytes).digest('hex').slice(0, 32);
    if (this.files.has(id) || this.unsaved.has(id)) return id;
    const name = `${id}.${/^image\/([a-z0-9.+-]{1,40})$/.exec(image.mime.toLowerCase())?.[1] ?? 'bin'}`;
    try {
      if (this.closed) throw new Error('This account was removed.');
      writeFileSync(join(this.dir, name), image.bytes, { mode: 0o600 });
      this.files.set(id, name);
    } catch {
      // A full disk must not lose the photo that is being asked about.
      this.unsaved.set(id, image);
      if (this.unsaved.size > 800) this.unsaved.delete(this.unsaved.keys().next().value as string);
    }
    return id;
  }

  has(id: string): boolean {
    return this.files.has(id) || this.unsaved.has(id);
  }

  get(id: string): ItemImage | undefined {
    const name = this.files.get(id);
    if (!name) return this.unsaved.get(id);
    const kind = name.slice(id.length + 1);
    try {
      return { mime: kind === 'bin' ? 'application/octet-stream' : `image/${kind}`, bytes: readFileSync(join(this.dir, name)) };
    } catch {
      return undefined;
    }
  }

  /** Deletes every photo the feed no longer shows. */
  keepOnly(ids: ReadonlySet<string>): void {
    for (const [id, name] of this.files) {
      if (ids.has(id)) continue;
      rmSync(join(this.dir, name), { force: true });
      this.files.delete(id);
    }
    for (const id of this.unsaved.keys()) if (!ids.has(id)) this.unsaved.delete(id);
  }

  /** Stops writing to disk. For an account that is being removed along with its files. */
  close(): void {
    this.closed = true;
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
/** What Dibs has spent by itself today. One file for the computer, so every account counts against the one limit. */
const spendFile = () => join(dataDir(), 'spend.json');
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
  media: PhotoStore;
  /** The feed as it is kept between launches, and what of it is on disk already. */
  feedFile: string;
  feedSaving: ReturnType<typeof setTimeout> | null;
  feedSaved: { json: string; ids: Set<string> };
  /** Only on WhatsApp accounts: the messages the photos arrived as, so an older photo can still be replied to. */
  originals: KeptOriginals | null;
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
  /** Who a photo can be forwarded to from this account, and who it went to lately. */
  people: PeopleFile;
  peopleFile: string;
  peopleSaving: ReturnType<typeof setTimeout> | null;
  /** Profile pictures of the account's groups and people, fetched as they come on screen. */
  pictures: PictureStore;
}

/** Linked accounts, in the order they were linked. That is the order of the tabs. */
const sessions = new Map<string, Session>();
const opening = new Set<string>();
let shared: SharedSettings = defaultSharedSettings();
let profile: Profile = emptyProfile();
let spend = new SpendLedger();
/** A shared list the person picked and has not yet said yes or no to. */
let pendingImport: Profile | null = null;
/** The day each account was last told that its claim limit held a reply back, so it is said once a day. */
const toldClaimLimit = new Map<string, string>();
let mainWindow: BrowserWindow | null = null;
let promptWindow: BrowserWindow | null = null;
let practiceRuns = 0;
let broadcastTimer: ReturnType<typeof setTimeout> | null = null;
/** Pictures that arrived or changed, by account, told to the windows together a moment later. */
const pictureNews = new Map<string, Set<string>>();
let pictureTimer: ReturnType<typeof setTimeout> | null = null;
let holdPromptUntil = 0;
let started = false;

/** Lets live mode post to the made-up practice group. For tests. */
const PRACTICE_SENDING = env['DIBS_ALLOW_LIVE_PRACTICE'] === '1';
/**
 * Whether a linked WhatsApp account may be put into live mode at all. Each
 * account still starts in practice and is switched to live by hand in
 * Settings. Starting the app with DIBS_WHATSAPP_SEND=0 takes the choice away,
 * so every real account only reads.
 */
const WHATSAPP_SENDING = env['DIBS_WHATSAPP_SEND'] !== '0';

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
 * WhatsApp accounts have their photos looked at by the services that have a
 * key, in the order set in Settings: the first is asked, and the next one if
 * it fails. One classifier for all accounts, so the daily limit and the cache
 * are shared.
 */
const providers = new Map<string, VisionProvider>();
/** What went wrong the last time each service was asked, until it next answers. Shown in Settings and on the feed. */
const failing: Partial<Record<VisionService, string>> = {};
let whatsappVision: { provider: VisionProvider; chain: ChainVisionProvider; classifier: Classifier } | null = null;

function chainLinks(): ChainLink[] {
  const keyed = shared.vision.order.filter((id) => existsSync(keyFile(id)));
  return keyed.map((id, at) => {
    const model = shared.vision.models[id];
    // Only the last one in line is worth a second try. The others have a backup waiting.
    const retry = at === keyed.length - 1;
    return {
      service: id,
      model,
      open: async () => {
        const cacheKey = `${id}:${model}:${retry}`;
        let provider = providers.get(cacheKey);
        if (!provider) {
          let apiKey: string;
          try {
            apiKey = await readKey(id);
          } catch {
            throw new VisionServiceError('key');
          }
          provider = createVisionProvider({ service: id, model, apiKey, retry });
          providers.set(cacheKey, provider);
        }
        return provider;
      },
    };
  });
}

/** A key or a choice changed, so nothing known about the services still holds. */
function forgetServices(): void {
  providers.clear();
  for (const id of VISION_SERVICES) delete failing[id];
  whatsappVision?.chain.reset();
}

function realVision(): NonNullable<typeof whatsappVision> {
  if (!whatsappVision) {
    const chain = new ChainVisionProvider({
      links: chainLinks,
      onResult: (link, error) => {
        const before = failing[link.service];
        if (error) failing[link.service] = keyCheckText(error, link.service, link.model);
        else delete failing[link.service];
        if (failing[link.service] !== before) scheduleBroadcast();
      },
    });
    const provider: VisionProvider = {
      get id() {
        return chain.id;
      },
      async classify(request) {
        try {
          return await chain.classify(request);
        } catch (error) {
          // Said in words that fit after "Could not check this photo:".
          if (error instanceof NoServiceError) throw new Error('no API key is saved. Add one in Settings.');
          if (!(error instanceof AllFailedError)) throw error instanceof Error ? error : new Error(String(error));
          const { link, error: cause } = error.first;
          if (cause instanceof VisionServiceError) {
            const also = error.tried > 1 ? ' The backup was tried too and did not answer.' : '';
            throw new Error(checkFailureText(cause, link.service, link.model) + also);
          }
          throw cause instanceof Error ? cause : new Error(String(cause));
        }
      },
    };
    whatsappVision = { provider, chain, classifier: new Classifier({ provider, maxChecksPerDay: () => shared.vision.maxChecksPerDay }) };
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
    const media = new PhotoStore(join(dir, 'photos'));
    const audit = new FileAuditLog(join(dir, 'activity.jsonl'));
    // The times of posted replies, so today's count is still right after the app is closed and opened.
    const claimsFile = join(dir, 'claims.json');
    const peopleFile = join(dir, 'people.json');
    const people = readJson(peopleFile, (raw) => PeopleFileSchema.parse(raw), emptyPeople);
    // A practice account has a made-up address book, so searching it can be tried.
    if (demo) people.contacts = DEMO_CONTACTS;

    const mock = demo ? new MockTransport({ groups: demo.groups }) : null;
    const whatsapp = mock
      ? null
      : new BaileysTransport({
          open: () => openSocket(join(dir, 'auth')),
          // Nothing is read from a group, and no photo leaves it, until it is switched on.
          wants: (groupId) => opened.settings.groups[groupId]?.watching === true,
          // The connection itself refuses to post while the account is in practice.
          sending: () => WHATSAPP_SENDING && opened.settings.mode === 'live',
          onGroups: (groups) => {
            adoptGroups(opened, groups);
            // The groups arrive once WhatsApp has connected, so pictures that were waiting can be asked for.
            opened.pictures.resume();
          },
          onLoggedOut: () => {
            opened.problem = UNLINKED;
            scheduleBroadcast();
          },
          // The address book arrives whole the first time and as changes after that.
          onContacts: (found) => {
            opened.people.contacts = addContacts(opened.people.contacts, found);
            savePeopleSoon(opened);
          },
          hasContacts: () => opened.people.contacts.length > 0,
          // Who took a figure is shown by the name they are saved under here, as WhatsApp itself does.
          nameOf: (phone) => shared.friends.find((friend) => friend.phone === phone)?.name ?? opened.people.contacts.find((person) => person.phone === phone)?.name ?? null,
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
      feedFile: join(dir, 'feed.json'),
      feedSaving: null,
      feedSaved: { json: '', ids: new Set() },
      originals: whatsapp ? new KeptOriginals(join(dir, 'originals'), whatsapp) : null,
      audit,
      transport,
      canSend,
      practice: mock && demo ? { transport: mock, demo } : null,
      whatsapp,
      practiceRunning: false,
      problem: null,
      people,
      peopleFile,
      peopleSaving: null,
      pictures: openPictures(account.id, whatsapp ? join(dir, 'pictures') : null, whatsapp),
      dibs: createDibs({
        transport,
        vision: provider,
        classifier,
        media,
        audit,
        settings: () => settingsFor(shared, opened.settings),
        profile: () => profile,
        onChange: () => {
          scheduleBroadcast();
          saveFeedSoon(opened);
        },
        onPrompt: () => {
          if (shared.prompt.sound && !QUIET) shell.beep();
        },
        spend,
        sentTimes: {
          load: () => readJson(claimsFile, (raw) => (raw as { sent: number[] }).sent.filter((at) => Number.isFinite(at)), () => []),
          save: (sent) => {
            if (sessions.has(account.id)) writeJson(claimsFile, { sent });
          },
        },
        onBudgetClaim: (item, outcome, cost) => {
          tellBudgetClaim(account.id, item, outcome, cost);
          scheduleBroadcast();
        },
        onDayLimit: (_item, cost) => {
          tell('Dibs is asking you again', cost.today >= cost.limit ? `Today’s ${money(cost.limit)} is used up.` : `${money(cost.today)} of today’s ${money(cost.limit)} is used, and the next one would go over.`);
          scheduleBroadcast();
        },
      }),
      ticker: setInterval(() => opened.dibs.engine.tick(), 1000),
    };
    audit.nameOf = (itemId) => {
      const item = opened.dibs.engine.snapshot().items.find((candidate) => candidate.id === itemId);
      return item ? itemName(item) : undefined;
    };

    sessions.set(account.id, opened);
    restoreFeed(opened);
    if (listening) await opened.dibs.engine.start();
    // A practice account knows its groups at once. A WhatsApp account reports them when it connects.
    if (mock) adoptGroups(opened, await mock.listGroups());
    else adoptGroups(opened, Object.entries(settings.groups).map(([id, group]) => ({ id, name: group.name })));
  } finally {
    opening.delete(account.id);
  }
}

/**
 * An account's profile pictures. A WhatsApp account keeps them in its folder
 * and asks WhatsApp for one the first time it is shown. A practice account's
 * are drawn on the spot and kept in memory.
 */
function openPictures(accountId: string, dir: string | null, whatsapp: BaileysTransport | null): PictureStore {
  const split = (key: string): [PictureKind, string] => [key.startsWith('g:') ? 'group' : 'user', key.slice(2)];
  const changed = (key: string) => {
    pictureNews.set(accountId, (pictureNews.get(accountId) ?? new Set()).add(key));
    pictureTimer ??= setTimeout(() => {
      pictureTimer = null;
      for (const [id, keys] of pictureNews) {
        for (const window of [mainWindow, promptWindow]) if (window && !window.isDestroyed()) window.webContents.send('pictures', id, [...keys]);
      }
      pictureNews.clear();
    }, 150);
  };
  if (!dir || !whatsapp) {
    const drawn = new Map<string, Uint8Array>();
    return new PictureStore({
      index: {},
      saveIndex: () => {},
      read: (key) => drawn.get(key) ?? null,
      write: (key, bytes) => void drawn.set(key, bytes),
      remove: (key) => void drawn.delete(key),
      fetch: async (key) => demoPicture(...split(key)),
      ready: () => true,
      onChange: changed,
      gapMs: 0,
    });
  }
  mkdirSync(dir, { recursive: true });
  const indexFile = join(dir, 'index.json');
  const fileOf = (key: string) => join(dir, `${createHash('sha256').update(key).digest('hex').slice(0, 32)}.jpg`);
  return new PictureStore({
    index: readJson<PictureIndex>(indexFile, (raw) => PictureIndexSchema.parse(raw), () => ({})),
    saveIndex: (index) => {
      if (sessions.has(accountId)) writeJson(indexFile, index);
    },
    read: (key) => {
      try {
        return readFileSync(fileOf(key));
      } catch {
        return null;
      }
    },
    write: (key, bytes) => {
      if (sessions.has(accountId)) writeFileSync(fileOf(key), bytes);
    },
    remove: (key) => rmSync(fileOf(key), { force: true }),
    fetch: (key) => whatsapp.picture(...split(key)),
    ready: () => sessions.has(accountId) && whatsapp.connected,
    onChange: changed,
  });
}

/**
 * Puts back the feed kept from the last time the app was open, with its
 * photos. For a WhatsApp account the messages those photos arrived as come
 * back too, so one can still be replied to or forwarded. Nothing is asked
 * about again, and nothing here talks to WhatsApp.
 */
function restoreFeed(target: Session): void {
  // A photo whose file has gone is left out: there would be nothing to show.
  const items = readJson(target.feedFile, readFeed, () => []).filter((item) => target.media.has(item.imageId));
  for (const item of items) target.practice?.transport.keep(item.ref);
  target.originals?.restore(items);
  target.dibs.engine.restore(items);
  sweepFeedFiles(target);
}

/** Deletes the photos and kept messages of anything that is no longer in the feed. */
function sweepFeedFiles(target: Session): void {
  const { items } = target.dibs.engine.snapshot();
  target.media.keepOnly(new Set(items.map((item) => item.imageId)));
  target.originals?.keepOnly(items);
}

/** Writes the feed to the account's folder, so it is there the next time the app is opened. */
function saveFeed(target: Session): void {
  if (target.feedSaving) clearTimeout(target.feedSaving);
  target.feedSaving = null;
  if (!sessions.has(target.account.id)) return;
  const { items } = target.dibs.engine.snapshot();
  try {
    target.originals?.save(items);
    const json = JSON.stringify(packFeed(items));
    if (json === target.feedSaved.json) return;
    writeFileSync(`${target.feedFile}.tmp`, json, { mode: 0o600 });
    renameSync(`${target.feedFile}.tmp`, target.feedFile);
    const ids = new Set(items.map((item) => item.id));
    const dropped = [...target.feedSaved.ids].some((id) => !ids.has(id));
    target.feedSaved = { json, ids };
    // Cleared, or pushed out by newer photos: their files go too.
    if (dropped) sweepFeedFiles(target);
  } catch {
    // A disk that is full or gone must not stop the app. The next change tries again.
  }
}

/** A busy sale changes the feed many times a second, so it is written a moment after things happen. */
function saveFeedSoon(target: Session): void {
  target.feedSaving ??= setTimeout(() => saveFeed(target), 500);
}

/** Whether a window may be shown this picture: only the account's own groups, its people, and itself. */
function pictureAllowed(target: Session, kind: PictureKind, id: string): boolean {
  if (kind === 'group') return target.groups.some((group) => group.id === id);
  return target.account.phone === id || target.people.contacts.some((person) => person.phone === id) || shared.friends.some((friend) => friend.phone === id);
}

/** Contacts arrive in bursts, so they are written once things go quiet. Made-up contacts are never written. */
function savePeopleSoon(target: Session): void {
  if (target.peopleSaving) clearTimeout(target.peopleSaving);
  target.peopleSaving = setTimeout(() => {
    target.peopleSaving = null;
    if (!sessions.has(target.account.id)) return;
    writeJson(target.peopleFile, { contacts: target.practice ? [] : target.people.contacts, recent: target.people.recent });
  }, 400);
}

/** Everyone the account can forward to: its contacts and the people added by hand in Settings. */
const peopleOf = (target: Session): Person[] => everyone(shared.friends, target.people.contacts);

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

/** One of the computer's own notifications. Pressing it brings the main window up. */
function tell(title: string, body: string): void {
  if (QUIET || !Notification.isSupported()) return;
  const notice = new Notification({ title, body, silent: !shared.prompt.sound });
  notice.on('click', () => showMainWindow());
  notice.show();
}

/**
 * Dibs replied without asking, because a figure was within the person's
 * price. There was no card, so the computer's own notification says what was
 * just claimed and what the day has come to. When the day's claim limit held
 * the reply back, that is said too, once a day: no card comes up for it,
 * because its Send would be refused by the same limit.
 */
function tellBudgetClaim(accountId: string, item: ItemView, outcome: ClaimOutcome, cost: { amount: number; today: number; limit: number | null }): void {
  // The price is in the title, which is the part of a notification that is read.
  const price = money(cost.amount);
  const about = `${itemName(item)}. ${item.groupName}.`;
  if (outcome.kind === 'refused') {
    const today = localDay(Date.now());
    if (outcome.reason !== 'daily-limit' || toldClaimLimit.get(accountId) === today) return;
    toldClaimLimit.set(accountId, today);
    return tell(`Dibs did not reply for ${price}`, `${about} Today’s claim limit is reached.`);
  }
  if (outcome.kind === 'sent') {
    return tell(`Dibs replied “${outcome.text}” for ${price}`, cost.limit === null ? about : `${about} ${money(cost.today)} of ${money(cost.limit)} today.`);
  }
  if (outcome.kind === 'practice') return tell(`Practice: Dibs would have replied “${outcome.text}” for ${price}`, about);
  tell(`Dibs tried to reply for ${price} and may not have`, `${about} Check the group. Dibs has stopped replying by itself.`);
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
      claimsToday: session.dibs.claimsToday(),
    })),
    linking: linking?.view ?? null,
    profile,
    settings: shared,
    byItself: byItselfNow(),
    vision: {
      keys: Object.fromEntries(VISION_SERVICES.map((id) => [id, existsSync(keyFile(id))])) as Record<VisionService, boolean>,
      failing: { ...failing },
      checksToday: (practised?.checksToday ?? 0) + (real?.checksToday ?? 0),
      spentUsd: real?.spentUsd ?? 0,
    },
  };
}

/** Today's replies by itself. Real ones when an account is live. With none live, the practice ones. */
function byItselfNow(): AppState['byItself'] {
  const practice = ![...sessions.values()].some((session) => session.settings.mode === 'live');
  const { total, count } = spend.today(practice);
  return { spent: total, count, practice, limitReached: !practice && spend.limitReachedToday, stopped: spend.stopped };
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
  profile = readProfile();
  spend = new SpendLedger({
    load: () => readJson(spendFile(), (raw) => SpendFileSchema.parse(raw), () => null),
    save: (file) => writeJson(spendFile(), file),
  });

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
    target.pictures.stop();
    target.audit.close();
    target.media.close();
    if (target.feedSaving) clearTimeout(target.feedSaving);
    // Take the device off the phone's list too, where WhatsApp can be reached. Not worth hanging on.
    if (target.whatsapp) await Promise.race([target.whatsapp.unlink(), new Promise((resolve) => setTimeout(resolve, 4000))]);
    await stopListening(target);
    // Its group settings, feed, photos and activity go with it. The collection and key are not the account's.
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
  // Names and numbers stay out of the state the windows are sent all day. A window asks when the person opens the search.
  handle('people:list', (accountId: string): PeopleList => {
    const session = linked(accountId);
    const people = peopleOf(session);
    return { people, recent: recentPeople(people, session.people.recent) };
  });
  // The one way a photo is forwarded: the person chose who gets it. A window can only name people
  // from the account's contacts or the list in Settings, so a photo cannot be sent to a number from nowhere.
  handle('item:forward', async (accountId: string, itemId: string, phones: string[]): Promise<ForwardOutcome[]> => {
    const session = linked(accountId);
    const asked = [...new Set((Array.isArray(phones) ? phones : []).map(String))];
    const refused = (message: string): ForwardOutcome => ({ kind: 'refused', at: Date.now(), message });
    if (asked.length > MAX_PICKED) return asked.map(() => refused(`A photo can go to ${MAX_PICKED} people at a time.`));
    const known = new Map(peopleOf(session).map((person) => [person.phone, person]));
    const chosen = asked.flatMap((phone) => known.get(phone) ?? []);
    const sent = await session.dibs.userForwards(String(itemId), chosen);
    const outcomes = asked.map((phone) => {
      const at = chosen.findIndex((person) => person.phone === phone);
      return at < 0 ? refused('That person is no longer in your contacts.') : sent[at]!;
    });
    const reached = chosen.filter((_, at) => sent[at]!.kind === 'forwarded' || sent[at]!.kind === 'practice').map((person) => person.phone);
    if (reached.length > 0) {
      session.people.recent = noteRecent(session.people.recent, reached);
      savePeopleSoon(session);
    }
    if (reached.length > 0 && reached.length < asked.length) {
      // The question has closed, so keep the card up long enough to read who it did not reach.
      holdPromptUntil = Date.now() + 6000;
      setTimeout(scheduleBroadcast, 6100);
    }
    scheduleBroadcast();
    return outcomes;
  });
  // The card says how big it is once its photo has loaded, and the window follows.
  handle('prompt:size', (promptId: string, width: number, height: number) => {
    const whole = (value: unknown, low: number, high: number) => Math.min(high, Math.max(low, Math.round(Number(value)) || low));
    cardSize = { promptId: String(promptId), width: whole(width, CARD.minWidth, CARD.width), height: whole(height, 120, 1400) };
    syncPromptWindow(state());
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
    const services = (vision: SharedSettings['vision']) => JSON.stringify([vision.order, vision.models]);
    const servicesChanged = services(parsed.data.vision) !== services(shared.vision);
    shared = parsed.data;
    if (servicesChanged) forgetServices();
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

  handle('feed:clear', (accountId: string) => {
    const target = linked(accountId);
    target.dibs.engine.clear();
    // Written at once, so the photos are off the disk when the feed is seen to be empty.
    saveFeed(target);
  });

  handle('key:set', async (chosen: VisionService, key: string): Promise<SaveResult> => {
    if (!isVisionService(chosen)) return { ok: false, error: 'Unknown service.' };
    const trimmed = String(key).trim();
    if (!trimmed) return { ok: false, error: 'Paste a key first.' };
    if (!(await safeStorage.isAsyncEncryptionAvailable())) {
      return { ok: false, error: 'This computer has no secure storage available, so the key was not saved.' };
    }
    writeFileSync(keyFile(chosen), await safeStorage.encryptStringAsync(trimmed), { mode: 0o600 });
    forgetServices();
    scheduleBroadcast();
    return { ok: true };
  });

  handle('key:clear', (chosen: VisionService) => {
    if (!isVisionService(chosen)) return;
    rmSync(keyFile(chosen), { force: true });
    forgetServices();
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
    // Budgets stay behind: they are this person's, and a file must not hand them to someone else.
    writeFileSync(result.filePath, JSON.stringify({ app: 'dibs', kind: 'collection', profile: withoutBudgets(profile) }, null, 2));
    return { ok: true };
  });

  handle('profile:import', async (): Promise<ImportPreview | { ok: false; error: string } | null> => {
    const result = await dialog.showOpenDialog({
      title: 'Add a shared collection',
      filters: [{ name: 'Dibs collection', extensions: ['json'] }],
      properties: ['openFile'],
    });
    const path = result.filePaths[0];
    if (result.canceled || !path) return null;
    try {
      const raw = JSON.parse(readFileSync(path, 'utf8')) as { profile?: unknown };
      // A file can add things to look for. It can never add a price or switch replying on, which would let it spend for the person.
      const incoming = withoutBudgets(ProfileSchema.parse(raw.profile ?? raw));
      // Nothing is added yet. The person sees what it would do first.
      const preview = previewShared(profile, incoming);
      pendingImport = incoming;
      return {
        ok: true,
        file: basename(path),
        series: incoming.interests.length,
        adds: preview.adds.map((interest) => interest.name),
        skips: preview.skips.map((interest) => interest.name),
        never: preview.never.length,
      };
    } catch {
      return { ok: false, error: 'That file is not a Dibs collection.' };
    }
  });

  handle('profile:import-confirm', (): SaveResult => {
    if (!pendingImport) return { ok: false, error: 'Choose the file again.' };
    // Adds what is new and leaves the person's own entries, prices and switch as they are.
    const next = ProfileSchema.safeParse(addShared(profile, pendingImport));
    pendingImport = null;
    if (!next.success) return { ok: false, error: 'That would make the list too long to save.' };
    profile = next.data;
    writeJson(profileFile(), profile);
    scheduleBroadcast();
    return { ok: true };
  });

  handle('profile:import-cancel', () => {
    pendingImport = null;
  });

  // Stopping is kept apart from the switch: the prices and the switch stay as the person set them.
  handle('byitself:pause', () => {
    spend.stop('paused');
    scheduleBroadcast();
  });
  handle('byitself:resume', () => {
    spend.resume();
    scheduleBroadcast();
  });

  handle('series:suggest', async (series: string, aliases: string[]): Promise<SuggestResult> => {
    const name = String(series).trim().slice(0, 80);
    if (!name) return { ok: false, error: 'Give the series a name first.' };
    // A series the starter packs know is answered from them, without asking anyone.
    const known = findKnownSeries(name);
    if (known) return { ok: true, characters: structuredClone(known.characters), from: 'Dibs' };
    const service = shared.vision.order.find((id) => existsSync(keyFile(id)));
    if (!service) return { ok: false, error: 'This needs an API key. Add one in Settings.' };
    const model = shared.vision.models[service];
    try {
      const characters = await suggestCharacters({ service, model, apiKey: await readKey(service) }, name, (Array.isArray(aliases) ? aliases : []).map(String));
      if (characters.length === 0) return { ok: false, error: `${VISION_CATALOGUE[service].name} does not know that series. Add the characters yourself.` };
      return { ok: true, characters, from: VISION_CATALOGUE[service].name };
    } catch (error) {
      if (error instanceof VisionServiceError) return { ok: false, error: keyCheckText(error, service, model) };
      return { ok: false, error: 'No usable answer came back. Try again, or add the characters yourself.' };
    }
  });

  handle('window:show-main', () => showMainWindow());

  // A photo is served only while an account that received it is still linked.
  protocol.handle('dibs-media', (request) => {
    const url = new URL(request.url);
    if (url.hostname === 'pic') {
      // A profile picture: dibs-media://pic/<account>/<group or user>/<id>. Asking is what gets one fetched.
      const [accountId, kind, id] = url.pathname.slice(1).split('/').map(decodeURIComponent);
      const session = sessions.get(accountId ?? '');
      const picture = session && (kind === 'group' || kind === 'user') && id && pictureAllowed(session, kind, id) ? session.pictures.get(pictureKey(kind, id)) : null;
      if (!picture) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
      return new Response(Buffer.from(picture), {
        headers: { 'content-type': picture[0] === 0x3c ? 'image/svg+xml' : 'image/jpeg', 'cache-control': 'no-store' },
      });
    }
    const id = url.pathname.slice(1);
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

const backgroundColor = () => (nativeTheme.shouldUseDarkColors ? '#172027' : '#eef1f2');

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

/** The card at its widest and narrowest, and the size it gets if it never says what it needs. */
const CARD = { width: 360, minWidth: 240, height: 520, margin: 20 };
/** What the card last said it needs, and for which question. */
let cardSize: { promptId: string; width: number; height: number } | null = null;
let cardWaiting: { promptId: string; since: number } | null = null;

function createPromptWindow(): void {
  promptWindow = new BrowserWindow({
    width: CARD.width,
    height: CARD.height,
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
    // The card works out its size while it is still hidden, so it must not be slowed down there.
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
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

/**
 * Shows the card for the oldest open question, in the bottom-right corner.
 * The card measures itself: as wide and as tall as its photo and words need,
 * so there is never an empty band beside the photo.
 */
function syncPromptWindow(snapshot: AppState): void {
  if (!promptWindow || promptWindow.isDestroyed()) return;
  const asking = nextAsking(snapshot);
  if (!asking) {
    cardWaiting = null;
    if (promptWindow.isVisible() && Date.now() >= holdPromptUntil) promptWindow.hide();
    return;
  }
  const measured = cardSize?.promptId === asking.prompt.id ? cardSize : null;
  if (!measured) {
    // A card that is up keeps its size until the new one is known. A hidden card waits a moment
    // for its photo, and then appears anyway.
    if (promptWindow.isVisible()) return;
    if (cardWaiting?.promptId !== asking.prompt.id) {
      cardWaiting = { promptId: asking.prompt.id, since: Date.now() };
      setTimeout(() => syncPromptWindow(state()), 450);
    }
    if (Date.now() - cardWaiting.since < 400) return;
  }
  const size = measured ?? CARD;
  const area = screen.getPrimaryDisplay().workArea;
  const height = Math.min(size.height, area.height - 2 * CARD.margin);
  const bounds = {
    x: area.x + area.width - size.width - CARD.margin,
    y: area.y + area.height - height - CARD.margin,
    width: size.width,
    height,
  };
  const current = promptWindow.getBounds();
  if (current.width !== bounds.width || current.height !== bounds.height || !promptWindow.isVisible()) promptWindow.setBounds(bounds);
  // Shown without taking focus, so it never swallows what the person is typing.
  if (!promptWindow.isVisible()) promptWindow.showInactive();
}

// ---------------------------------------------------------------- lifecycle

let quitting = false;
app.on('before-quit', () => {
  quitting = true;
  // Anything that changed in the last moment is written before the app goes.
  for (const session of sessions.values()) saveFeed(session);
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow());
  app.on('activate', () => showMainWindow());
  void app.whenReady().then(() => start());
}
