import makeWASocket, {
  Browsers,
  downloadMediaMessage,
  makeCacheableSignalKeyStore,
  useMultiFileAuthState,
  type WASocket,
} from 'baileys';
import type { WaSocket } from './baileys-transport.ts';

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

/** A session's socket, narrowed to what the transport uses. */
export async function openSocket(authDir: string): Promise<WaSocket> {
  const { socket } = await createSocket(authDir);
  const log = logger();
  return {
    on: (event, listener) => socket.ev.on(event, listener as never),
    connect: () => socket.connect(),
    destroy: () => socket.destroy(),
    logout: () => socket.logout(),
    listGroups: async () => Object.values(await socket.groupFetchAllParticipating()).map((group) => ({ id: group.id, name: group.subject })),
    download: (message) => downloadMediaMessage(message, 'buffer', {}, { logger: log, reuploadRequest: socket.updateMediaMessage }),
    sendQuoted: async (groupId, text, quoted) => (await socket.sendMessage(groupId, { text }, { quoted }))?.key.id ?? null,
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
