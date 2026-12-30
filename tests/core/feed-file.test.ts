import { describe, expect, it } from 'vitest';
import { CLOSED_UNANSWERED, CLOSED_UNCHECKED } from '../../src/core/engine.ts';
import { packFeed, readFeed } from '../../src/core/feed-file.ts';
import type { ItemView } from '../../src/core/types.ts';
import { dayTime } from '../../src/shared/when.ts';
import { BAZAAR, harness, type Harness, replying } from './helpers.ts';

/** The feed after being written to its file and read back, as it is between two launches. */
const kept = (h: Harness): ItemView[] => readFeed(JSON.parse(JSON.stringify(packFeed(h.dibs.engine.snapshot().items))));
const ids = (h: Harness) => h.dibs.engine.snapshot().items.map((item) => item.ref.messageId);

/** A sale in progress when the app is closed: one answered, one being asked, one not wanted. */
async function closedMidSale(): Promise<ItemView[]> {
  const h = harness({ mode: 'practice' });
  await h.post('cloud', { caption: '650' });
  h.clock.now += 1000;
  await h.post('tanjiro');
  h.clock.now += 1000;
  await h.post('pikachu');
  await h.dibs.userApproves(h.promptFor('cloud'));
  expect(h.item('pikachu').promptState).toBe('open');
  const file = kept(h);
  expect(file).toEqual(h.dibs.engine.snapshot().items);
  return file;
}

describe('keeping the feed between launches', () => {
  it('comes back as it was left, newest first, and asks about nothing', async () => {
    const h = harness({ mode: 'practice' });
    h.dibs.engine.restore(await closedMidSale());

    expect(ids(h)).toEqual(['m-pikachu', 'm-tanjiro', 'm-cloud']);
    expect(h.dibs.engine.snapshot().items.every((item) => item.earlier)).toBe(true);
    expect(h.dibs.engine.snapshot().prompts).toEqual([]);
    expect(h.vision.calls).toBe(0);
    expect(h.item('cloud')).toMatchObject({ status: 'match', claim: { kind: 'practice', text: 'Sold' }, sale: { total: 650 } });
    expect(h.item('tanjiro').status).toBe('skip');
    // The question that was open when the app closed is closed, and says why.
    expect(h.item('pikachu')).toMatchObject({ status: 'match', promptState: 'withdrawn', note: CLOSED_UNANSWERED });
  });

  it('leaves a photo unchecked if the app closed while it was being looked at', async () => {
    const first = harness();
    first.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'm-cloud', senderId: 'seller-mina', image: 'cloud' }, first.images);
    const file = kept(first);
    expect(file[0]!.status).toBe('checking');
    await first.dibs.engine.settled();

    const h = harness();
    h.dibs.engine.restore(file);
    await h.dibs.engine.settled();
    expect(h.item('cloud')).toMatchObject({ status: 'unchecked', note: CLOSED_UNCHECKED, promptState: null });
    expect(h.dibs.engine.snapshot().prompts).toEqual([]);
  });

  it('puts what arrives next on top, in the same lot if the seller is still posting', async () => {
    const h = harness({ mode: 'practice' });
    h.dibs.engine.restore(await closedMidSale());
    h.clock.now += 5 * 60_000;
    const next = await h.post('link');
    expect(ids(h)).toEqual(['m-link', 'm-pikachu', 'm-tanjiro', 'm-cloud']);
    expect(next).toMatchObject({ earlier: false, lotId: h.item('cloud').lotId, promptState: 'open' });

    h.clock.now += 11 * 60_000;
    expect((await h.post('joker')).lotId).not.toBe(next.lotId);
  });

  it('still hears what happens to an older photo once the app is open again', async () => {
    const h = harness();
    h.dibs.engine.restore(await closedMidSale());
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-pikachu', text: 'Sold' }, h.images);
    expect(h.item('pikachu')).toMatchObject({ availability: 'claimed-by-other', missed: true });
    h.transport.step({ atMs: 0, type: 'revoked', groupId: BAZAAR, messageId: 'm-tanjiro' }, h.images);
    expect(h.item('tanjiro').availability).toBe('removed');
  });

  it('lets an older photo be replied to, by the person, once its original message is back', async () => {
    const h = harness({ mode: 'live' });
    h.dibs.engine.restore(await closedMidSale());
    const pikachu = h.item('pikachu');

    // Without the message it arrived as, there is nothing to quote and nothing is sent.
    expect(h.dibs.userAsks(pikachu.id)).toEqual({ ok: true });
    expect(await h.dibs.userApproves(h.promptFor('pikachu'), 'Sold')).toMatchObject({ kind: 'refused', reason: 'cannot-quote' });
    expect(h.transport.sent).toEqual([]);

    const tanjiro = h.item('tanjiro');
    h.transport.keep(tanjiro.ref);
    expect(h.dibs.userAsks(tanjiro.id)).toEqual({ ok: true });
    expect(h.dibs.engine.snapshot().prompts).toMatchObject([{ itemId: tanjiro.id, asked: true }]);
    expect(await h.dibs.userApproves(h.promptFor('tanjiro'), 'Sold')).toMatchObject({ kind: 'sent' });
    expect(h.transport.sent).toMatchObject([{ ref: tanjiro.ref, text: 'Sold' }]);
  });

  it('leaves out what no longer makes sense in the file and keeps the rest', async () => {
    const [pikachu, tanjiro, cloud] = await closedMidSale();
    const read = readFeed({
      version: 1,
      items: [
        pikachu,
        // A photo's file is named by its id, so an id that points anywhere else is not taken.
        { ...tanjiro, imageId: '../../settings' },
        { ...cloud, id: 'some-other|message' },
        pikachu,
        { ...cloud, status: 'sold' },
        'not an item',
        cloud,
      ],
    });
    expect(read.map((item) => item.ref.messageId)).toEqual(['m-pikachu', 'm-cloud']);
    expect(() => readFeed({ version: 2, items: [] })).toThrow();
    expect(() => readFeed([pikachu])).toThrow();
  });
});

