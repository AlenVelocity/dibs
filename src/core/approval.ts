import { cleanClaimText, MAX_CLAIM_LENGTH } from './listing.ts';
import type { GroupSettings } from './settings.ts';
import { localDay } from './spend.ts';
import type { TransportSender } from './transport.ts';
import {
  refKey,
  type AuditLog,
  type Availability,
  type ClaimedBy,
  type ClaimOutcome,
  type MessageRef,
  type PromptView,
  type RefusalReason,
} from './types.ts';

/**
 * The only path from "a figure was spotted" to "a reply was posted".
 *
 *   ApprovalGate  owns the open prompts and is the only thing that can mint an
 *                 Approval. It does so in two places: approveFromUser(), for
 *                 the person's own press, and approveWithinBudget(), for a
 *                 budget the person set beforehand.
 *   Approval      is single-use, bound to one message, and carries the exact
 *                 text to send and which of the two it came from.
 *   ClaimService  is the only holder of the transport's send half, and it will
 *                 not send without a genuine, unused Approval.
 *
 * Nothing else in the app can post to a group. Without a budget, a bug in
 * spotting or prompting can show a wrong prompt but cannot claim anything.
 * With one, the rule in budget.ts decides, and what it may claim is bounded by
 * the series' price, the day's spending limit, the daily claim limit and the
 * checks ClaimService makes itself.
 *
 * A photo gets one reply. The one exception is a numbered photo where Dibs
 * replied by itself for the figures within their price: the person may then
 * answer once for the rest.
 */

const MINT = Symbol('approval-mint');
const genuine = new WeakSet<Approval>();

export class Approval {
  readonly promptId: string;
  readonly itemId: string;
  readonly ref: MessageRef;
  /** Exactly what is replied: what the person chose, or the claim their budget allows. */
  readonly text: string;
  readonly by: ClaimedBy;
  /** True when it answers for some of the figures in the photo and leaves the rest to the person. */
  readonly partial: boolean;

  constructor(mint: symbol, prompt: Pick<OpenPrompt, 'id' | 'itemId' | 'ref'>, text: string, by: ClaimedBy, partial = false) {
    if (mint !== MINT) throw new Error('Approvals can only be created by ApprovalGate.');
    this.promptId = prompt.id;
    this.itemId = prompt.itemId;
    this.ref = { ...prompt.ref };
    this.text = text;
    this.by = by;
    this.partial = partial;
    genuine.add(this);
    Object.freeze(this);
  }
}

interface OpenPrompt extends PromptView {
  ref: MessageRef;
}

export type ApproveResult =
  | { ok: true; approval: Approval }
  | { ok: false; reason: RefusalReason; itemId: string | null; stillOpen?: boolean };

export interface ApprovalGateOptions {
  audit: AuditLog;
  timeoutMs: () => number;
  now?: () => number;
}

export class ApprovalGate {
  private readonly audit: AuditLog;
  private readonly timeoutMs: () => number;
  private readonly now: () => number;
  private readonly open = new Map<string, OpenPrompt>();
  private counter = 0;

  constructor(options: ApprovalGateOptions) {
    this.audit = options.audit;
    this.timeoutMs = options.timeoutMs;
    this.now = options.now ?? Date.now;
  }

  /** Shows a prompt for one item. Opening a prompt approves nothing. */
  openPrompt(item: { id: string; ref: MessageRef; why?: string | null }, suggestedText: string, asked = false): PromptView {
    const existing = [...this.open.values()].find((prompt) => prompt.itemId === item.id);
    if (existing) return view(existing);

    const openedAt = this.now();
    this.counter += 1;
    const prompt: OpenPrompt = {
      id: `p${openedAt.toString(36)}-${this.counter}`,
      itemId: item.id,
      ref: { ...item.ref },
      openedAt,
      expiresAt: openedAt + this.timeoutMs(),
      suggestedText,
      asked,
    };
    this.open.set(prompt.id, prompt);
    // When a rule of the person's own is why Dibs is asking, the record says which.
    const why = item.why ? `${item.why} ` : '';
    this.log('prompt-opened', prompt, asked ? 'You opened a reply from the feed.' : `${why}Asked whether to reply "${suggestedText}".`);
    return view(prompt);
  }

  /** Changes what an open prompt offers to reply, e.g. after a figure in the photo was taken. */
  suggest(itemId: string, suggestedText: string): void {
    const prompt = [...this.open.values()].find((candidate) => candidate.itemId === itemId);
    if (prompt) prompt.suggestedText = suggestedText;
  }

  openPrompts(): PromptView[] {
    return [...this.open.values()].map(view);
  }

  /** The person said no. Nothing is sent. */
  decline(promptId: string, why = 'You skipped it. Nothing was sent.'): PromptView | null {
    const prompt = this.take(promptId);
    if (!prompt) return null;
    this.log('prompt-declined', prompt, why);
    return view(prompt);
  }

