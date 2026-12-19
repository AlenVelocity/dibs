import type { EngineSnapshot } from '../core/engine.ts';
import type { Character, Profile } from '../core/interests.ts';
import type { Stopped } from '../core/spend.ts';
import type { AccountSettings, SharedSettings } from '../core/settings.ts';
import type { VisionService } from '../core/vision/models.ts';
import type { Person } from '../core/people.ts';
import type { AuditEntry, ClaimOutcome, ForwardOutcome, GroupInfo, ItemView, PromptView } from '../core/types.ts';

/** A WhatsApp account linked inside Dibs, or a practice stand-in for one. */
export interface AccountInfo {
  id: string;
  name: string;
  kind: 'practice' | 'whatsapp';
  /** A WhatsApp account's number, digits only. */
  phone?: string;
}

/** One linked account and what belongs to it: its groups, feed and activity. */
export interface AccountState {
  account: AccountInfo;
  /** Whether Dibs is reading this account's groups right now. */
  listening: boolean;
  feed: EngineSnapshot;
  settings: AccountSettings;
  groups: GroupInfo[];
  activity: AuditEntry[];
  /** Whether "live" can be chosen at all with this account's connection. */
  liveAvailable: boolean;
  practiceRunning: boolean;
  /** Set when the account cannot work until the person does something, such as linking it again. */
  problem: string | null;
  /** Replies this account has posted today, the person's own and the ones Dibs sent by itself. Counted against the daily limit. */
  claimsToday: number;
}

/** Where linking a WhatsApp account has got to. The code is a square of cells, row by row, '1' for dark. */
export type LinkingView =
  | { status: 'starting' }
  | { status: 'code'; size: number; cells: string }
  | { status: 'finishing' }
  | { status: 'done'; accountId: string }
  | { status: 'failed'; error: string };

/**
 * Everything the windows need to draw. Sent whole on every change.
 * What you collect, the API key and the general settings belong to this
 * computer; any number of accounts can be linked next to them.
 */
export interface AppState {
  platform: string;
  /** Whether linking a real WhatsApp account is built into this version. */
  whatsappReady: boolean;
  /** Practice accounts that are not linked yet. */
  practiceAccounts: AccountInfo[];
  accounts: AccountState[];
  /** Set while a WhatsApp account is being linked. */
  linking: LinkingView | null;
  profile: Profile;
  settings: SharedSettings;
  /**
   * What Dibs has spent by itself today, against the day's limit set on What
   * you collect. Like the list, it belongs to this computer, not to an account.
   */
  byItself: ByItself;
  /** Which services have a key saved, and what today's checks came to. */
  vision: {
    keys: Record<VisionService, boolean>;
    /** What went wrong the last time a service was asked, for the ones that are not answering. */
    failing: Partial<Record<VisionService, string>>;
    checksToday: number;
    spentUsd: number;
  };
}

export interface ByItself {
  /** What has gone today, and in how many replies. */
  spent: number;
  count: number;
  /** True when no account is live, so these are practice replies and nothing was really spent. */
  practice: boolean;
  /** The day's limit kept Dibs from replying at least once today. */
  limitReached: boolean;
  /** Set while Dibs is not replying by itself although the switch is on. */
  stopped: Stopped | null;
}

/** What adding a shared list would do, shown before anything is changed. Series are named, not sent whole. */
export interface ImportPreview {
  ok: true;
  file: string;
  series: number;
  adds: string[];
  skips: string[];
  never: number;
}

export type SuggestResult = { ok: true; characters: Character[]; from: string } | { ok: false; error: string };

/** The question on the card right now, and how many more are behind it. */
export interface Asking {
  account: AccountState;
  prompt: PromptView;
  item: ItemView;
  waiting: number;
}

/** The oldest open prompt across every account. The card asks one at a time. */
export function nextAsking(state: AppState): Asking | null {
  let oldest: { account: AccountState; prompt: PromptView } | null = null;
  let open = 0;
  for (const account of state.accounts) {
    for (const prompt of account.feed.prompts) {
      // A reply the person opened in the feed is answered there, not on the card.
      if (prompt.asked) continue;
      open += 1;
      if (!oldest || prompt.openedAt < oldest.prompt.openedAt) oldest = { account, prompt };
    }
  }
  if (!oldest) return null;
  const { account, prompt } = oldest;
  const item = account.feed.items.find((candidate) => candidate.id === prompt.itemId);
  return item ? { account, prompt, item, waiting: open - 1 } : null;
}