describe('when a photo was posted', () => {
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
  const now = at(19, 9, 30);

  it('is the time alone today, and names the day before that', () => {
    expect(dayTime(at(19, 0, 5), now)).not.toMatch(/,/);
    expect(dayTime(at(18, 23, 51), now)).toMatch(/^Yesterday, \d/);
    expect(dayTime(at(12, 9), now)).toMatch(/12.*, \d/);
    expect(dayTime(at(12, 9), now)).not.toMatch(/Yesterday/);
  });
});

describe('a feed kept by an earlier build', () => {
  it('still opens: its prices are not sure, and its replies were the person’s own', async () => {
    const [pikachu, , cloud] = await closedMidSale();
    const { itemNo: _itemNo, sure: _sure, ...oldSale } = cloud!.sale;
    const { by: _by, ...oldClaim } = cloud!.claim as Extract<ItemView['claim'], { kind: 'practice' }>;
    const read = readFeed({ version: 1, items: [pikachu, { ...cloud, sale: oldSale, claim: oldClaim }] });
    expect(read.map((item) => item.ref.messageId)).toEqual(['m-pikachu', 'm-cloud']);
    expect(read[1]).toMatchObject({ sale: { total: 650, itemNo: null, sure: false }, claim: { kind: 'practice', by: 'you' } });
  });

  it('keeps the item number and who replied', async () => {
    const h = harness({ mode: 'practice' });
    replying(h.profile).interests.find((interest) => interest.id === 'pokemon')!.budget = 300;
    await h.post('pikachu', { caption: '457- 250' });
    expect(kept(h)[0]).toMatchObject({ sale: { itemNo: 457, total: 250, sure: true }, claim: { kind: 'practice', by: 'budget' } });
  });
});

describe('who took it, between launches', () => {
  it('is kept, and a feed from before it was known opens with nobody named', async () => {
    const h = harness({ mode: 'practice' });
    await h.post('sephiroth');
    await h.post('cloud');
    const dev = { name: 'Dev Malhotra', phone: '12025550147' };
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-sephiroth', text: 'Sold', who: dev }, h.images);
    const file = kept(h);
    expect(file.find((item) => item.ref.messageId === 'm-sephiroth')).toMatchObject({ buyer: dev, figures: [{ takenBy: 'other', buyer: dev }] });

    // Written by alpha.8: no buyer anywhere. A buyer that no longer reads right is dropped, and the photo kept.
    const strip = ({ buyer: _buyer, ...item }: ItemView) => ({ ...item, figures: item.figures.map(({ buyer: _b, ...figure }) => figure) });
    const [sephiroth, cloud] = [file.find((item) => item.ref.messageId === 'm-sephiroth')!, file.find((item) => item.ref.messageId === 'm-cloud')!];
    const read = readFeed({ version: 1, items: [strip(sephiroth), { ...cloud, buyer: { name: 'x'.repeat(200), phone: 'nope' } }] });
    expect(read.map((item) => [item.ref.messageId, item.buyer])).toEqual([
      ['m-sephiroth', null],
      ['m-cloud', null],
    ]);
    expect(read[0]!.figures[0]!.buyer).toBeNull();
  });
});
