import type { proto, WAMessage, WAMessageKey } from 'baileys';
import type { Person } from '../core/people.ts';
import { NotSentError, type Transport } from '../core/transport.ts';
import { refKey, type Buyer, type ConnectionState, type GroupInfo, type MessageRef, type TransportEvent } from '../core/types.ts';

/** The events this transport listens to, in the shape Baileys delivers them. */
export interface WaEvents {
  'connection.update': { connection?: 'open' | 'connecting' | 'close'; lastDisconnect?: { error?: unknown } };
  'messages.upsert': { messages: WAMessage[]; type: 'append' | 'notify' };
  'messages.update': { key: WAMessageKey; update: Partial<WAMessage> }[];
  'messages.delete': { keys: WAMessageKey[] } | { jid: string; all: true };
  'groups.upsert': unknown;
  'groups.update': unknown;
  'contacts.upsert': WaContact[];
}

/** A saved contact, as WhatsApp's address book sync reports one. */
export interface WaContact {
  /** Their address: a phone address, or a hidden id with the phone address beside it. */
  id: string;
  /** The name they are saved under on the phone. */
  name?: string;
  phoneNumber?: string;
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
  /** Asks WhatsApp now whether the group is closed to this account: only admins can post, and it is not one. */
  groupClosed(groupId: string): Promise<boolean>;
  download(message: WAMessage): Promise<Uint8Array>;
  sendQuoted(groupId: string, text: string, quoted: WAMessage): Promise<string | null>;
  /** The WhatsApp address for a phone number, or null if nobody on WhatsApp has it. */
  findUser(phone: string): Promise<string | null>;
  forwardTo(address: string, message: WAMessage): Promise<string | null>;
  /**
   * Asks WhatsApp for the account's saved contacts. They arrive as
   * 'contacts.upsert': only what changed since last time, or with `all` the
   * whole address book again.
   */
  syncContacts(all: boolean): Promise<void>;
  /**
   * The phone address behind a hidden id (one ending in @lid), from what this
   * device already knows. Null when it does not know.
   */
  phoneFor?(lid: string): Promise<string | null>;
  /**
   * The small profile picture of a group or a person, by address. Null when
   * there is none. Rejects, with WhatsApp's status code where there is one,
   * when it is not shown to this account or could not be fetched.
   */
  picture(address: string): Promise<Uint8Array | null>;
}

export interface BaileysTransportOptions {
  /** Makes a socket that has not started connecting yet. */
  open: () => Promise<WaSocket>;
  /** Only groups this returns true for are read at all. Photos from the rest are never downloaded. */
  wants: (groupId: string) => boolean;
  /**
   * False keeps the connection read-only: nothing can be posted through it.
   * A function is asked again at every send, so an account put back into
   * practice stops being able to post straight away.
   */
  sending: boolean | (() => boolean);
  now?: () => number;
  onGroups?: (groups: GroupInfo[]) => void;
  /** The phone removed this linked device, so it has to be linked again. */
  onLoggedOut?: () => void;
  /**
   * Saved contacts, to choose from when forwarding: names and numbers, nothing
   * else. Without this the address book is never asked for.
   */
  onContacts?: (people: Person[]) => void;
  /** False when none are kept yet, so the whole address book is asked for once. */
  hasContacts?: () => boolean;
  /** The name a number is saved under on this account, if it is. Preferred over the name the person set themselves. */
  nameOf?: (phone: string) => string | null;
}

// Values of proto.Message.ProtocolMessage.Type and proto.WebMessageInfo.StubType.
const PROTOCOL_REVOKE = 0;
const PROTOCOL_EDIT = 14;
const STUB_REVOKE = 1;
const LOGGED_OUT = 401;
/** WhatsApp's answers that mean "no picture for you": none set, or their privacy setting hides it. */
const NO_PICTURE = new Set([400, 401, 403, 404]);
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const KEPT_FOR_QUOTING = 1500;
/** How long WhatsApp is given to say whether a closed group has opened. Past that it counts as closed and nothing is sent. */
const CLOSED_ASK_MS = 4000;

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