  /** The item stopped being available while the prompt was showing. */
  withdraw(itemId: string, why: string): PromptView | null {
    const prompt = [...this.open.values()].find((candidate) => candidate.itemId === itemId);
    if (!prompt) return null;
    this.open.delete(prompt.id);
    this.log('prompt-withdrawn', prompt, why);
    return view(prompt);
  }

  /** Closes prompts that ran out of time. Returns the ones it closed. */
  sweep(): PromptView[] {
    const now = this.now();
    const expired = [...this.open.values()].filter((prompt) => prompt.expiresAt <= now);
    for (const prompt of expired) {
      this.open.delete(prompt.id);
      this.log('prompt-expired', prompt, 'No answer in time. Nothing was sent.');
    }
    return expired.map(view);
  }

  /**
   * Call this only from the handler for the person's own click or key press.
   * It closes the prompt and returns the one Approval that prompt can produce.
   * `text` is what the person typed in the reply box; leaving it out sends the
   * suggestion as shown. Unusable text leaves the prompt open to be corrected.
   */
  approveFromUser(promptId: string, text?: string): ApproveResult {
    const prompt = this.open.get(promptId);
    if (!prompt) return { ok: false, reason: 'prompt-not-open', itemId: null };
    const reply = cleanClaimText(text ?? prompt.suggestedText);
    if (prompt.expiresAt > this.now()) {
      if (!reply) return { ok: false, reason: 'no-text', itemId: prompt.itemId, stillOpen: true };
      if (reply.length > MAX_CLAIM_LENGTH) return { ok: false, reason: 'text-too-long', itemId: prompt.itemId, stillOpen: true };
    }
    this.open.delete(promptId);
    if (prompt.expiresAt <= this.now()) {
      this.log('prompt-expired', prompt, 'Answered after the time ran out. Nothing was sent.');
      return { ok: false, reason: 'prompt-expired', itemId: prompt.itemId };
    }
    this.log('approved', prompt, `You chose to reply "${reply}".`);
    return { ok: true, approval: new Approval(MINT, prompt, reply, 'you') };
  }

  /**
   * Call this only for a figure the rule in budget.ts found within a price
   * the person set. No prompt is shown: the price is their answer, given
   * beforehand. `partial` says the reply names some of the figures and the
   * person will be asked about the rest. Returns null, and so sends nothing,
   * if the reply is not usable.
   */
  approveWithinBudget(item: { id: string; ref: MessageRef }, text: string, partial = false): Approval | null {
    const reply = cleanClaimText(text);
    if (!reply || reply.length > MAX_CLAIM_LENGTH) return null;
    // A question already open about the same item is closed: Dibs is answering it.
    this.withdraw(item.id, 'It was within your price, so Dibs replied without asking.');
    this.counter += 1;
    const standing = { id: `b${this.now().toString(36)}-${this.counter}`, itemId: item.id, ref: { ...item.ref } };
    return new Approval(MINT, standing, reply, 'budget', partial);
  }

  private take(promptId: string): OpenPrompt | null {
    const prompt = this.open.get(promptId);
    if (!prompt) return null;
    this.open.delete(promptId);
    return prompt;
  }

  private log(type: 'prompt-opened' | 'prompt-declined' | 'prompt-withdrawn' | 'prompt-expired' | 'approved', prompt: OpenPrompt, detail: string): void {
    this.audit.append({ at: this.now(), type, itemId: prompt.itemId, groupId: prompt.ref.groupId, detail });
  }
}

const view = (prompt: OpenPrompt): PromptView => ({
  id: prompt.id,
  itemId: prompt.itemId,
  openedAt: prompt.openedAt,
  expiresAt: prompt.expiresAt,
  suggestedText: prompt.suggestedText,
  asked: prompt.asked,
});

export interface ClaimContext {
  mode: () => 'practice' | 'live';
  group: (groupId: string) => GroupSettings | undefined;
  availability: (ref: MessageRef) => Availability | 'unknown';
  canQuote: (ref: MessageRef) => boolean;
  limits: () => { minGapMs: number; maxClaimsPerDay: number };
}

/** Where the times of posted replies are kept, so the day's count survives the app being closed. */
export interface SentTimes {
  load(): number[];
  save(times: number[]): void;
}

export interface ClaimServiceOptions {
  sender: TransportSender;
  context: ClaimContext;
  audit: AuditLog;
  /** Without it the count is held in memory and starts again with the app. */
  sentTimes?: SentTimes;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  sendTimeoutMs?: number;
}