/** Who can be chosen when forwarding: everyone by name, and the people forwarded to lately, latest first. */
export interface PeopleList {
  people: Person[];
  recent: Person[];
}

export type SaveResult = { ok: true } | { ok: false; error: string };
export type KeyTestResult = { ok: true; model: string } | { ok: false; error: string };

export interface DibsApi {
  getState(): Promise<AppState>;
  onState(listener: (state: AppState) => void): () => void;
  linkAccount(accountId: string): Promise<SaveResult>;
  /** Starts linking a WhatsApp account. Progress, and the code to scan, arrive in `linking`. */
  startLink(): Promise<void>;
  /** Stops linking, or clears a finished or failed attempt. */
  cancelLink(): Promise<void>;
  /** Unlinks the account and deletes its group settings and activity from this computer. */
  removeAccount(accountId: string): Promise<void>;
  setListening(accountId: string, listening: boolean): Promise<void>;
  reconnect(accountId: string): Promise<void>;
  /** Sends `text` as the reply to the prompt's item. Only called from a click or Enter in the reply box. */
  approve(accountId: string, promptId: string, text: string): Promise<ClaimOutcome>;
  decline(accountId: string, promptId: string): Promise<void>;
  /** Everyone the account can forward a photo to. Asked for when the search opens, not kept in the state. */
  people(accountId: string): Promise<PeopleList>;
  /**
   * Forwards a photo to the people chosen, named by their numbers. Only called
   * from the person's own press on the forward button. One answer per person, in order.
   */
  forward(accountId: string, itemId: string, phones: string[]): Promise<ForwardOutcome[]>;
  /** Called when profile pictures of an account have arrived or changed, with which ones, so those on screen are looked at again. */
  onPictures(listener: (accountId: string, keys: string[]) => void): () => void;
  /** The card tells the main process how big it is, so the window fits it. */
  cardSize(promptId: string, width: number, height: number): Promise<void>;
  /** Opens a reply box for a photo in the feed. Sends nothing. */
  ask(accountId: string, itemId: string): Promise<SaveResult>;
  saveProfile(profile: Profile): Promise<SaveResult>;
  saveSettings(settings: SharedSettings): Promise<SaveResult>;
  saveAccountSettings(accountId: string, settings: AccountSettings): Promise<SaveResult>;
  runPractice(accountId: string): Promise<void>;
  clearFeed(accountId: string): Promise<void>;
  setApiKey(service: VisionService, key: string): Promise<SaveResult>;
  clearApiKey(service: VisionService): Promise<void>;
  /** Checks the saved key against the model chosen for that service. Costs nothing. */
  testApiKey(service: VisionService): Promise<KeyTestResult>;
  exportProfile(): Promise<SaveResult | null>;
  /** Lets the person pick a shared list and says what adding it would do. Changes nothing. Null when they backed out. */
  chooseImport(): Promise<ImportPreview | { ok: false; error: string } | null>;
  /** Adds the list chosen with `chooseImport`. */
  confirmImport(): Promise<SaveResult>;
  cancelImport(): Promise<void>;
  /** Stops Dibs replying by itself until `resumeByItself`. The switch and the prices stay as they are. */
  pauseByItself(): Promise<void>;
  resumeByItself(): Promise<void>;
  /** Asks, in words, for the main characters of a series and how to spot them. No photo is sent. */
  suggestCharacters(series: string, aliases: string[]): Promise<SuggestResult>;
  showMain(): Promise<void>;
}

export const mediaUrl = (imageId: string): string => `dibs-media://img/${imageId}`;

/** Which profile picture: a group's, by its id, or a person's, by their number. */
export interface PictureOf {
  accountId: string;
  kind: 'group' | 'user';
  id: string;
}

/** Where a profile picture is served from. `version` changes when new pictures have arrived, so it is asked for again. */
export const pictureUrl = (of: PictureOf, version: number): string =>
  `dibs-media://pic/${encodeURIComponent(of.accountId)}/${of.kind}/${encodeURIComponent(of.id)}?v=${version}`;