/**
 * The code WhatsApp itself gave when it answered a question with an error.
 * Baileys carries that in `data` and leaves the status at a plain 500, so the
 * status alone cannot tell "there is no picture" from a real failure.
 */
const answeredCode = (error: unknown): number | undefined => {
  const data = (error as { data?: unknown } | undefined)?.data;
  return Number.isInteger(data) ? (data as number) : statusCode(error);
};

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

/**
 * What is passed on to a friend: the photo and its caption, and nothing else.
 * A group message can carry the group's key material and other wrapping beside
 * the photo, and none of that belongs in someone else's chat.
 */
function photoOnly(message: WAMessage): WAMessage | null {
  const content = unwrap(message.message);
  if (content?.imageMessage) return { ...message, message: { imageMessage: content.imageMessage } };
  if (content?.documentMessage?.mimetype?.startsWith('image/')) return { ...message, message: { documentMessage: content.documentMessage } };
  return null;
}

const PHONE_ADDRESS = /^(\d{8,15})(?::\d+)?@s\.whatsapp\.net$/;

/** The number in a phone address, digits only. Null for a hidden id or anything else. */
const phoneIn = (address: string | null | undefined): string | null => PHONE_ADDRESS.exec(address ?? '')?.[1] ?? null;

/** A contact as a name and a number. One with no saved name, or no number WhatsApp will tell, is left out. */
function personOf(contact: WaContact): Person | null {
  const name = contact.name?.trim().slice(0, 80);
  const phone = (PHONE_ADDRESS.exec(contact.phoneNumber ?? '') ?? PHONE_ADDRESS.exec(contact.id))?.[1];
  return name && phone ? { name, phone } : null;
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
  private askedForEveryContact = false;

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
          void this.refreshContacts(socket);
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
    socket.on(
      'contacts.upsert',
      mine((contacts) => {
        const people = contacts.flatMap((contact) => personOf(contact) ?? []);
        if (people.length > 0) this.options.onContacts?.(people);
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

  /** The message a photo arrived as, so it can be kept with the feed between launches. */
  original(ref: MessageRef): WAMessage | undefined {
    return this.originals.get(refKey(ref));
  }

  /**
   * Takes back a message kept from an earlier launch, so the photo can still
   * be replied to or forwarded. Only the message that photo really was is
   * accepted, and one already held is left as it is.
   */
  adoptOriginal(ref: MessageRef, message: WAMessage): boolean {
    if (message.key?.remoteJid !== ref.groupId || message.key.id !== ref.messageId || !photoOnly(message)) return false;
    if (!this.originals.has(refKey(ref))) this.remember(ref, message);
    return true;
  }

  async sendQuotedText(ref: MessageRef, text: string): Promise<{ messageId: string }> {
    const { sending } = this.options;
    if (!(typeof sending === 'function' ? sending() : sending)) throw new Error('This connection only reads from WhatsApp. Nothing was posted.');
    const original = this.originals.get(refKey(ref));
    if (!original) throw new Error('The original message is not available to quote.');
    if (!this.socket || this.state !== 'open') throw new Error('WhatsApp is not connected right now.');
    const messageId = await this.socket.sendQuoted(ref.groupId, text, original);
    if (!messageId) throw new Error('WhatsApp did not confirm the reply.');
    return { messageId };
  }

  /**
   * Whether a reply to this group would be turned away because only admins can post there.
   * A group last heard of as open is answered at once, so a reply is never held up. One last
   * heard of as closed is asked about again, so a group that has just opened is not refused.
   */
  async closedToMe(groupId: string): Promise<boolean> {
    const known = this.groups.find((group) => group.id === groupId);
    if (!known?.closed) return false;
    const socket = this.socket;
    if (!socket || this.state !== 'open') return true;
    try {
      const closed = await Promise.race([socket.groupClosed(groupId), new Promise<boolean>((resolve) => setTimeout(() => resolve(true), CLOSED_ASK_MS))]);
      if (this.socket === socket) known.closed = closed;
      return closed;
    } catch {
      return true;
    }
  }

  async forwardMessage(ref: MessageRef, phone: string): Promise<{ messageId: string }> {
    // Everything up to the send itself is certain: nothing has left, so the person may try again.
    const { sending } = this.options;
    if (!(typeof sending === 'function' ? sending() : sending)) throw new NotSentError('This connection only reads from WhatsApp. Nothing was forwarded.');
    const original = this.originals.get(refKey(ref));
    const photo = original && photoOnly(original);
    if (!photo) throw new NotSentError('The original message is not available to forward.');
    if (!this.socket || this.state !== 'open') throw new NotSentError('WhatsApp is not connected right now.');
    const address = await this.socket.findUser(phone).catch(() => {
      throw new NotSentError('That number could not be looked up on WhatsApp. Try again.');
    });
    if (!address) throw new NotSentError('That number is not on WhatsApp.');
    const messageId = await this.socket.forwardTo(address, photo);
    if (!messageId) throw new Error('WhatsApp did not confirm the forward.');
    return { messageId };
  }

  /** Whether WhatsApp can be asked anything right now. */
  get connected(): boolean {
    return this.state === 'open';
  }

  /**
   * The small profile picture of a group (by its id) or a person (by number,
   * digits only). Null when there is none or it is not shown to this account.
   * Throws when it could not be asked, so it can be tried again later.
   * Reading a picture sends nothing to the group or the person.
   */
  async picture(kind: 'group' | 'user', id: string): Promise<Uint8Array | null> {
    if (!this.socket || this.state !== 'open') throw new Error('WhatsApp is not connected right now.');
    const address = kind === 'group' ? id : `${id}@s.whatsapp.net`;
    if (kind === 'group' ? !isGroup(id) : !/^\d{8,15}$/.test(id)) return null;
    try {
      return await this.socket.picture(address);
    } catch (error) {
      if (NO_PICTURE.has(answeredCode(error) ?? 0)) return null;
      throw error;
    }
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
    this.inOrder(groupId, async () => {
      // Someone else's reply to a message may be a claim, so who sent it is worked out: the feed says who took what.
      const who = fromMe || !quotedMessageId ? null : await this.whoSent(socket, message);
      this.emit({ type: 'reply', groupId, senderId, fromMe, quotedMessageId, text, timestamp, ...(who ? { who } : {}) });
    });
  }

  /**
   * Who sent a group message: their number and a name. In most groups WhatsApp
   * now names senders by a hidden id and gives the phone address beside it;
   * when it does not, this device may know which number the id stands for. The
   * name is the one the number is saved under, else the one they set themselves.
   */
  private async whoSent(socket: WaSocket, message: WAMessage): Promise<Buyer | null> {
    const { participant, participantAlt } = message.key;
    let phone = phoneIn(participantAlt) ?? phoneIn(participant);
    if (!phone && participant?.endsWith('@lid') && socket.phoneFor) phone = phoneIn(await socket.phoneFor(participant).catch(() => null));
    const saved = phone ? this.options.nameOf?.(phone)?.trim() : null;
    const name = (saved || message.pushName?.trim() || '').slice(0, 80) || null;
    return name || phone ? { name, phone } : null;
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

  /**
   * Asks for the address book when the connection opens. The first time there
   * is nothing kept, all of it; after that only what changed. Only names and
   * numbers are read, and they go to this computer and nowhere else.
   */
  private async refreshContacts(socket: WaSocket): Promise<void> {
    if (!this.options.onContacts) return;
    const all = !this.askedForEveryContact && this.options.hasContacts?.() === false;
    if (all) this.askedForEveryContact = true;
    // If it fails the list stays as it was; people added by hand can still be chosen.
    await socket.syncContacts(all).catch(() => {});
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