export class ClaimService {
  private readonly sender: TransportSender;
  private readonly context: ClaimContext;
  private readonly audit: AuditLog;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly sendTimeoutMs: number;
  private readonly used = new WeakSet<Approval>();
  /** The replies each item has had. One item, one reply, but for the rest of a photo Dibs answered part of. */
  private readonly answered = new Map<string, { by: Approval['by']; partial: boolean }[]>();
  private readonly sentTimes: SentTimes | null;
  private sentAt: number[];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: ClaimServiceOptions) {
    this.sender = options.sender;
    this.context = options.context;
    this.audit = options.audit;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.sendTimeoutMs = options.sendTimeoutMs ?? 15_000;
    this.sentTimes = options.sentTimes ?? null;
    this.sentAt = [...(this.sentTimes?.load() ?? [])].sort((a, b) => a - b);
  }

  /** Replies posted today, the person's own and the ones Dibs sent by itself. A day is the person's own, midnight to midnight. */
  claimsToday(): number {
    const today = localDay(this.now());
    return this.sentAt.filter((at) => localDay(at) === today).length;
  }

  /** Acts on one approval. Claims run one at a time, in the order approved. */
  execute(approval: Approval): Promise<ClaimOutcome> {
    const run = this.queue.then(() => this.run(approval));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async run(approval: Approval): Promise<ClaimOutcome> {
    if (!(approval instanceof Approval) || !genuine.has(approval)) return this.refuse(approval, 'approval-invalid');
    if (this.used.has(approval)) return this.refuse(approval, 'approval-reused');
    this.used.add(approval);

    const { ref } = approval;
    const key = refKey(ref);
    const before = this.answered.get(key) ?? [];
    // Dibs never adds a reply of its own to one that is there. The person may add one, to a reply Dibs made for part of the photo.
    if (before.length > 0 && (approval.by === 'budget' || before.some((reply) => reply.by === 'you' || !reply.partial))) {
      return this.refuse(approval, 'already-sent');
    }

    const blocked = this.blockedBy(approval);
    if (blocked) return this.refuse(approval, blocked);

    const limits = this.context.limits();
    if (this.claimsToday() >= limits.maxClaimsPerDay) return this.refuse(approval, 'daily-limit');

    // Space claims out. The item may be taken while waiting, so check again.
    const last = this.sentAt.at(-1);
    const wait = last === undefined ? 0 : last + limits.minGapMs - this.now();
    if (wait > 0) {
      await this.sleep(wait);
      const blockedAfterWait = this.blockedBy(approval);
      if (blockedAfterWait) return this.refuse(approval, blockedAfterWait);
    }

    // A closed group takes no replies. Stop here, before the photo counts as answered, so it can
    // still be replied to once the group opens. Nothing is kept to send later.
    if (this.context.mode() === 'live' && (await this.sender.closedToMe?.(ref.groupId))) {
      const blockedSince = this.blockedBy(approval);
      return this.refuse(approval, blockedSince ?? 'group-closed');
    }
    const blockedNow = this.blockedBy(approval);
    if (blockedNow) return this.refuse(approval, blockedNow);

    this.answered.set(key, [...before, { by: approval.by, partial: approval.partial }]);
    const { text, by } = approval;
    // A reply Dibs sends by itself is written to the log by whoever asked for it, in one line with what it cost.
    const own = by === 'you';

    if (this.context.mode() !== 'live') {
      const outcome: ClaimOutcome = { kind: 'practice', at: this.now(), text, by };
      if (own) this.log(approval, 'practice-claim', `Practice mode: would have replied "${text}". Nothing was sent.`);
      return outcome;
    }

    this.noteSent();
    try {
      const sent = await withTimeout(this.sender.sendQuotedText(ref, text), this.sendTimeoutMs);
      if (own) this.log(approval, 'sent', `Replied "${text}" to the item.`);
      return { kind: 'sent', at: this.now(), text, sentMessageId: sent.messageId, by };
    } catch (error) {
      // No retry: the reply may have gone through, and a second one would look like spam.
      const message = error instanceof Error ? error.message : String(error);
      this.log(approval, 'send-failed', `The reply may not have been posted: ${message}`);
      return { kind: 'failed', at: this.now(), message };
    }
  }

  /** Counts a reply before it is sent, and keeps the count for the next time the app is opened. */
  private noteSent(): void {
    const now = this.now();
    // Two days is enough to count today wherever midnight falls.
    this.sentAt = [...this.sentAt.filter((at) => now - at < 48 * 3600_000), now];
    try {
      this.sentTimes?.save(this.sentAt);
    } catch {
      // A disk that is full must not stop a reply the person asked for. The count is still held in memory.
    }
  }

  private blockedBy(approval: Approval): RefusalReason | null {
    const group = this.context.group(approval.ref.groupId);
    if (!group?.watching) return 'group-not-watched';
    const availability = this.context.availability(approval.ref);
    if (availability === 'removed' || availability === 'unknown') return 'item-gone';
    if (availability === 'not-for-sale') return 'not-for-sale';
    if (availability !== 'open') return 'already-claimed';
    if (!this.context.canQuote(approval.ref)) return 'cannot-quote';
    return null;
  }

  private refuse(approval: Approval, reason: RefusalReason): ClaimOutcome {
    if (approval instanceof Approval) this.log(approval, 'refused', `Not sent: ${reason}.`);
    return { kind: 'refused', at: this.now(), reason };
  }

  private log(approval: Approval, type: 'sent' | 'practice-claim' | 'send-failed' | 'refused', detail: string): void {
    this.audit.append({ at: this.now(), type, itemId: approval.itemId, groupId: approval.ref.groupId, detail });
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No confirmation from WhatsApp in time.')), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}
