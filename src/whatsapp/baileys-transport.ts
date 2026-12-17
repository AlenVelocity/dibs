import type { proto, WAMessage, WAMessageKey } from 'baileys';
import type { Transport } from '../core/transport.ts';
import { refKey, type ConnectionState, type GroupInfo, type MessageRef, type TransportEvent } from '../core/types.ts';

/** The events this transport listens to, in the shape Baileys delivers them. */
export interface WaEvents {
  'connection.update': { connection?: 'open' | 'connecting' | 'close'; lastDisconnect?: { error?: unknown } };
  'messages.upsert': { messages: WAMessage[]; type: 'append' | 'notify' };
  'messages.update': { key: WAMessageKey; update: Partial<WAMessage> }[];
  'messages.delete': { keys: WAMessageKey[] } | { jid: string; all: true };
  'groups.upsert': unknown;
  'groups.update': unknown;
}

/** The few things this transport needs from a Baileys socket. Tests pass a fake. */
export interface WaSocket {
  on<E extends keyof WaEvents>(event: E, listener: (data: WaEvents[E]) => void): void;
  /** Starts connecting. The socket reconnects by itself after a drop. */
  connect(): Promise<void>;
  /** Closes for good. */
  destroy(): Promise<void>;
  /** Removes this device from the account's linked devices. */
  logout(): Promise<void>;
  listGroups(): Promise<GroupInfo[]>;
  download(message: WAMessage): Promise<Uint8Array>;
  sendQuoted(groupId: string, text: string, quoted: WAMessage): Promise<string | null>;
}

export interface BaileysTransportOptions {
  /** Makes a socket that has not started connecting yet. */
  open: () => Promise<WaSocket>;
  /** Only groups this returns true for are read at all. Photos from the rest are never downloaded. */
  wants: (groupId: string) => boolean;
  /** False keeps the connection read-only: nothing can be posted through it. */
  sending: boolean;
  now?: () => number;
  onGroups?: (groups: GroupInfo[]) => void;
  /** The phone removed this linked device, so it has to be linked again. */
  onLoggedOut?: () => void;
}

// Values of proto.Message.ProtocolMessage.Type and proto.WebMessageInfo.StubType.
const PROTOCOL_REVOKE = 0;
const PROTOCOL_EDIT = 14;
const STUB_REVOKE = 1;
const LOGGED_OUT = 401;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const KEPT_FOR_QUOTING = 1500;

const isGroup = (jid: string | null | undefined): jid is string => typeof jid === 'string' && jid.endsWith('@g.us');

/** Opens the wrappers WhatsApp puts around disappearing, view-once and captioned-file messages. */
function unwrap(message: proto.IMessage | null | undefined): proto.IMessage | null {
  let current = message ?? null;
  for (let depth = 0; current && depth < 5; depth += 1) {
    const inner =
      current.ephemeralMessage?.message ??
      current.viewOnceMessage?.message ??
      current.viewOnceMessageV2?.message ??
      current.viewOnceMessageV2Extension?.message ??
      current.documentWithCaptionMessage?.message;
    if (!inner) break;
    current = inner;
  }
  return current;
}

const seconds = (value: unknown): number => {
  if (typeof value === 'number') return value;
  const parsed = Number(value == null ? Number.NaN : String(value));
  return Number.isFinite(parsed) ? parsed : 0;
};

const statusCode = (error: unknown): number | undefined =>
  (error as { output?: { statusCode?: number } } | undefined)?.output?.statusCode;

/** A photo, or an image sent as a file. */
function imageOf(content: proto.IMessage): { mime: string; caption: string | undefined; bytes: number } | null {
  const photo = content.imageMessage;
  if (photo) return { mime: photo.mimetype ?? 'image/jpeg', caption: photo.caption ?? undefined, bytes: seconds(photo.fileLength) };
  const file = content.documentMessage;
  if (file?.mimetype?.startsWith('image/')) {
    return { mime: file.mimetype, caption: file.caption ?? undefined, bytes: seconds(file.fileLength) };
  }
  return null;
}

