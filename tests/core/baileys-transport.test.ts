import type { WAMessage } from 'baileys';
import { describe, expect, it } from 'vitest';
import { createDibs } from '../../src/core/compose.ts';
import { demoImages, teachDemo } from '../../src/core/demo.ts';
import { defaultGroupSettings, defaultSettings } from '../../src/core/settings.ts';
import { MemoryAuditLog, type GroupInfo, type TransportEvent } from '../../src/core/types.ts';
import { StubVisionProvider } from '../../src/core/vision/stub.ts';
import { BaileysTransport, type WaEvents, type WaSocket } from '../../src/whatsapp/baileys-transport.ts';
import { jrpgProfile } from './helpers.ts';

const SALE = '120363000000000001@g.us';
const CHAT = '120363000000000002@g.us';
const FRIEND = '919800000001@s.whatsapp.net';
const SELLER = '11111@lid';
const BUYER = '22222@lid';
const NOW = Date.UTC(2026, 11, 17, 12, 0, 0);

const photo = (id: string, extra: { jid?: string; caption?: string; fromMe?: boolean; at?: number } = {}): WAMessage => ({
  key: { remoteJid: extra.jid ?? SALE, id, fromMe: extra.fromMe ?? false, participant: SELLER },
  messageTimestamp: (extra.at ?? NOW) / 1000,
  message: { imageMessage: { mimetype: 'image/jpeg', caption: extra.caption, fileLength: 120_000 } },
});

const reply = (id: string, quotes: string | null, text: string, fromMe = false): WAMessage => ({
  key: { remoteJid: SALE, id, fromMe, participant: fromMe ? undefined : BUYER },
  messageTimestamp: NOW / 1000,
  message: quotes ? { extendedTextMessage: { text, contextInfo: { stanzaId: quotes, participant: SELLER } } } : { conversation: text },
});

function fakeSocket(bytes: (message: WAMessage) => Promise<Uint8Array> = async () => new Uint8Array([1, 2, 3])) {
  const handlers: { [E in keyof WaEvents]?: ((data: WaEvents[E]) => void)[] } = {};
  const calls = { downloads: [] as string[], sent: [] as { groupId: string; text: string; quoted: WAMessage }[], destroyed: 0, loggedOut: 0 };
  const groups: GroupInfo[] = [
    { id: SALE, name: 'Minifig Sale' },
    { id: CHAT, name: 'Family' },
  ];
  const fire = <E extends keyof WaEvents>(event: E, data: WaEvents[E]) => {
    for (const handler of handlers[event] ?? []) handler(data);
  };
  const socket: WaSocket = {
    on: (event, listener) => {
      (handlers[event] ??= [] as never[]).push(listener as never);
    },
    connect: async () => {
      fire('connection.update', { connection: 'connecting' });
      fire('connection.update', { connection: 'open' });
    },
    destroy: async () => void (calls.destroyed += 1),
    logout: async () => void (calls.loggedOut += 1),
    listGroups: async () => groups.map((group) => ({ ...group })),
    download: (message) => {
      calls.downloads.push(message.key.id!);
      return bytes(message);
    },
    sendQuoted: async (groupId, text, quoted) => {
      calls.sent.push({ groupId, text, quoted });
      return `sent-${calls.sent.length}`;
    },
  };
  return { socket, fire, calls };
}

async function connected(options: { sending?: boolean; bytes?: (message: WAMessage) => Promise<Uint8Array>; watched?: string[] } = {}) {
  const fake = fakeSocket(options.bytes);
  const watched = new Set(options.watched ?? [SALE]);
  const events: TransportEvent[] = [];
  const seen = { groups: [] as GroupInfo[], loggedOut: 0 };
  const transport = new BaileysTransport({
    open: async () => fake.socket,
    wants: (groupId) => watched.has(groupId),
    sending: options.sending ?? false,
    now: () => NOW,
    onGroups: (groups) => void (seen.groups = groups),
    onLoggedOut: () => void (seen.loggedOut += 1),
  });
  transport.subscribe((event) => events.push(event));
  await transport.start();
  await transport.settled();
  const upsert = (messages: WAMessage[], type: 'notify' | 'append' = 'notify') => fake.fire('messages.upsert', { messages, type });
  return { ...fake, transport, events, seen, upsert, watched };
}

