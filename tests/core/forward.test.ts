import { describe, expect, it } from 'vitest';
import { cleanPhone, MAX_FORWARDS_PER_DAY } from '../../src/core/forward.ts';
import { defaultSharedSettings, SharedSettingsSchema } from '../../src/core/settings.ts';
import { harness } from './helpers.ts';

const SAM = { name: 'Sam', phone: '919800000001' };
const RIA = { name: 'Ria', phone: '447700900123' };

/** Forwards to one person and gives that one answer. */
const one = async (h: ReturnType<typeof harness>, itemId: string, to: { name: string; phone: string }) => (await h.dibs.userForwards(itemId, [to]))[0]!;

const logged = (h: ReturnType<typeof harness>, type: string) => h.audit.all().filter((entry) => entry.type === type);

describe('forwarding a photo to a friend', () => {
  it('forwards the exact photo to that one friend, and posts nothing in the group', async () => {
    const h = harness();
    const cloud = await h.post('cloud');

    await expect(one(h, cloud.id, SAM)).resolves.toMatchObject({ kind: 'forwarded', to: 'Sam' });
    expect(h.transport.forwarded).toMatchObject([{ ref: cloud.ref, phone: '919800000001' }]);
    expect(h.transport.sent).toEqual([]);
    expect(h.item('cloud').forwards).toMatchObject([{ to: 'Sam', phone: '919800000001', practice: false }]);
    expect(logged(h, 'forwarded')).toMatchObject([{ itemId: cloud.id, detail: 'Forwarded it to Sam.' }]);
  });

  it('never forwards by itself: a wanted photo that nobody answers goes nowhere', async () => {
    const h = harness();
    await h.post('cloud');
    await h.post('pikachu');
    h.clock.now += 10 * 60_000;
    h.dibs.engine.tick();
    expect(h.transport.forwarded).toEqual([]);
  });

  it('counts as skipping: the open question closes and no reply is sent', async () => {
    const h = harness();
    const cloud = await h.post('cloud');
    const promptId = h.promptFor('cloud');

    await one(h, cloud.id, SAM);
    expect(h.dibs.engine.snapshot().prompts).toEqual([]);
    expect(h.item('cloud')).toMatchObject({ promptState: 'declined', claim: null, availability: 'open' });
    // The card is gone, so its Send can no longer do anything.
    await expect(h.dibs.userApproves(promptId, 'Sold')).resolves.toMatchObject({ kind: 'refused', reason: 'prompt-not-open' });
    expect(h.transport.sent).toEqual([]);
  });

  it('works on an old photo with no question open, including one already claimed or not on your list', async () => {
    const h = harness();
    const cloud = await h.post('cloud');
    await h.dibs.userApproves(h.promptFor('cloud'), 'Sold');
    await expect(one(h, cloud.id, SAM)).resolves.toMatchObject({ kind: 'forwarded' });
    expect(h.item('cloud')).toMatchObject({ availability: 'claimed-by-me', forwards: [{ to: 'Sam' }] });
    expect(h.transport.sent).toHaveLength(1);
  });

  it('sends nothing in practice mode, and says so', async () => {
    const h = harness({ mode: 'practice' });
    const cloud = await h.post('cloud');
    await expect(one(h, cloud.id, SAM)).resolves.toMatchObject({ kind: 'practice', to: 'Sam' });
    expect(h.transport.forwarded).toEqual([]);
    expect(h.item('cloud').forwards).toMatchObject([{ to: 'Sam', practice: true }]);
    expect(logged(h, 'practice-forward')[0]!.detail).toContain('Nothing was sent');
  });

  it('sends one photo to one friend once, but lets it go to a second friend', async () => {
    const h = harness();
    const cloud = await h.post('cloud');
    await one(h, cloud.id, SAM);
    await expect(one(h, cloud.id, SAM)).resolves.toMatchObject({ kind: 'refused', message: 'You already forwarded this to Sam.' });
    await expect(one(h, cloud.id, RIA)).resolves.toMatchObject({ kind: 'forwarded', to: 'Ria' });
    expect(h.transport.forwarded.map((forward) => forward.phone)).toEqual(['919800000001', '447700900123']);
    expect(h.item('cloud').forwards.map((note) => note.to)).toEqual(['Sam', 'Ria']);
  });

  it('two presses at once still send it once', async () => {
    const h = harness();
    const cloud = await h.post('cloud');
    const outcomes = await Promise.all([one(h, cloud.id, SAM), one(h, cloud.id, SAM)]);
    expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['forwarded', 'refused']);
    expect(h.transport.forwarded).toHaveLength(1);
  });

  it('does not send twice when WhatsApp fails in a way that may have got through, and leaves the question open', async () => {
    const h = harness();
    const cloud = await h.post('cloud');
    h.transport.failNextSend('No confirmation from WhatsApp in time.');
    await expect(one(h, cloud.id, SAM)).resolves.toMatchObject({ kind: 'failed', to: 'Sam' });
    expect(h.item('cloud').forwards).toEqual([]);
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(1);

    const again = await one(h, cloud.id, SAM);
    expect(again).toMatchObject({ kind: 'refused' });
    expect(again.kind === 'refused' && again.message).toContain('may have gone through');
    expect(h.transport.forwarded).toEqual([]);
  });

  it('can be tried again when it is certain nothing left', async () => {
    const h = harness();
    const cloud = await h.post('cloud');
    h.transport.failNextSend('That number is not on WhatsApp.', true);
    await expect(one(h, cloud.id, SAM)).resolves.toMatchObject({ kind: 'refused', message: 'That number is not on WhatsApp.' });
    await expect(one(h, cloud.id, SAM)).resolves.toMatchObject({ kind: 'forwarded', to: 'Sam' });
    expect(h.transport.forwarded).toHaveLength(1);
  });

  it('refuses a photo that is gone from the feed, a photo it cannot read back, and a number that is not one', async () => {
    const h = harness();
    await expect(one(h, 'no-such-item', SAM)).resolves.toMatchObject({ kind: 'refused', message: 'That photo is no longer in the feed.' });
    const unreadable = await h.post('cloud', { quotable: false });
    await expect(one(h, unreadable.id, SAM)).resolves.toMatchObject({ kind: 'refused' });
    const pikachu = await h.post('pikachu');
    await expect(one(h, pikachu.id, { name: 'Sam', phone: '12345' })).resolves.toMatchObject({ kind: 'refused' });
    expect(h.transport.forwarded).toEqual([]);
  });

  it('stops at the daily limit', async () => {
    const h = harness();
    const cloud = await h.post('cloud');
    for (let n = 0; n < MAX_FORWARDS_PER_DAY; n += 1) {
      const outcome = await one(h, cloud.id, { name: `Friend ${n}`, phone: String(919800000000 + n) });
      expect(outcome.kind).toBe('forwarded');
    }
    await expect(one(h, cloud.id, RIA)).resolves.toMatchObject({ kind: 'refused', message: 'You have reached the limit on forwards for today.' });
    expect(h.transport.forwarded).toHaveLength(MAX_FORWARDS_PER_DAY);
  });
});

