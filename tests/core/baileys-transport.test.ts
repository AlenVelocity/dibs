import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateForwardMessageContent, generateWAMessageFromContent, type WAMessage } from 'baileys';
import { describe, expect, it } from 'vitest';
import { createDibs } from '../../src/core/compose.ts';
import { demoImages, teachDemo } from '../../src/core/demo.ts';
import type { Person } from '../../src/core/people.ts';
import { defaultGroupSettings, defaultSettings } from '../../src/core/settings.ts';
import { MemoryAuditLog, type GroupInfo, type TransportEvent } from '../../src/core/types.ts';
import { StubVisionProvider } from '../../src/core/vision/stub.ts';
import { BaileysTransport, type WaEvents, type WaSocket } from '../../src/whatsapp/baileys-transport.ts';
import { closedTo, packMessage, unpackMessage } from '../../src/whatsapp/connect.ts';
import { KeptOriginals } from '../../src/whatsapp/originals.ts';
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
  const calls = {
    downloads: [] as string[],
    sent: [] as { groupId: string; text: string; quoted: WAMessage }[],
    lookedUp: [] as string[],
    forwarded: [] as { address: string; message: WAMessage }[],
    contactSyncs: [] as boolean[],
    pictures: [] as string[],
    destroyed: 0,
    loggedOut: 0,
    askedClosed: [] as string[],
  };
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
    groupClosed: async (groupId) => {
      calls.askedClosed.push(groupId);
      return groups.find((group) => group.id === groupId)?.closed === true;
    },
    download: (message) => {
      calls.downloads.push(message.key.id!);
      return bytes(message);
    },
    sendQuoted: async (groupId, text, quoted) => {
      calls.sent.push({ groupId, text, quoted });
      return `sent-${calls.sent.length}`;
    },
    picture: async (address) => {
      calls.pictures.push(address);
      // The first digits say what WhatsApp answers: 404 none set, 401 hidden, 408 no answer in time, 500 trouble at its end.
      // As Baileys reports them: WhatsApp's own code in `data` under a plain 500, and a timeout as a 408 status.
      const refusal = Number(/^(404|401|408|500)/.exec(address)?.[1]);
      if (refusal === 408) throw Object.assign(new Error('Timed Out'), { output: { statusCode: 408 } });
      if (refusal) throw Object.assign(new Error('item-not-found'), { data: refusal, output: { statusCode: 500 } });
      return new TextEncoder().encode(`picture of ${address}`);
    },
    findUser: async (phone) => {
      calls.lookedUp.push(phone);
      // Numbers starting 000 stand for ones nobody on WhatsApp has.
      return phone.startsWith('000') ? null : `${phone}@s.whatsapp.net`;
    },
    forwardTo: async (address, message) => {
      calls.forwarded.push({ address, message });
      return `forward-${calls.forwarded.length}`;
    },
    syncContacts: async (all) => void calls.contactSyncs.push(all),
    // This device knows the number behind 33333@lid and no other hidden id.
    phoneFor: async (lid) => (lid === '33333@lid' ? '919811122233:0@s.whatsapp.net' : null),
  };
  return { socket, fire, calls, groups };
}