const ofType = <T extends TransportEvent['type']>(events: TransportEvent[], type: T) =>
  events.filter((event): event is Extract<TransportEvent, { type: T }> => event.type === type);

describe('reading a WhatsApp group', () => {
  it('reports a posted photo with its caption, and can quote it afterwards', async () => {
    const wa = await connected();
    wa.upsert([photo('A1', { caption: '550/220/650' })]);
    await wa.transport.settled();

    expect(ofType(wa.events, 'item')).toEqual([
      {
        type: 'item',
        ref: { groupId: SALE, messageId: 'A1', senderId: SELLER },
        timestamp: NOW,
        live: true,
        image: { mime: 'image/jpeg', bytes: new Uint8Array([1, 2, 3]) },
        caption: '550/220/650',
      },
    ]);
    expect(wa.transport.canQuote({ groupId: SALE, messageId: 'A1', senderId: SELLER })).toBe(true);
    expect(wa.transport.canQuote({ groupId: SALE, messageId: 'nope', senderId: SELLER })).toBe(false);
  });

  it('does not look at personal chats or groups that are not switched on', async () => {
    const wa = await connected();
    wa.upsert([photo('P1', { jid: FRIEND }), photo('C1', { jid: CHAT }), reply('C2', 'C1', 'sold')].map((m, i) => (i === 2 ? { ...m, key: { ...m.key, remoteJid: CHAT } } : m)));
    await wa.transport.settled();
    expect(wa.calls.downloads).toEqual([]);
    expect(wa.events.filter((event) => event.type !== 'connection')).toEqual([]);

    // Switching a group on takes effect for what is posted next.
    wa.watched.add(CHAT);
    wa.upsert([photo('C3', { jid: CHAT })]);
    await wa.transport.settled();
    expect(wa.calls.downloads).toEqual(['C3']);
  });

  it('opens disappearing and view-once wrappers, and takes an image sent as a file', async () => {
    const wa = await connected();
    const inner = photo('X').message!;
    wa.upsert([
      { ...photo('E1'), message: { ephemeralMessage: { message: inner } } },
      { ...photo('V1'), message: { viewOnceMessageV2: { message: inner } } },
      { ...photo('D1'), message: { documentWithCaptionMessage: { message: { documentMessage: { mimetype: 'image/png', caption: '400', fileLength: 9000 } } } } },
      { ...photo('D2'), message: { documentMessage: { mimetype: 'application/pdf' } } },
      { ...photo('K1'), message: { videoMessage: { caption: 'video' } } },
    ]);
    await wa.transport.settled();
    expect(ofType(wa.events, 'item').map((event) => [event.ref.messageId, event.image.mime, event.caption])).toEqual([
      ['E1', 'image/jpeg', undefined],
      ['V1', 'image/jpeg', undefined],
      ['D1', 'image/png', '400'],
    ]);
  });

  it('skips your own photos, photos that fail to download and ones that are too big', async () => {
    const wa = await connected({
      bytes: async (message) => {
        if (message.key.id === 'BAD') throw new Error('media gone');
        return new Uint8Array([9]);
      },
    });
    const huge = photo('HUGE');
    huge.message!.imageMessage!.fileLength = 50 * 1024 * 1024;
    wa.upsert([photo('MINE', { fromMe: true }), photo('BAD'), huge, photo('OK')]);
    await wa.transport.settled();
    expect(ofType(wa.events, 'item').map((event) => event.ref.messageId)).toEqual(['OK']);
    expect(wa.calls.downloads).toEqual(['BAD', 'OK']);
  });

  it('reports history without downloading it', async () => {
    const wa = await connected();
    wa.upsert([photo('OLD')], 'append');
    await wa.transport.settled();
    expect(wa.calls.downloads).toEqual([]);
    expect(ofType(wa.events, 'item')).toMatchObject([{ live: false, ref: { messageId: 'OLD' } }]);
  });

  it('never reports a claim before the photo it answers, however slow the download', async () => {
    let release!: (bytes: Uint8Array) => void;
    const wa = await connected({ bytes: () => new Promise((resolve) => (release = resolve)) });
    wa.upsert([photo('A1', { caption: '650' })]);
    wa.upsert([reply('R1', 'A1', 'Sold'), reply('R2', null, 'hello all'), reply('R3', 'A1', 'Sold', true)]);
    await Promise.resolve();
    expect(wa.events.filter((event) => event.type !== 'connection')).toEqual([]);

    release(new Uint8Array([7]));
    await wa.transport.settled();
    expect(wa.events.filter((event) => event.type !== 'connection').map((event) => event.type)).toEqual(['item', 'reply', 'reply', 'reply']);
    expect(ofType(wa.events, 'reply')).toMatchObject([
      { senderId: BUYER, fromMe: false, quotedMessageId: 'A1', text: 'Sold', groupId: SALE },
      { quotedMessageId: null, text: 'hello all' },
      { fromMe: true, quotedMessageId: 'A1' },
    ]);
  });

  it('reports a removed item however WhatsApp says it', async () => {
    const wa = await connected();
    wa.upsert([{ ...reply('P1', null, ''), message: { protocolMessage: { type: 0, key: { remoteJid: SALE, id: 'A1' } } } }]);
    wa.fire('messages.update', [{ key: { remoteJid: SALE, id: 'A2' }, update: { message: null } }]);
    wa.fire('messages.update', [{ key: { remoteJid: SALE, id: 'A3' }, update: { messageStubType: 1 } }]);
    wa.fire('messages.delete', { keys: [{ remoteJid: SALE, id: 'A4' }, { remoteJid: CHAT, id: 'C9' }] });
    wa.fire('messages.delete', { jid: SALE, all: true });
    await wa.transport.settled();
    expect(ofType(wa.events, 'revoked').map((event) => event.messageId)).toEqual(['A1', 'A2', 'A3', 'A4']);
  });

  it('reports an edited caption', async () => {
    const wa = await connected();
    wa.upsert([
      {
        ...reply('P2', null, ''),
        message: { protocolMessage: { type: 14, key: { remoteJid: SALE, id: 'A1' }, editedMessage: { imageMessage: { caption: 'SOLD' } } } },
      },
    ]);
    wa.fire('messages.update', [
      { key: { remoteJid: SALE, id: 'A2' }, update: { message: { editedMessage: { message: { extendedTextMessage: { text: '500 now' } } } } } },
    ]);
    await wa.transport.settled();
    expect(ofType(wa.events, 'edited')).toEqual([
      { type: 'edited', groupId: SALE, messageId: 'A1', caption: 'SOLD' },
      { type: 'edited', groupId: SALE, messageId: 'A2', caption: '500 now' },
    ]);
  });
});

