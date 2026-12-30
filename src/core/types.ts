/**
 * Shared vocabulary for the core. Nothing in src/core imports Electron or a
 * WhatsApp library, so all of it runs under plain Node in tests.
 */

/** Everything needed to point at one message in one group. */
export interface MessageRef {
  groupId: string;
  messageId: string;
  /** Who posted it. Quoting a group message needs the original sender. */
  senderId: string;
}

export const refKey = (ref: Pick<MessageRef, 'groupId' | 'messageId'>): string =>
  `${ref.groupId}|${ref.messageId}`;

export interface ItemImage {
  mime: string;
  bytes: Uint8Array;
}

export interface GroupInfo {
  id: string;
  name: string;
  /** True while only admins can post in the group and this account is not one. Nothing can be replied there. */
  closed?: boolean;
}

export type ConnectionState = 'idle' | 'connecting' | 'open' | 'closed';

/**
 * Who claimed something in a group: the name WhatsApp shows for them and their
 * number. Either can be missing. When neither is known there is no Buyer.
 */
export interface Buyer {
  /** The name they are saved under on the phone, else the name they set on WhatsApp. */
  name: string | null;
  /** Digits only, country code first. */
  phone: string | null;
}

/** What a transport reports. Times are milliseconds since the epoch. */
export type TransportEvent =
  | {
      type: 'item';
      ref: MessageRef;
      timestamp: number;
      /** False for history sync and anything replayed after a reconnect. */
      live: boolean;
      image: ItemImage;
      caption?: string;
    }
  | {
      type: 'reply';
      groupId: string;
      senderId: string;
      fromMe: boolean;
      /** The message this reply quotes, if it quotes one. */
      quotedMessageId: string | null;
      text: string;
      timestamp: number;
      /** Who sent it, as far as WhatsApp says. Only looked up for someone else's reply to a message. */
      who?: Buyer;
    }
  | { type: 'revoked'; groupId: string; messageId: string }
  | { type: 'edited'; groupId: string; messageId: string; caption: string }
  | { type: 'connection'; state: ConnectionState };

/** How sure the vision step is. Four coarse levels, shown as studs in the UI. */
export const CONFIDENCE_LEVELS = ['unlikely', 'possible', 'likely', 'certain'] as const;
export type Confidence = (typeof CONFIDENCE_LEVELS)[number];
export const confidenceRank = (level: Confidence): number => CONFIDENCE_LEVELS.indexOf(level) + 1;

export type ItemStatus = 'checking' | 'match' | 'maybe' | 'skip' | 'unchecked' | 'error';
/**
 * `not-for-sale` is a photo that was never an offer: the seller's summary of what was sold.
 * Like anything that is not open, it is never asked about and cannot be replied to.
 */
export type Availability = 'open' | 'claimed-by-other' | 'claimed-by-me' | 'removed' | 'not-for-sale';
export type PromptState = 'open' | 'declined' | 'expired' | 'withdrawn' | 'approved';

/**
 * How a photo is priced. 'each': one price per figure, claimed by number.
 * 'set': one price for everything in the photo. 'single': one figure.
 */
export type SaleMode = 'single' | 'each' | 'set' | 'unclear';

export interface Sale {
  mode: SaleMode;
  /** Per-figure prices in the order the seller typed them. Empty unless known. */
  prices: number[];
  /** The one price for a single figure or a whole set. */
  total: number | null;
  /**
   * The seller's own number for the item, typed before the price: the 457 in
   * "457 - 250". It names the item in the seller's list and is never a price.
   */
  itemNo: number | null;
  /**
   * True when the caption itself settles both the price and how it applies.
   * False when either was a guess, or came from the vision step. Only a sure
   * price can be replied to without asking.
   */
  sure: boolean;
  caption: string | null;
}

/** One figure in a posted photo. */
export interface FigureView {
  /** The number buyers claim it by: written on the photo, or counted left to right. */
  number: number;
  /** The seller crossed it out in the photo: already gone when posted. */
  crossedOut: boolean;
  /** Claimed after posting, and by whom. */
  takenBy: 'other' | 'me' | null;
  /** The other buyer who took it, when WhatsApp said who. */
  buyer: Buyer | null;
  identified: string;
  outcome: 'match' | 'maybe' | 'skip';
  best: BestMatch | null;
  price: number | null;
  /** The rule of the person's own that kept Dibs from asking about it, in words. */
  rule: string | null;
}

/** A reply Dibs posted by itself for some of the figures in a photo. The rest were asked about. */
export interface PartReply {
  text: string;
  amount: number;
  numbers: number[];
  at: number;
  /** In practice nothing was posted. */
  practice: boolean;
}

export interface BestMatch {
  interestId: string;
  interestName: string;
  character: string | null;
  confidence: Confidence;
  reason: string;
}

/** Who decided a reply should go: the person, on a prompt, or a budget they set beforehand. */
export type ClaimedBy = 'you' | 'budget';

