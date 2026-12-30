import makeWASocket, {
  Browsers,
  downloadMediaMessage,
  jidNormalizedUser,
  makeCacheableSignalKeyStore,
  proto,
  useMultiFileAuthState,
  type GroupMetadata,
  type WAMessage,
  type WASocket,
} from 'baileys';
import type { WaSocket } from './baileys-transport.ts';

const CONTACTS_LIST = 'critical_unblock_low';

type ILogger = NonNullable<NonNullable<Parameters<typeof makeWASocket>[0]>['logger']>;

/**
 * Baileys logs message metadata at its chattier levels, so by default nothing
 * is written anywhere. DIBS_DEBUG=1 prints warnings and errors to the terminal.
 */
function logger(): ILogger {
  const loud = process.env['DIBS_DEBUG'] === '1';
  const print = (level: string) => (obj: unknown, msg?: string) => {
    if (loud) console.error(`[whatsapp ${level}]`, msg ?? '', obj instanceof Error ? obj.message : '');
  };
  const quiet = () => {};
  const self: ILogger = {
    level: loud ? 'warn' : 'silent',
    child: () => self,
    trace: quiet,
    debug: quiet,
    info: quiet,
    warn: print('warn'),
    error: print('error'),
  };
  return self;
}

/** A message as bytes, in WhatsApp's own encoding, for keeping on disk. */
export const packMessage = (message: WAMessage): Uint8Array => proto.WebMessageInfo.encode(message).finish();

/** The message those bytes were. Null if they are not one. */
export function unpackMessage(bytes: Uint8Array): WAMessage | null {
  try {
    return proto.WebMessageInfo.decode(bytes) as WAMessage;
  } catch {
    return null;
  }
}

/**
 * Makes a socket for the session kept in `authDir`, not yet connected.
 * It asks for no chat history, does not show the account as online, and
 * reconnects by itself after a drop.
 */
