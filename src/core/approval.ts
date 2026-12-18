import { cleanClaimText, MAX_CLAIM_LENGTH } from './listing.ts';
import type { GroupSettings } from './settings.ts';
import type { TransportSender } from './transport.ts';
import {
  refKey,
  type AuditLog,
  type Availability,
  type ClaimOutcome,
  type MessageRef,
  type PromptView,
  type RefusalReason,
} from './types.ts';

/**
 * The only path from "a figure was spotted" to "a reply was posted".
 *
 *   ApprovalGate  owns the open prompts and is the only thing that can mint an
 *                 Approval, which it does only in approveFromUser().
 *   Approval      is single-use, bound to one message, and carries the exact
 *                 text the person chose to send.
 *   ClaimService  is the only holder of the transport's send half, and it will
 *                 not send without a genuine, unused Approval.
 *
 * Nothing else in the app can post to a group, so a bug in spotting or
 * prompting can show a wrong prompt but cannot claim anything.
 */

const MINT = Symbol('approval-mint');
const genuine = new WeakSet<Approval>();

export class Approval {
  readonly promptId: string;
  readonly itemId: string;
  readonly ref: MessageRef;
  /** Exactly what the person chose to reply. */
  readonly text: string;

  constructor(mint: symbol, prompt: OpenPrompt, text: string) {
    if (mint !== MINT) throw new Error('Approvals can only be created by ApprovalGate.approveFromUser().');
    this.promptId = prompt.id;
    this.itemId = prompt.itemId;
    this.ref = { ...prompt.ref };
    this.text = text;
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
  openPrompt(item: { id: string; ref: MessageRef }, suggestedText: string, asked = false): PromptView {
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
    this.log('prompt-opened', prompt, asked ? 'You opened a reply from the feed.' : `Asked whether to reply "${suggestedText}".`);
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
    return { ok: true, approval: new Approval(MINT, prompt, reply) };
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

export interface ClaimServiceOptions {
  sender: TransportSender;
  context: ClaimContext;
  audit: AuditLog;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  sendTimeoutMs?: number;
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export class ClaimService {
  private readonly sender: TransportSender;
  private readonly context: ClaimContext;
  private readonly audit: AuditLog;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly sendTimeoutMs: number;
  private readonly used = new WeakSet<Approval>();
  /** Items an approval was already acted on for. One item, one reply, ever. */
  private readonly answered = new Set<string>();
  private readonly sentAt: number[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: ClaimServiceOptions) {
    this.sender = options.sender;
    this.context = options.context;
    this.audit = options.audit;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.sendTimeoutMs = options.sendTimeoutMs ?? 15_000;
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
    if (this.answered.has(key)) return this.refuse(approval, 'already-sent');

    const blocked = this.blockedBy(approval);
    if (blocked) return this.refuse(approval, blocked);

    const limits = this.context.limits();
    const today = dayOf(this.now());
    if (this.sentAt.filter((at) => dayOf(at) === today).length >= limits.maxClaimsPerDay) {
      return this.refuse(approval, 'daily-limit');
    }

    // Space claims out. The item may be taken while waiting, so check again.
    const last = this.sentAt.at(-1);
    const wait = last === undefined ? 0 : last + limits.minGapMs - this.now();
    if (wait > 0) {
      await this.sleep(wait);
      const blockedAfterWait = this.blockedBy(approval);
      if (blockedAfterWait) return this.refuse(approval, blockedAfterWait);
    }

    this.answered.add(key);
    const { text } = approval;

    if (this.context.mode() !== 'live') {
      const outcome: ClaimOutcome = { kind: 'practice', at: this.now(), text };
      this.log(approval, 'practice-claim', `Practice mode: would have replied "${text}". Nothing was sent.`);
      return outcome;
    }

    this.sentAt.push(this.now());
    try {
      const sent = await withTimeout(this.sender.sendQuotedText(ref, text), this.sendTimeoutMs);
      this.log(approval, 'sent', `Replied "${text}" to the item.`);
      return { kind: 'sent', at: this.now(), text, sentMessageId: sent.messageId };
    } catch (error) {
      // No retry: the reply may have gone through, and a second one would look like spam.
      const message = error instanceof Error ? error.message : String(error);
      this.log(approval, 'send-failed', `The reply may not have been posted: ${message}`);
      return { kind: 'failed', at: this.now(), message };
    }
  }

  private blockedBy(approval: Approval): RefusalReason | null {
    const group = this.context.group(approval.ref.groupId);
    if (!group?.watching) return 'group-not-watched';
    const availability = this.context.availability(approval.ref);
    if (availability === 'removed' || availability === 'unknown') return 'item-gone';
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
