import { describe, expect, it } from 'vitest';
import { lotsOf } from '../../src/shared/lots.ts';
import { BAZAAR, harness, MARKET } from './helpers.ts';

const names = (h: ReturnType<typeof harness>) =>
  lotsOf(h.dibs.engine.snapshot().items).map((lot) => ({ group: lot.groupId, at: lot.latestAt, photos: lot.items.map((item) => item.ref.messageId) }));
const okoro = { groupId: MARKET, senderId: 'seller-okoro' };

describe('the feed’s lots', () => {
  it('puts the newest photo first in its lot, however long the lot runs', async () => {
    const h = harness();
    for (const key of ['cloud', 'tanjiro', 'pikachu', 'knight']) {
      await h.post(key);
      h.clock.now += 5 * 60_000;
      expect(names(h)[0]!.photos[0]).toBe(`m-${key}`);
    }
    expect(names(h)).toEqual([{ group: BAZAAR, at: h.item('knight').timestamp, photos: ['m-knight', 'm-pikachu', 'm-tanjiro', 'm-cloud'] }]);
  });

  it('moves a lot to the top when it gets a new photo', async () => {
    const h = harness();
    await h.post('cloud');
    h.clock.now += 1000;
    await h.post('link', okoro);
    expect(names(h).map((lot) => lot.group)).toEqual([MARKET, BAZAAR]);

    h.clock.now += 1000;
    await h.post('pikachu');
    expect(names(h)).toEqual([
      { group: BAZAAR, at: h.item('pikachu').timestamp, photos: ['m-pikachu', 'm-cloud'] },
      { group: MARKET, at: h.item('link').timestamp, photos: ['m-link'] },
    ]);
  });

  it('keeps the newest of what is shown on top when the feed is narrowed', async () => {
    const h = harness();
    await h.post('cloud');
    h.clock.now += 1000;
    await h.post('link', okoro);
    h.clock.now += 1000;
    await h.post('tanjiro');
    const wanted = h.dibs.engine.snapshot().items.filter((item) => item.status === 'match' || item.status === 'maybe');
    expect(lotsOf(wanted).map((lot) => lot.items.map((item) => item.ref.messageId))).toEqual([['m-link'], ['m-cloud']]);
  });

  it('starts a new lot above the old one once the seller has gone quiet', async () => {
    const h = harness();
    await h.post('cloud');
    h.clock.now += 11 * 60_000;
    await h.post('pikachu');
    expect(names(h).map((lot) => lot.photos)).toEqual([['m-pikachu'], ['m-cloud']]);
  });
});
