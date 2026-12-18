import { NotSentError, type TransportSender } from './transport.ts';
import { refKey, type AuditLog, type ForwardOutcome, type MessageRef, type Recipient } from './types.ts';

/**
 * The only path from "the person chose a friend" to "the photo was forwarded".
 *
 * It is the second and last holder of the transport's send half, next to
 * ClaimService. forwardFromUser() is called from one place: the handler for
 * the person's own click on a friend's name. Nothing that watches, classifies
 * or prompts holds this, so nothing forwards by itself.
 */

/** Forwards in one day. Well above what choosing friends by hand reaches, and a stop if something ever loops. */
export const MAX_FORWARDS_PER_DAY = 40;

export interface ForwardContext {
  mode: () => 'practice' | 'live';
  /** True when the original message is still held, so it can be forwarded as it was posted. */
  canForward: (ref: MessageRef) => boolean;
}

export interface ForwardServiceOptions {
  sender: TransportSender;
  context: ForwardContext;
  audit: AuditLog;
  now?: () => number;
  sendTimeoutMs?: number;
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** A number as WhatsApp wants it: digits only, country code first. Null if it cannot be one. */
export function cleanPhone(typed: string): string | null {
  const digits = typed.replace(/\D/g, '').replace(/^00/, '');
  return digits.length >= 8 && digits.length <= 15 ? digits : null;
}

export class ForwardService {
  private readonly sender: TransportSender;
  private readonly context: ForwardContext;
  private readonly audit: AuditLog;
  private readonly now: () => number;
  private readonly sendTimeoutMs: number;
  /**
   * One photo goes to one friend once. A second click is a slip, not a wish.
   * 'unsure' is a forward that failed in a way that may still have got through.
   */
  private readonly done = new Map<string, 'sent' | 'unsure'>();
  private readonly sentAt: number[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  constructor(options: ForwardServiceOptions) {
    this.sender = options.sender;
    this.context = options.context;
    this.audit = options.audit;
    this.now = options.now ?? Date.now;
    this.sendTimeoutMs = options.sendTimeoutMs ?? 20_000;
  }

  /**
   * Call this only from the handler for the person's own click on a friend.
   * Forwards run one at a time, in the order chosen.
   */
  forwardFromUser(item: { id: string; ref: MessageRef }, to: Recipient): Promise<ForwardOutcome> {
    const run = this.queue.then(() => this.run(item, to));
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async run(item: { id: string; ref: MessageRef }, to: Recipient): Promise<ForwardOutcome> {
    const phone = cleanPhone(to.phone);
    if (!phone) return this.refuse(item, `${to.name}'s number is not a full phone number. Fix it in Settings.`);
    const key = `${refKey(item.ref)}>${phone}`;
    const before = this.done.get(key);
    if (before === 'sent') return this.refuse(item, `You already forwarded this to ${to.name}.`);
    if (before === 'unsure') return this.refuse(item, `An earlier forward to ${to.name} may have gone through. Check WhatsApp before trying again.`);
    if (!this.context.canForward(item.ref)) return this.refuse(item, 'This photo is no longer held, so it cannot be forwarded from here.');

    if (this.context.mode() !== 'live') {
      this.done.set(key, 'sent');
      this.log(item, 'practice-forward', `Practice mode: would have forwarded it to ${to.name}. Nothing was sent.`);
      return { kind: 'practice', at: this.now(), to: to.name };
    }

    const today = dayOf(this.now());
    if (this.sentAt.filter((at) => dayOf(at) === today).length >= MAX_FORWARDS_PER_DAY) {
      return this.refuse(item, 'You have reached the limit on forwards for today.');
    }

    this.done.set(key, 'sent');
    this.sentAt.push(this.now());
    try {
      await withTimeout(this.sender.forwardMessage(item.ref, phone), this.sendTimeoutMs);
      this.log(item, 'forwarded', `Forwarded it to ${to.name}.`);
      return { kind: 'forwarded', at: this.now(), to: to.name };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (error instanceof NotSentError) {
        // Stopped before anything left, so it does not count and can be tried again.
        this.done.delete(key);
        this.sentAt.pop();
        return this.refuse(item, message);
      }
      // No retry: it may have gone through, and a friend does not need it twice.
      this.done.set(key, 'unsure');
      this.log(item, 'forward-failed', `It may not have reached ${to.name}: ${message}`);
      return { kind: 'failed', at: this.now(), to: to.name, message };
    }
  }

  private refuse(item: { id: string; ref: MessageRef }, message: string): ForwardOutcome {
    this.log(item, 'forward-failed', `Not forwarded. ${message}`);
    return { kind: 'refused', at: this.now(), message };
  }

  private log(item: { id: string; ref: MessageRef }, type: 'forwarded' | 'practice-forward' | 'forward-failed', detail: string): void {
    this.audit.append({ at: this.now(), type, itemId: item.id, groupId: item.ref.groupId, detail });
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