async function connected(
  options: {
    sending?: boolean | (() => boolean);
    bytes?: (message: WAMessage) => Promise<Uint8Array>;
    watched?: string[];
    contacts?: Person[] | null;
    nameOf?: (phone: string) => string | null;
  } = {},
) {
  const fake = fakeSocket(options.bytes);
  const watched = new Set(options.watched ?? [SALE]);
  const events: TransportEvent[] = [];
  const seen = { groups: [] as GroupInfo[], loggedOut: 0, contacts: [...(options.contacts ?? [])] };
  const transport = new BaileysTransport({
    open: async () => fake.socket,
    wants: (groupId) => watched.has(groupId),
    sending: options.sending ?? false,
    now: () => NOW,
    onGroups: (groups) => void (seen.groups = groups),
    onLoggedOut: () => void (seen.loggedOut += 1),
    ...(options.nameOf ? { nameOf: options.nameOf } : {}),
    // Passing null leaves the address book alone, as a transport does when nobody asks for it.
    ...(options.contacts === null
      ? {}
      : { onContacts: (people: Person[]) => void seen.contacts.push(...people), hasContacts: () => seen.contacts.length > 0 }),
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

  it('says who sent a claim: the saved name or their own, and the number from either address or this device', async () => {
    const wa = await connected({ nameOf: (phone) => (phone === '919800000009' ? 'Priya from Bidheaven' : null) });
    wa.upsert([photo('A1', { caption: '650' })]);
    const from = (id: string, key: Partial<WAMessage['key']> & { participantAlt?: string }, pushName?: string): WAMessage => ({
      ...reply(id, 'A1', 'Sold'),
      key: { remoteJid: SALE, id, fromMe: false, ...key },
      ...(pushName ? { pushName } : {}),
    });
    wa.upsert([
      // A hidden id with the phone address beside it, and a name they set themselves.
      from('R1', { participant: '44444@lid', participantAlt: '919800000008@s.whatsapp.net' }, 'Dev'),
      // Saved on the phone: that name wins over theirs.
      from('R2', { participant: '919800000009@s.whatsapp.net' }, '~ priya'),
      // Only the hidden id, which this device can turn into a number.
      from('R3', { participant: '33333@lid' }, 'Noor'),
      // Only a hidden id nobody can read, and no name: nothing is known.
      from('R4', { participant: '55555@lid' }),
    ]);
    // Chatter that quotes nothing, and your own replies, are not looked up.
    wa.upsert([reply('R5', null, 'hello all'), reply('R6', 'A1', 'Sold', true)]);
    await wa.transport.settled();
    expect(ofType(wa.events, 'reply').map((event) => event.who ?? null)).toEqual([
      { name: 'Dev', phone: '919800000008' },
      { name: 'Priya from Bidheaven', phone: '919800000009' },
      { name: 'Noor', phone: '919811122233' },
      null,
      null,
      null,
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

  it('can still quote and forward a photo from an earlier launch once its message is handed back', async () => {
    const before = await connected({ sending: true });
    before.upsert([photo('A1', { caption: '650' })]);
    await before.transport.settled();
    // What is written to the account's folder: the message in WhatsApp's own encoding.
    const bytes = packMessage(before.transport.original(ref)!);
    expect(before.transport.original({ ...ref, messageId: 'unknown' })).toBeUndefined();

    const after = await connected({ sending: true });
    expect(after.transport.canQuote(ref)).toBe(false);
    const message = unpackMessage(bytes)!;
    // A kept message is only taken for the photo it really was.
    expect(after.transport.adoptOriginal({ ...ref, messageId: 'A2' }, message)).toBe(false);
    expect(after.transport.adoptOriginal(ref, reply('A1', null, 'not a photo'))).toBe(false);
    expect(after.transport.canQuote(ref)).toBe(false);
    expect(after.transport.adoptOriginal(ref, message)).toBe(true);
    expect(after.calls.sent).toEqual([]);

    await expect(after.transport.sendQuotedText(ref, 'Sold')).resolves.toEqual({ messageId: 'sent-1' });
    const { quoted } = after.calls.sent[0]!;
    expect(quoted.key).toMatchObject({ remoteJid: SALE, id: 'A1', participant: SELLER });
    expect(quoted.message?.imageMessage?.caption).toBe('650');
    // Baileys builds a reply that quotes that photo from it, and a forward of the photo alone.
    const built = generateWAMessageFromContent(SALE, { extendedTextMessage: { text: 'Sold' } }, { quoted, userJid: '919800000009@s.whatsapp.net' });
    expect(built.message?.extendedTextMessage?.contextInfo).toMatchObject({ stanzaId: 'A1', participant: SELLER });
    expect(built.message?.extendedTextMessage?.contextInfo?.quotedMessage?.imageMessage?.caption).toBe('650');

    await expect(after.transport.forwardMessage(ref, '919800000001')).resolves.toEqual({ messageId: 'forward-1' });
    expect(generateForwardMessageContent(after.calls.forwarded[0]!.message, false).imageMessage?.caption).toBe('650');

    expect(unpackMessage(new Uint8Array([255, 255, 255]))).toBeNull();
  });

  it('keeps the feed’s messages in the account’s folder, and only those', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'dibs-originals-'));
    const kept = (id: string) => ({ id: `${SALE}|${id}`, ref: { ...ref, messageId: id } });

    const before = await connected({ sending: true });
    before.upsert([photo('A1', { caption: '650' }), photo('A2'), photo('A3')]);
    await before.transport.settled();
    const first = new KeptOriginals(dir, before.transport);
    first.save([kept('A1'), kept('A2'), kept('never-arrived')]);
    expect(readdirSync(dir)).toHaveLength(2);
    // Nothing readable about the group or the message is in a file's name.
    expect(readdirSync(dir).every((name) => /^[0-9a-f]{32}\.bin$/.test(name))).toBe(true);

    // The next launch: a new connection that has seen nothing yet.
    const after = await connected({ sending: true });
    const second = new KeptOriginals(dir, after.transport);
    second.restore([kept('A1'), kept('A2'), kept('A3')]);
    expect(['A1', 'A2', 'A3'].map((id) => after.transport.canQuote(kept(id).ref))).toEqual([true, true, false]);
    await expect(after.transport.sendQuotedText(kept('A1').ref, 'Sold')).resolves.toEqual({ messageId: 'sent-1' });
    expect(after.calls.sent[0]!.quoted.message?.imageMessage?.caption).toBe('650');

    // A photo that left the feed takes its message with it. A file that is not a message is passed over.
    second.keepOnly([kept('A1')]);
    expect(readdirSync(dir)).toHaveLength(1);
    writeFileSync(join(dir, readdirSync(dir)[0]!), new Uint8Array([255, 255, 255]));
    const third = await connected({ sending: true });
    new KeptOriginals(dir, third.transport).restore([kept('A1')]);
    expect(third.transport.canQuote(kept('A1').ref)).toBe(false);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('a group where only admins can post', () => {
  const ME = { id: '919000000001:7@s.whatsapp.net', lid: '55500011122:7@lid' };
  const member = (id: string, admin: 'admin' | 'superadmin' | null = null) => ({ id, admin });

  it('is closed to an account that is not an admin, and open to one that is, by number or by hidden id', () => {
    const others = [member('919000000002@s.whatsapp.net', 'superadmin'), member('44400011122@lid')];
    expect(closedTo({ announce: true, participants: [...others, member('919000000001@s.whatsapp.net')] }, ME)).toBe(true);
    expect(closedTo({ announce: true, participants: [...others, member('55500011122@lid')] }, ME)).toBe(true);
    expect(closedTo({ announce: true, participants: [...others, member('919000000001@s.whatsapp.net', 'admin')] }, ME)).toBe(false);
    expect(closedTo({ announce: true, participants: [...others, member('55500011122@lid', 'superadmin')] }, ME)).toBe(false);
    expect(closedTo({ announce: true, participants: [...others, { id: '77700011122@lid', phoneNumber: '919000000001@s.whatsapp.net', admin: 'admin' }] }, ME)).toBe(false);
    // Open to everyone: nothing to check.
    expect(closedTo({ announce: false, participants: others }, ME)).toBe(false);
    expect(closedTo({ participants: others }, ME)).toBe(false);
    // Closed, and this account cannot be found among the members: counted as closed.
    expect(closedTo({ announce: true, participants: others }, ME)).toBe(true);
    expect(closedTo({ announce: true, participants: others }, undefined)).toBe(true);
  });

  it('answers at once for a group last heard of as open, without asking WhatsApp', async () => {
    const wa = await connected({ sending: true });
    await expect(wa.transport.closedToMe(SALE)).resolves.toBe(false);
    await expect(wa.transport.closedToMe('unknown@g.us')).resolves.toBe(false);
    expect(wa.calls.askedClosed).toEqual([]);
  });

  it('asks again about a group last heard of as closed, so one that has just opened is not refused', async () => {
    const wa = await connected({ sending: true });
    wa.groups[0]!.closed = true;
    wa.fire('groups.update', [{ id: SALE }]);
    await wa.transport.settled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(wa.seen.groups.find((group) => group.id === SALE)).toMatchObject({ closed: true });

    await expect(wa.transport.closedToMe(SALE)).resolves.toBe(true);
    expect(wa.calls.askedClosed).toEqual([SALE]);

    // It opens, and the news has not arrived as an update yet.
    wa.groups[0]!.closed = false;
    await expect(wa.transport.closedToMe(SALE)).resolves.toBe(false);
    // Now known to be open, it is not asked about again.
    await expect(wa.transport.closedToMe(SALE)).resolves.toBe(false);
    expect(wa.calls.askedClosed).toEqual([SALE, SALE]);
  });

  it('counts as closed while WhatsApp cannot be asked', async () => {
    const wa = await connected({ sending: true });
    wa.groups[0]!.closed = true;
    wa.fire('groups.update', [{ id: SALE }]);
    await new Promise((resolve) => setTimeout(resolve, 0));
    wa.fire('connection.update', { connection: 'close' });
    await expect(wa.transport.closedToMe(SALE)).resolves.toBe(true);
    expect(wa.calls.askedClosed).toEqual([]);
  });
});

describe('forwarding a photo to a friend', () => {
  const ref = { groupId: SALE, messageId: 'A1', senderId: SELLER };

  it('is impossible on a read-only connection, and nobody is even looked up', async () => {
    const wa = await connected({ sending: false });
    wa.upsert([photo('A1')]);
    await wa.transport.settled();
    await expect(wa.transport.forwardMessage(ref, '919800000001')).rejects.toThrow('only reads');
    expect(wa.calls.lookedUp).toEqual([]);
    expect(wa.calls.forwarded).toEqual([]);
  });

  it('sends the original message, as posted, to that one person', async () => {
    const wa = await connected({ sending: true });
    const original = photo('A1', { caption: '650' });
    wa.upsert([original]);
    await wa.transport.settled();

    await expect(wa.transport.forwardMessage(ref, '919800000001')).resolves.toEqual({ messageId: 'forward-1' });
    expect(wa.calls.forwarded).toEqual([{ address: '919800000001@s.whatsapp.net', message: original }]);
    // A forward is not a reply: nothing is posted in the group.
    expect(wa.calls.sent).toEqual([]);
  });

  it('passes on the photo alone, without the group key material or wrapping that arrived with it', async () => {
    const wa = await connected({ sending: true });
    const image = { mimetype: 'image/jpeg', caption: '650', fileLength: 120_000 };
    const wrapped: WAMessage = {
      ...photo('A1'),
      message: {
        senderKeyDistributionMessage: { groupId: SALE, axolotlSenderKeyDistributionMessage: new Uint8Array([9, 9]) },
        messageContextInfo: { messageSecret: new Uint8Array([7]) },
        ephemeralMessage: { message: { imageMessage: image } },
      },
    };
    wa.upsert([wrapped]);
    await wa.transport.settled();

    await wa.transport.forwardMessage(ref, '919800000001');
    expect(wa.calls.forwarded).toHaveLength(1);
    expect(wa.calls.forwarded[0]!.message.message).toEqual({ imageMessage: image });
    expect(wa.calls.forwarded[0]!.message.key).toEqual(wrapped.key);
  });

  it('sends nothing to a number that is not on WhatsApp, a photo it no longer holds, or while disconnected', async () => {
    const wa = await connected({ sending: true });
    wa.upsert([photo('A1')]);
    await wa.transport.settled();

    await expect(wa.transport.forwardMessage(ref, '000123456789')).rejects.toThrow('not on WhatsApp');
    await expect(wa.transport.forwardMessage({ ...ref, messageId: 'unknown' }, '919800000001')).rejects.toThrow('not available to forward');
    wa.fire('connection.update', { connection: 'close' });
    await expect(wa.transport.forwardMessage(ref, '919800000001')).rejects.toThrow('not connected');
    expect(wa.calls.forwarded).toEqual([]);
  });
});

describe('the address book, for choosing who a photo goes to', () => {
  it('asks for all of it the first time, and only for changes once some are kept', async () => {
    const first = await connected();
    expect(first.calls.contactSyncs).toEqual([true]);
    // A dropped connection that comes back does not ask for everything again.
    first.fire('connection.update', { connection: 'close' });
    first.fire('connection.update', { connection: 'open' });
    await first.transport.settled();
    expect(first.calls.contactSyncs).toEqual([true, false]);

    const later = await connected({ contacts: [{ name: 'Sam', phone: '919800000001' }] });
    expect(later.calls.contactSyncs).toEqual([false]);
  });

  it('is never asked for when nothing wants it', async () => {
    const wa = await connected({ contacts: null });
    expect(wa.calls.contactSyncs).toEqual([]);
  });

  it('keeps a name and a number for each saved contact, and nothing else', async () => {
    const wa = await connected();
    wa.fire('contacts.upsert', [
      { id: '919800000001@s.whatsapp.net', name: ' Sam Okafor ' },
      // A hidden id, with the number given beside it.
      { id: '52587898339574@lid', name: 'Ria', phoneNumber: '447700900123@s.whatsapp.net' },
      // No saved name, no number WhatsApp will tell, a group: none can be searched for or forwarded to.
      { id: '919800000002@s.whatsapp.net' },
      { id: '68826850930790@lid', name: 'Hidden' },
      { id: SALE, name: 'Minifig Sale' },
    ]);
    expect(wa.seen.contacts).toEqual([
      { name: 'Sam Okafor', phone: '919800000001' },
      { name: 'Ria', phone: '447700900123' },
    ]);
  });
});

describe('profile pictures', () => {
  const text = (bytes: Uint8Array | null) => (bytes ? new TextDecoder().decode(bytes) : null);

  it('asks WhatsApp for a group’s picture by its id and a person’s by their number', async () => {
    const { transport, calls } = await connected();
    expect(text(await transport.picture('group', SALE))).toBe(`picture of ${SALE}`);
    expect(text(await transport.picture('user', '12165550115'))).toBe('picture of 12165550115@s.whatsapp.net');
    expect(calls.pictures).toEqual([SALE, '12165550115@s.whatsapp.net']);
    // Looking at a picture posts nothing anywhere.
    expect(calls.sent).toEqual([]);
    expect(calls.forwarded).toEqual([]);
  });

  it('has none when the person has not set one or does not show it to this account', async () => {
    const { transport } = await connected();
    expect(await transport.picture('user', '40455501234')).toBeNull();
    expect(await transport.picture('user', '40155501234')).toBeNull();
  });

  it('says so when WhatsApp could not be asked, so it is tried again later', async () => {
    const { transport, calls } = await connected();
    await expect(transport.picture('user', '40855501234')).rejects.toThrow();
    await expect(transport.picture('user', '50055501234')).rejects.toThrow();
    await transport.stop();
    calls.pictures.length = 0;
    await expect(transport.picture('group', SALE)).rejects.toThrow(/not connected/);
    expect(calls.pictures).toEqual([]);
  });

  it('never asks about something that is not a group id or a phone number', async () => {
    const { transport, calls } = await connected();
    expect(await transport.picture('group', '12165550115@s.whatsapp.net')).toBeNull();
    expect(await transport.picture('user', SALE)).toBeNull();
    expect(await transport.picture('user', '../../etc')).toBeNull();
    expect(calls.pictures).toEqual([]);
  });
});

describe('an account switched between practice and live', () => {
  it('can post only while it is live, and stops the moment it goes back to practice', async () => {
    const ref = { groupId: SALE, messageId: 'A1', senderId: SELLER };
    let mode: 'practice' | 'live' = 'practice';
    const wa = await connected({ sending: () => mode === 'live' });
    wa.upsert([photo('A1')]);
    await wa.transport.settled();

    await expect(wa.transport.sendQuotedText(ref, 'Sold')).rejects.toThrow('only reads');
    mode = 'live';
    await expect(wa.transport.sendQuotedText(ref, 'Sold')).resolves.toEqual({ messageId: 'sent-1' });
    mode = 'practice';
    await expect(wa.transport.sendQuotedText(ref, 'Sold')).rejects.toThrow('only reads');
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