describe('forwarding a photo to several people at once', () => {
  it('sends it to each of them in the order chosen, and answers for each', async () => {
    const h = harness();
    const cloud = await h.post('cloud');

    const outcomes = await h.dibs.userForwards(cloud.id, [SAM, RIA]);
    expect(outcomes).toMatchObject([
      { kind: 'forwarded', to: 'Sam' },
      { kind: 'forwarded', to: 'Ria' },
    ]);
    expect(h.transport.forwarded.map((forward) => forward.phone)).toEqual(['919800000001', '447700900123']);
    expect(h.item('cloud').forwards.map((note) => note.phone)).toEqual(['919800000001', '447700900123']);
    expect(h.transport.sent).toEqual([]);
  });

  it('closes the question once, as skipped, when the photo reached at least one of them', async () => {
    const h = harness();
    const cloud = await h.post('cloud');
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(1);

    await h.dibs.userForwards(cloud.id, [SAM, RIA]);
    expect(h.dibs.engine.snapshot().prompts).toEqual([]);
    expect(h.item('cloud').promptState).toBe('declined');
    expect(logged(h, 'prompt-declined')).toHaveLength(1);
  });

  it('carries on past someone it cannot reach, and says which one that was', async () => {
    const h = harness();
    const cloud = await h.post('cloud');
    h.transport.failNextSend('That number is not on WhatsApp.', true);

    const outcomes = await h.dibs.userForwards(cloud.id, [SAM, RIA]);
    expect(outcomes).toMatchObject([{ kind: 'refused', message: 'That number is not on WhatsApp.' }, { kind: 'forwarded', to: 'Ria' }]);
    expect(h.item('cloud').forwards.map((note) => note.to)).toEqual(['Ria']);
  });

  it('leaves the question open when it reached nobody', async () => {
    const h = harness();
    const cloud = await h.post('cloud');
    h.transport.failNextSend('That number is not on WhatsApp.', true);

    await expect(h.dibs.userForwards(cloud.id, [SAM])).resolves.toMatchObject([{ kind: 'refused' }]);
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(1);
    await expect(h.dibs.userForwards(cloud.id, [])).resolves.toEqual([]);
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(1);
  });
});

describe('a friend’s number', () => {
  it('is kept as digits with the country code, however it was typed', () => {
    expect(cleanPhone('+91 98000 00001')).toBe('919800000001');
    expect(cleanPhone('0044 7700 900123')).toBe('447700900123');
    expect(cleanPhone('(91) 98000-00001')).toBe('919800000001');
    expect(cleanPhone('12345')).toBeNull();
    expect(cleanPhone('not a number')).toBeNull();
    expect(cleanPhone('1234567890123456')).toBeNull();
  });

  it('is saved only when it is a full number, and the list starts empty', () => {
    expect(defaultSharedSettings().friends).toEqual([]);
    const save = (friends: unknown) => SharedSettingsSchema.safeParse({ ...defaultSharedSettings(), friends }).success;
    expect(save([{ id: 'f1', name: 'Sam', phone: '919800000001' }])).toBe(true);
    expect(save([{ id: 'f1', name: 'Sam', phone: '+91 98000 00001' }])).toBe(false);
    expect(save([{ id: 'f1', name: '', phone: '919800000001' }])).toBe(false);
  });
});