export type ClaimOutcome =
  | { kind: 'sent'; at: number; text: string; sentMessageId: string; by: ClaimedBy }
  | { kind: 'practice'; at: number; text: string; by: ClaimedBy }
  | { kind: 'failed'; at: number; message: string }
  | { kind: 'refused'; at: number; reason: RefusalReason };

/** Someone a photo can be forwarded to. `phone` is digits only, country code first. */
export interface Recipient {
  name: string;
  phone: string;
}

export type ForwardOutcome =
  | { kind: 'forwarded'; at: number; to: string }
  | { kind: 'practice'; at: number; to: string }
  | { kind: 'failed'; at: number; to: string; message: string }
  | { kind: 'refused'; at: number; message: string };

/** One time a photo went to a friend, or would have in practice. */
export interface ForwardNote {
  to: string;
  /** Their number, digits only. Two people can share a name. */
  phone: string;
  at: number;
  practice: boolean;
}

export type RefusalReason =
  | 'prompt-not-open'
  | 'prompt-expired'
  | 'approval-reused'
  | 'approval-invalid'
  | 'group-not-watched'
  | 'item-gone'
  | 'already-claimed'
  | 'cannot-quote'
  | 'not-for-sale'
  | 'group-closed'
  | 'already-sent'
  | 'daily-limit'
  | 'no-text'
  | 'text-too-long';

export const REFUSAL_TEXT: Record<RefusalReason, string> = {
  'prompt-not-open': 'That prompt was already answered.',
  'prompt-expired': 'That prompt timed out before you answered.',
  'approval-reused': 'That approval was already used.',
  'approval-invalid': 'That approval did not come from a prompt.',
  'group-not-watched': 'This group is no longer being watched.',
  'item-gone': 'The seller removed this item.',
  'already-claimed': 'Someone else claimed it first.',
  'cannot-quote': 'The original message could not be read, so it cannot be replied to.',
  'not-for-sale': 'This is a summary of what was sold, not something for sale.',
  'group-closed': 'The group is closed, so only admins can post there. Nothing was sent.',
  'already-sent': 'You already answered for this item.',
  'daily-limit': 'You have reached your claim limit for today.',
  'no-text': 'Type what to reply first.',
  'text-too-long': 'That reply is too long to send as a claim.',
};

/** One posted figure, as the app sees it. Plain data, safe to send to the UI. */
export interface ItemView {
  id: string;
  ref: MessageRef;
  groupName: string;
  lotId: string;
  timestamp: number;
  imageId: string;
  status: ItemStatus;
  /** What the vision step thinks this is, wanted or not. */
  identified: string | null;
  /** Every figure in the photo. Empty until the photo has been checked. */
  figures: FigureView[];
  /** True when the seller wrote numbers on the photo. */
  numbered: boolean;
  sale: Sale;
  /** The strongest wanted figure, for naming the item. */
  best: BestMatch | null;
  note: string | null;
  /**
   * Why Dibs asked, replied by itself or left this alone, in one line. Set once
   * when the photo is checked and kept, so it can still be read afterwards.
   */
  why: string | null;
  /** Set when Dibs replied by itself for some of the figures and asked about the rest. */
  part: PartReply | null;
  availability: Availability;
  /**
   * The other buyer who claimed the whole photo, when WhatsApp said who. A
   * figure taken by its number out of a photo of several keeps its own.
   */
  buyer: Buyer | null;
  /** Something wanted here went to another buyer before you answered. */
  missed: boolean;
  promptState: PromptState | null;
  claim: ClaimOutcome | null;
  /** The friends this photo was forwarded to. */
  forwards: ForwardNote[];
  /**
   * Kept from before the app was last closed. Nothing said about it in the
   * group in between was seen, so it may have gone without Dibs knowing.
   */
  earlier: boolean;
}

export interface PromptView {
  id: string;
  itemId: string;
  openedAt: number;
  expiresAt: number;
  /** What Dibs would reply. The person can change it before sending. */
  suggestedText: string;
  /** True when the person opened this themselves from the feed. The card only shows what Dibs spotted. */
  asked: boolean;
}

export type AuditType =
  | 'prompt-opened'
  | 'prompt-declined'
  | 'prompt-expired'
  | 'prompt-withdrawn'
  | 'approved'
  | 'within-budget'
  | 'sent'
  | 'sent-by-itself'
  | 'limit-reached'
  | 'stopped'
  | 'practice-claim'
  | 'send-failed'
  | 'refused'
  | 'forwarded'
  | 'practice-forward'
  | 'forward-failed';

export interface AuditEntry {
  at: number;
  type: AuditType;
  itemId: string;
  groupId: string;
  detail: string;
  /** What the item was called when this happened, for reading the log later. */
  subject?: string;
}

export interface AuditLog {
  append(entry: AuditEntry): void;
  recent(limit: number): AuditEntry[];
}

export class MemoryAuditLog implements AuditLog {
  private readonly entries: AuditEntry[] = [];
  append(entry: AuditEntry): void {
    this.entries.push(entry);
  }
  recent(limit: number): AuditEntry[] {
    return this.entries.slice(-limit).reverse();
  }
  all(): readonly AuditEntry[] {
    return this.entries;
  }
}
