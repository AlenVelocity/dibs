import { NotSentError, type Transport } from './transport.ts';
import { refKey, type Buyer, type GroupInfo, type ItemImage, type MessageRef, type TransportEvent } from './types.ts';

/** One step of a recorded or made-up sale, timed from the start of the replay. */
export type ScenarioStep = { atMs: number } & (
  | {
      type: 'item';
      groupId: string;
      messageId: string;
      senderId: string;
      /** Key into the image set passed to play(). */
      image: string;
      caption?: string;
      /** False to replay it as history. Defaults to true. */
      live?: boolean;
      /** False to simulate a message that arrived unreadable. Defaults to true. */
      quotable?: boolean;
    }
  | { type: 'reply'; groupId: string; senderId: string; quotes: string | null; text: string; fromMe?: boolean; who?: Buyer }
  | { type: 'revoked'; groupId: string; messageId: string }
  | { type: 'edited'; groupId: string; messageId: string; caption: string }
);

export interface SentReply {
  ref: MessageRef;
  text: string;
  at: number;
  messageId: string;
}

export interface SentForward {
  ref: MessageRef;
  phone: string;
  at: number;
  messageId: string;
}

export interface MockTransportOptions {
  groups: GroupInfo[];
  now?: () => number;
  /** Echo our own replies back as events, the way a real chat does. */
  echo?: boolean;
}

/**
 * A stand-in for WhatsApp. It replays scenarios as events and records what
 * would have been sent, so the whole app can run without an account.
 */
export class MockTransport implements Transport {
  readonly kind = 'mock' as const;
  readonly sent: SentReply[] = [];
  readonly forwarded: SentForward[] = [];
  private readonly groups: GroupInfo[];
  private readonly now: () => number;
  private readonly echo: boolean;
  private readonly listeners = new Set<(event: TransportEvent) => void>();
  private readonly quotable = new Set<string>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private nextSendError: { message: string; certain: boolean } | null = null;
  /** Groups where only admins can post just now, as a sale group is between sales. */
  readonly closed = new Set<string>();

  constructor(options: MockTransportOptions) {
    this.groups = options.groups;
    this.now = options.now ?? Date.now;
    this.echo = options.echo ?? true;
  }

  async start(): Promise<void> {
    this.emit({ type: 'connection', state: 'open' });
  }

  async stop(): Promise<void> {
    this.cancel();
    this.emit({ type: 'connection', state: 'closed' });
  }

  subscribe(listener: (event: TransportEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async listGroups(): Promise<GroupInfo[]> {
    return this.groups.map((group) => ({ ...group }));
  }

  canQuote(ref: MessageRef): boolean {
    return this.quotable.has(refKey(ref));
  }

  /** Makes a photo from an earlier launch quotable again, the way a kept original does for WhatsApp. */
  keep(ref: MessageRef): void {
    this.quotable.add(refKey(ref));
  }

  async closedToMe(groupId: string): Promise<boolean> {
    return this.closed.has(groupId);
  }

  async sendQuotedText(ref: MessageRef, text: string): Promise<{ messageId: string }> {
    if (this.nextSendError) {
      const { message, certain } = this.nextSendError;
      this.nextSendError = null;
      throw certain ? new NotSentError(message) : new Error(message);
    }
    if (!this.canQuote(ref)) throw new Error('The original message is not available to quote.');
    const reply: SentReply = { ref: { ...ref }, text, at: this.now(), messageId: `mock-sent-${this.sent.length + 1}` };
    this.sent.push(reply);
    if (this.echo) {
      this.emit({
        type: 'reply',
        groupId: ref.groupId,
        senderId: 'me',
        fromMe: true,
        quotedMessageId: ref.messageId,
        text,
        timestamp: reply.at,
      });
    }
    return { messageId: reply.messageId };
  }

  async forwardMessage(ref: MessageRef, phone: string): Promise<{ messageId: string }> {
    if (this.nextSendError) {
      const { message, certain } = this.nextSendError;
      this.nextSendError = null;
      throw certain ? new NotSentError(message) : new Error(message);
    }
    if (!this.canQuote(ref)) throw new NotSentError('The original message is not available to forward.');
    const forward: SentForward = { ref: { ...ref }, phone, at: this.now(), messageId: `mock-forward-${this.forwarded.length + 1}` };
    this.forwarded.push(forward);
    return { messageId: forward.messageId };
  }

  /** Makes the next send fail. `certain` means it fails before anything leaves. */
  failNextSend(message: string, certain = false): void {
    this.nextSendError = { message, certain };
  }

  emit(event: TransportEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  /** Emits one step right now. */
  step(step: ScenarioStep, images: ReadonlyMap<string, ItemImage>): void {
    const timestamp = this.now();
    switch (step.type) {
      case 'item': {
        const image = images.get(step.image);
        if (!image) throw new Error(`Scenario refers to an unknown image "${step.image}".`);
        const ref = { groupId: step.groupId, messageId: step.messageId, senderId: step.senderId };
        if (step.quotable !== false) this.quotable.add(refKey(ref));
        this.emit({ type: 'item', ref, timestamp, live: step.live !== false, image, ...(step.caption ? { caption: step.caption } : {}) });
        return;
      }
      case 'reply':
        this.emit({
          type: 'reply',
          groupId: step.groupId,
          senderId: step.senderId,
          fromMe: step.fromMe === true,
          quotedMessageId: step.quotes,
          text: step.text,
          timestamp,
          ...(step.who ? { who: { ...step.who } } : {}),
        });
        return;
      case 'revoked':
        this.emit({ type: 'revoked', groupId: step.groupId, messageId: step.messageId });
        return;
      case 'edited':
        this.emit({ type: 'edited', groupId: step.groupId, messageId: step.messageId, caption: step.caption });
        return;
    }
  }

  /** Replays a scenario in real time. `speed` 2 plays it twice as fast. */
  play(steps: ScenarioStep[], images: ReadonlyMap<string, ItemImage>, speed = 1): Promise<void> {
    return new Promise((resolve) => {
      if (steps.length === 0) return resolve();
      let remaining = steps.length;
      for (const step of steps) {
        const timer = setTimeout(() => {
          this.timers.delete(timer);
          this.step(step, images);
          remaining -= 1;
          if (remaining === 0) resolve();
        }, step.atMs / speed);
        this.timers.add(timer);
      }
    });
  }

  cancel(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.timers.clear();
  }
}