async function createSocket(authDir: string): Promise<{ socket: WASocket; saveCreds: () => Promise<void> }> {
  const log = logger();
  const { state, saveCreds } = await useMultiFileAuthState(authDir);
  const socket = makeWASocket({
    auth: { creds: state.creds, keys: makeCacheableSignalKeyStore(state.keys, log) },
    logger: log,
    autoConnect: false,
    browser: Browsers.appropriate('Chrome'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    shouldSyncHistoryMessage: () => false,
    generateHighQualityLinkPreview: false,
    shouldIgnoreJid: (jid) => jid.endsWith('@broadcast') || jid.endsWith('@newsletter'),
    getMessage: async () => undefined,
  });
  socket.ev.on('creds.update', () => void saveCreds());
  return { socket, saveCreds };
}

/**
 * Downloads a profile picture from the address WhatsApp gave for it. Only
 * WhatsApp's own picture servers are asked, and nothing about this app or its
 * user goes with the request.
 */
async function downloadPicture(url: string): Promise<Uint8Array | null> {
  const target = new URL(url);
  if (target.protocol !== 'https:' || !/(^|\.)whatsapp\.net$/.test(target.hostname)) return null;
  const response = await fetch(target, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) return null;
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * True while only admins can post in the group and this account is not one of them.
 * A group whose own entry cannot be found counts as closed: better a reply that is not
 * tried than one WhatsApp turns away.
 */
export function closedTo(group: Pick<GroupMetadata, 'announce' | 'participants'>, me: { id?: string; lid?: string } | undefined): boolean {
  if (!group.announce) return false;
  const same = (address: string | undefined) => (address ? jidNormalizedUser(address) : '');
  const mine = new Set([same(me?.id), same(me?.lid)].filter(Boolean));
  const self = group.participants.find((person) => [person.id, person.lid, person.phoneNumber].some((address) => mine.has(same(address))));
  return !(self?.admin || self?.isAdmin || self?.isSuperAdmin);
}

/** A session's socket, narrowed to what the transport uses. */
export async function openSocket(authDir: string): Promise<WaSocket> {
  const { socket } = await createSocket(authDir);
  const log = logger();
  return {
    on: (event, listener) => socket.ev.on(event, listener as never),
    connect: () => socket.connect(),
    destroy: () => socket.destroy(),
    logout: () => socket.logout(),
    listGroups: async () =>
      Object.values(await socket.groupFetchAllParticipating()).map((group) => ({ id: group.id, name: group.subject, closed: closedTo(group, socket.user) })),
    groupClosed: async (groupId) => closedTo(await socket.groupMetadata(groupId), socket.user),
    phoneFor: (lid) => socket.signalRepository.lidMapping.getPNForLID(lid),
    download: (message) => downloadMediaMessage(message, 'buffer', {}, { logger: log, reuploadRequest: socket.updateMediaMessage }),
    sendQuoted: async (groupId, text, quoted) => (await socket.sendMessage(groupId, { text }, { quoted }))?.key.id ?? null,
    findUser: async (phone) => (await socket.onWhatsApp(phone))?.find((found) => found.exists)?.jid ?? null,
    forwardTo: async (address, message) => (await socket.sendMessage(address, { forward: message }))?.key.id ?? null,
    picture: async (address) => {
      // DIBS_DEBUG=1 says how each request went. Never whose picture it was.
      const started = Date.now();
      const note = (how: string) => {
        if (process.env['DIBS_DEBUG'] === '1') console.error(`[whatsapp picture] ${address.endsWith('@g.us') ? 'group' : 'person'} ${how} ${Date.now() - started}ms`);
      };
      try {
        const url = await socket.profilePictureUrl(address, 'preview', 10_000);
        const bytes = url ? await downloadPicture(url) : null;
        note(bytes ? `ok ${bytes.length} bytes` : url ? 'could not be downloaded' : 'answered without one');
        return bytes;
      } catch (error) {
        const { data, output, message } = error as { data?: unknown; output?: { statusCode?: number }; message?: string };
        note(`refused: code ${String(data)} status ${String(output?.statusCode)} ${message ?? ''}`);
        throw error;
      }
    },
    syncContacts: async (all) => {
      // Saved contacts live in one of the lists WhatsApp keeps in step between a phone and its linked
      // devices. Forgetting how far this device had read makes WhatsApp send that list whole.
      if (all) await socket.authState.keys.set({ 'app-state-sync-version': { [CONTACTS_LIST]: null } });
      await socket.resyncAppState([CONTACTS_LIST], false);
    },
  };
}

export interface LinkedUser {
  /** The account's number, digits only. */
  phone: string;
  /** The name the person set on WhatsApp, when the phone has shared it. */
  name: string | null;
}

export interface LinkCallbacks {
  /** A new code to show. They are replaced every 20 to 60 seconds until one is scanned. */
  onCode(code: string): void;
  /** The phone accepted. Return false to turn the link down, which removes it from the phone again. */
  onLinked(user: LinkedUser): Promise<boolean> | boolean;
  /** The link was kept and its session is saved and closed, ready to be opened by the account. */
  onReady(user: LinkedUser): Promise<void> | void;
  onFailed(reason: string): void;
}

/**
 * Links a WhatsApp account as a new device, the way WhatsApp Web does: this
 * side shows a code, the phone scans it. The session lands in `authDir`.
 */
export async function beginLink(authDir: string, callbacks: LinkCallbacks): Promise<{ cancel(): Promise<void> }> {
  const { socket, saveCreds } = await createSocket(authDir);
  let done = false;

  socket.ev.on('connection.update', (update) => {
    if (done) return;
    if (update.qr) callbacks.onCode(update.qr);
    if (update.connection === 'open') {
      done = true;
      void (async () => {
        const id = socket.user?.id ?? '';
        const user: LinkedUser = { phone: id.split(/[:@]/)[0] ?? '', name: socket.user?.name ?? socket.user?.notify ?? null };
        try {
          const keep = user.phone !== '' && (await callbacks.onLinked(user));
          if (!keep) {
            // Turned down: take the new device off the phone again.
            await socket.logout();
            return;
          }
          await saveCreds();
          await socket.destroy();
          await callbacks.onReady(user);
        } catch {
          await socket.destroy().catch(() => {});
          callbacks.onFailed('The account was linked, but Dibs could not finish setting it up. Try again.');
        }
      })();
      return;
    }
    if (update.connection === 'close') {
      // After a scan WhatsApp asks for one restart, which the socket does itself. Anything else that
      // leaves it closed is the end: the codes ran out, or the network is not there.
      setTimeout(() => {
        if (done || socket.getStatus() !== 'closed') return;
        done = true;
        callbacks.onFailed('The code was not scanned in time, or WhatsApp could not be reached.');
        void socket.destroy().catch(() => {});
      }, 500);
    }
  });

  void socket.connect().catch(() => {
    if (done) return;
    done = true;
    callbacks.onFailed('WhatsApp could not be reached. Check your connection and try again.');
  });

  return {
    async cancel() {
      if (done) return;
      done = true;
      await socket.destroy().catch(() => {});
    },
  };
}