const captionOf = (content: proto.IMessage | null): string | null =>
  content?.imageMessage?.caption ?? content?.documentMessage?.caption ?? content?.extendedTextMessage?.text ?? content?.conversation ?? null;

/**
 * WhatsApp, through Baileys. It turns what arrives in the watched groups into
 * the same events the practice transport makes, and it never marks anything
 * as read or shows the account as online.
 */
export class BaileysTransport implements Transport {
  readonly kind = 'whatsapp' as const;
  private readonly options: BaileysTransportOptions;
  private readonly now: () => number;
  private readonly listeners = new Set<(event: TransportEvent) => void>();
  /** Original messages, kept so a reply can quote the exact item. */
  private readonly originals = new Map<string, WAMessage>();
  /** One queue per group, so a claim is never reported before the photo it answers. */
  private readonly tails = new Map<string, Promise<void>>();
  private socket: WaSocket | null = null;
  private state: ConnectionState = 'idle';
  private groups: GroupInfo[] = [];

  constructor(options: BaileysTransportOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  async start(): Promise<void> {
    if (this.socket) return;
    this.setState('connecting');
    const socket = await this.options.open();
    this.socket = socket;
    const mine = <Data>(handler: (data: Data) => void) => (data: Data) => {
      // A socket that was stopped may still deliver what it had buffered.
      if (this.socket === socket) handler(data);
    };

    socket.on(
      'connection.update',
      mine((update) => {
        if (update.connection === 'open') {
          this.setState('open');
          void this.refreshGroups(socket);
        } else if (update.connection === 'connecting') {
          this.setState('connecting');
        } else if (update.connection === 'close') {
          this.setState('closed');
          if (statusCode(update.lastDisconnect?.error) === LOGGED_OUT) this.options.onLoggedOut?.();
        }
      }),
    );
    socket.on(
      'messages.upsert',
      mine(({ messages, type }) => {
        for (const message of messages) this.onMessage(socket, message, type === 'notify');
      }),
    );
    socket.on(
      'messages.update',
      mine((updates) => {
        for (const { key, update } of updates) {
          if (!isGroup(key.remoteJid) || !key.id || !this.options.wants(key.remoteJid)) continue;
          const groupId = key.remoteJid;
          const messageId = key.id;
          if (update.message === null || update.messageStubType === STUB_REVOKE) {
            this.inOrder(groupId, () => this.emit({ type: 'revoked', groupId, messageId }));
            continue;
          }
          const caption = captionOf(unwrap(update.message?.editedMessage?.message));
          if (caption !== null) this.inOrder(groupId, () => this.emit({ type: 'edited', groupId, messageId, caption }));
        }
      }),
    );
    socket.on(
      'messages.delete',
      mine((deleted) => {
        if (!('keys' in deleted)) return;
        for (const key of deleted.keys) {
          if (!isGroup(key.remoteJid) || !key.id || !this.options.wants(key.remoteJid)) continue;
          const groupId = key.remoteJid;
          const messageId = key.id;
          this.inOrder(groupId, () => this.emit({ type: 'revoked', groupId, messageId }));
        }
      }),
    );
    socket.on('groups.upsert', mine(() => void this.refreshGroups(socket)));
    socket.on('groups.update', mine(() => void this.refreshGroups(socket)));

    // Not awaited: with no network this keeps retrying, and the state above tells the story.
    void socket.connect().catch(() => {
      if (this.socket === socket) this.setState('closed');
    });
  }

  async stop(): Promise<void> {
    const socket = this.socket;
    this.socket = null;
    if (socket) await socket.destroy().catch(() => {});
    this.setState('closed');
  }

  /** Removes this device from the account on WhatsApp's side, where it can still be reached. */
  async unlink(): Promise<void> {
    const socket = this.socket;
    if (!socket || this.state !== 'open') return;
    await socket.logout().catch(() => {});
  }

  subscribe(listener: (event: TransportEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async listGroups(): Promise<GroupInfo[]> {
    return this.groups.map((group) => ({ ...group }));
  }

  canQuote(ref: MessageRef): boolean {
    return this.originals.has(refKey(ref));
  }

  async sendQuotedText(ref: MessageRef, text: string): Promise<{ messageId: string }> {
    if (!this.options.sending) throw new Error('This build only reads from WhatsApp. Nothing was posted.');
    const original = this.originals.get(refKey(ref));
    if (!original) throw new Error('The original message is not available to quote.');
    if (!this.socket || this.state !== 'open') throw new Error('WhatsApp is not connected right now.');
    const messageId = await this.socket.sendQuoted(ref.groupId, text, original);
    if (!messageId) throw new Error('WhatsApp did not confirm the reply.');
    return { messageId };
  }

  /** Resolves once everything received so far has been reported. For tests. */
  async settled(): Promise<void> {
    while (this.tails.size > 0) await Promise.all([...this.tails.values()]);
  }

  private onMessage(socket: WaSocket, message: WAMessage, live: boolean): void {
    const groupId = message.key.remoteJid;
    const messageId = message.key.id;
    // Personal chats, and groups that are not switched on, are not looked at.
    if (!isGroup(groupId) || !messageId || !this.options.wants(groupId)) return;
    const content = unwrap(message.message);
    if (!content) return;
    const fromMe = message.key.fromMe === true;
    const senderId = message.key.participant ?? (fromMe ? 'me' : '');
    const timestamp = seconds(message.messageTimestamp) * 1000 || this.now();

    const protocol = content.protocolMessage;
    if (protocol) {
      const target = protocol.key?.id;
      if (!target) return;
      if (protocol.type === PROTOCOL_REVOKE) {
        this.inOrder(groupId, () => this.emit({ type: 'revoked', groupId, messageId: target }));
      } else if (protocol.type === PROTOCOL_EDIT) {
        const caption = captionOf(unwrap(protocol.editedMessage));
        if (caption !== null) this.inOrder(groupId, () => this.emit({ type: 'edited', groupId, messageId: target, caption }));
      }
      return;
    }

    const image = imageOf(content);
    if (image) {
      // Your own photos are things you are selling, not things to claim.
      if (fromMe || image.bytes > MAX_IMAGE_BYTES) return;
      const ref: MessageRef = { groupId, messageId, senderId };
      this.remember(ref, message);
      // Old photos are reported without their picture: the engine only counts them.
      const bytes = live ? socket.download(message).catch(() => null) : Promise.resolve(null);
      this.inOrder(groupId, async () => {
        const downloaded = await bytes;
        if (live && !downloaded) return;
        this.emit({
          type: 'item',
          ref,
          timestamp,
          live,
          image: { mime: image.mime.split(';')[0]!.trim(), bytes: downloaded ?? new Uint8Array() },
          caption: image.caption,
        });
      });
      return;
    }

    const text = content.extendedTextMessage?.text ?? content.conversation;
    if (typeof text !== 'string' || !text.trim()) return;
    const quotedMessageId = content.extendedTextMessage?.contextInfo?.stanzaId ?? null;
    this.inOrder(groupId, () => this.emit({ type: 'reply', groupId, senderId, fromMe, quotedMessageId, text, timestamp }));
  }

  private remember(ref: MessageRef, message: WAMessage): void {
    this.originals.set(refKey(ref), message);
    if (this.originals.size > KEPT_FOR_QUOTING) this.originals.delete(this.originals.keys().next().value as string);
  }

  private async refreshGroups(socket: WaSocket): Promise<void> {
    try {
      const groups = await socket.listGroups();
      if (this.socket !== socket) return;
      this.groups = groups.sort((a, b) => a.name.localeCompare(b.name));
      this.options.onGroups?.(this.groups.map((group) => ({ ...group })));
    } catch {
      // The list stays as it was and is asked for again on the next change.
    }
  }

  private inOrder(groupId: string, work: () => void | Promise<void>): void {
    const tail = (this.tails.get(groupId) ?? Promise.resolve()).then(work).catch(() => {});
    this.tails.set(groupId, tail);
    void tail.then(() => {
      if (this.tails.get(groupId) === tail) this.tails.delete(groupId);
    });
  }

  private setState(state: ConnectionState): void {
    if (this.state === state) return;
    this.state = state;
    this.emit({ type: 'connection', state });
  }

  private emit(event: TransportEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }
}