describe('the WhatsApp connection', () => {
  it('reports its state and the account’s groups', async () => {
    const wa = await connected();
    expect(ofType(wa.events, 'connection').map((event) => event.state)).toEqual(['connecting', 'open']);
    await expect(wa.transport.listGroups()).resolves.toEqual([
      { id: CHAT, name: 'Family' },
      { id: SALE, name: 'Minifig Sale' },
    ]);
    expect(wa.seen.groups).toHaveLength(2);

    wa.fire('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 428 } } } });
    expect(wa.seen.loggedOut).toBe(0);
    wa.fire('connection.update', { connection: 'close', lastDisconnect: { error: { output: { statusCode: 401 } } } });
    expect(wa.seen.loggedOut).toBe(1);
    expect(ofType(wa.events, 'connection').at(-1)).toEqual({ type: 'connection', state: 'closed' });
  });

  it('stops for good when asked, and ignores what a stopped socket still delivers', async () => {
    const wa = await connected();
    await wa.transport.stop();
    expect(wa.calls.destroyed).toBe(1);
    const before = wa.events.length;
    wa.upsert([photo('LATE')]);
    wa.fire('connection.update', { connection: 'open' });
    await wa.transport.settled();
    expect(wa.events).toHaveLength(before);
    expect(wa.calls.downloads).toEqual([]);
  });
});

describe('posting through WhatsApp', () => {
  const ref = { groupId: SALE, messageId: 'A1', senderId: SELLER };

  it('is impossible on a read-only connection', async () => {
    const wa = await connected({ sending: false });
    wa.upsert([photo('A1')]);
    await wa.transport.settled();
    await expect(wa.transport.sendQuotedText(ref, 'Sold')).rejects.toThrow('only reads');
    expect(wa.calls.sent).toEqual([]);
  });

  it('quotes the exact item when sending is on', async () => {
    const wa = await connected({ sending: true });
    const original = photo('A1', { caption: '650' });
    wa.upsert([original]);
    await wa.transport.settled();

    await expect(wa.transport.sendQuotedText(ref, 'Sold 1')).resolves.toEqual({ messageId: 'sent-1' });
    expect(wa.calls.sent).toEqual([{ groupId: SALE, text: 'Sold 1', quoted: original }]);

    await expect(wa.transport.sendQuotedText({ ...ref, messageId: 'unknown' }, 'Sold')).rejects.toThrow('not available to quote');
    wa.fire('connection.update', { connection: 'close' });
    await expect(wa.transport.sendQuotedText(ref, 'Sold')).rejects.toThrow('not connected');
    expect(wa.calls.sent).toHaveLength(1);
  });
});

describe('the whole path on a WhatsApp connection', () => {
  async function app(sending: boolean) {
    const images = demoImages();
    const vision = new StubVisionProvider();
    teachDemo(vision, images);
    const wa = await connected({ sending, bytes: async () => images.get('cloud')!.bytes });
    const settings = defaultSettings();
    settings.mode = 'live';
    settings.groups[SALE] = { ...defaultGroupSettings('Minifig Sale'), watching: true };
    const dibs = createDibs({
      transport: wa.transport,
      vision,
      audit: new MemoryAuditLog(),
      media: { put: () => 'image' },
      settings: () => settings,
      profile: jrpgProfile,
      now: () => NOW,
      sleep: async () => {},
    });
    await dibs.engine.start();
    wa.upsert([photo('A1', { caption: '650' })]);
    await wa.transport.settled();
    await dibs.engine.settled();
    const [prompt] = dibs.engine.snapshot().prompts;
    return { wa, dibs, prompt: prompt! };
  }

  it('asks about a wanted figure and posts the typed reply only after a yes', async () => {
    const { wa, dibs, prompt } = await app(true);
    expect(dibs.engine.snapshot().items[0]).toMatchObject({ status: 'match', sale: { total: 650 } });
    expect(prompt.suggestedText).toBe('Sold');
    expect(wa.calls.sent).toEqual([]);

    expect(await dibs.userApproves(prompt.id, 'Sold please')).toMatchObject({ kind: 'sent' });
    expect(wa.calls.sent).toMatchObject([{ groupId: SALE, text: 'Sold please', quoted: { key: { id: 'A1' } } }]);
  });

  it('posts nothing on a read-only connection, even after a yes in live mode', async () => {
    const { wa, dibs, prompt } = await app(false);
    const outcome = await dibs.userApproves(prompt.id, 'Sold');
    expect(outcome.kind).not.toBe('sent');
    expect(wa.calls.sent).toEqual([]);
  });

  it('withdraws the question when another buyer claims first', async () => {
    const { wa, dibs } = await app(true);
    wa.upsert([reply('R1', 'A1', 'sold')]);
    await wa.transport.settled();
    expect(dibs.engine.snapshot().prompts).toEqual([]);
    expect(dibs.engine.snapshot().items[0]).toMatchObject({ availability: 'claimed-by-other', missed: true });
  });
});
