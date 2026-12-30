import { describe, expect, it } from 'vitest';
import { DEMO_FIGURES, demoScenario } from '../../src/core/demo.ts';
import { STALE_MS } from '../../src/core/engine.ts';
import { BAZAAR, MARKET, harness, replying } from './helpers.ts';

const WANTED = ['cloud', 'pikachu', 'sephiroth', 'link', 'joker', 'jackfrost'];

describe('spotting', () => {
  it('prompts for wanted figures and stays quiet for look-alikes', async () => {
    const h = harness();
    for (const figure of DEMO_FIGURES) await h.post(figure.key);

    for (const key of WANTED) expect(h.item(key).status, key).toBe('match');
    expect(h.item('squall').status).toBe('maybe');
    for (const key of ['tanjiro', 'knight', 'gojo', 'sora', 'astronaut']) expect(h.item(key).status, key).toBe('skip');

    expect(h.dibs.engine.snapshot().prompts).toHaveLength(WANTED.length);
    expect(h.item('gojo').identified).toBe('Gojo (Jujutsu Kaisen)');
    expect(h.item('cloud').best).toMatchObject({ interestName: 'Final Fantasy VII', character: 'Cloud Strife' });
  });

  it('follows edits to the interests: a disabled series stops prompting', async () => {
    const h = harness();
    h.profile.interests.find((interest) => interest.id === 'ff7')!.enabled = false;
    expect((await h.post('cloud')).status).toBe('skip');
    expect((await h.post('pikachu')).status).toBe('match');
  });

  it('honours "only these characters"', async () => {
    const h = harness();
    const ff7 = h.profile.interests.find((interest) => interest.id === 'ff7')!;
    ff7.want = 'only';
    ff7.only = ['Sephiroth'];
    const cloud = await h.post('cloud');
    expect(cloud).toMatchObject({ status: 'skip', why: 'Cloud Strife is not one of the Final Fantasy VII characters you asked for.' });
    expect((await h.post('sephiroth')).status).toBe('match');
  });

  it('honours a series’ exceptions and Never these, and keeps the reason with the photo', async () => {
    const h = harness();
    h.profile.interests.find((interest) => interest.id === 'ff7')!.except = ['Cloud'];
    h.profile.never.push('Pikachu');
    expect(await h.post('cloud')).toMatchObject({ status: 'skip', promptState: null, why: 'Cloud is one you skip in Final Fantasy VII.' });
    expect(await h.post('pikachu')).toMatchObject({ status: 'skip', promptState: null, why: '“Pikachu” is on Never these.' });
    expect((await h.post('sephiroth')).status).toBe('match');
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(1);
  });

  it('checks nothing when no interests are set', async () => {
    const h = harness();
    h.profile.interests = [];
    const item = await h.post('cloud');
    expect(item.status).toBe('unchecked');
    expect(h.vision.calls).toBe(0);
  });

  it('ignores groups that are not watched', async () => {
    const h = harness();
    h.settings.groups[MARKET]!.watching = false;
    h.transport.step({ atMs: 0, type: 'item', groupId: MARKET, messageId: 'x', senderId: 's', image: 'cloud' }, h.images);
    h.transport.step({ atMs: 0, type: 'item', groupId: 'never-seen', messageId: 'y', senderId: 's', image: 'cloud' }, h.images);
    await h.dibs.engine.settled();
    expect(h.dibs.engine.snapshot().items).toHaveLength(0);
    expect(h.vision.calls).toBe(0);
  });

  it('never checks or prompts on history or stale messages', async () => {
    const h = harness();
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'old', senderId: 's', image: 'cloud', live: false }, h.images);
    h.transport.emit({
      type: 'item',
      ref: { groupId: BAZAAR, messageId: 'stale', senderId: 's' },
      timestamp: h.clock.now - STALE_MS - 1,
      live: true,
      image: h.images.get('cloud')!,
    });
    await h.dibs.engine.settled();
    expect(h.dibs.engine.snapshot().items).toHaveLength(0);
    expect(h.dibs.engine.snapshot().ignored.history).toBe(2);
    expect(h.vision.calls).toBe(0);
  });

  it('only treats listed sellers as sellers when a group names them', async () => {
    const h = harness();
    h.settings.groups[BAZAAR]!.sellerIds = ['seller-mina'];
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'chat', senderId: 'someone-else', image: 'cloud' }, h.images);
    await h.post('pikachu');
    expect(h.dibs.engine.snapshot().items.map((item) => item.ref.messageId)).toEqual(['m-pikachu']);
  });

  it('ignores a message delivered twice', async () => {
    const h = harness();
    await h.post('cloud');
    await h.post('cloud');
    expect(h.dibs.engine.snapshot().items).toHaveLength(1);
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(1);
  });

  it('groups a seller’s burst into one lot and starts a new lot after a gap', async () => {
    const h = harness();
    const first = await h.post('cloud');
    h.clock.now += 60_000;
    const second = await h.post('pikachu');
    h.clock.now += 11 * 60_000;
    const third = await h.post('link');
    expect(second.lotId).toBe(first.lotId);
    expect(third.lotId).not.toBe(first.lotId);
  });

  it('hands the feed over newest first, and photos posted in the same second last one first', async () => {
    const h = harness();
    await h.post('cloud');
    await h.post('tanjiro');
    h.clock.now += 1000;
    await h.post('pikachu');
    await h.post('knight');
    expect(h.dibs.engine.snapshot().items.map((item) => item.ref.messageId)).toEqual(['m-knight', 'm-pikachu', 'm-tanjiro', 'm-cloud']);
  });
});

describe('claiming', () => {
  it('sends nothing at all when nobody answers', async () => {
    const h = harness();
    h.transport.play(demoScenario(1), h.images, 1000);
    await new Promise((resolve) => setTimeout(resolve, 60));
    await h.dibs.engine.settled();
    expect(h.dibs.engine.snapshot().prompts.length).toBeGreaterThan(0);

    h.clock.now += 10 * 60_000;
    h.dibs.engine.tick();
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(0);
    expect(h.transport.sent).toHaveLength(0);
    expect(h.audit.all().some((entry) => entry.type === 'sent')).toBe(false);
  });

  it('yes posts exactly one reply, quoting that exact item', async () => {
    const h = harness();
    await h.post('tanjiro');
    await h.post('cloud');
    await h.post('pikachu');

    const outcome = await h.dibs.userApproves(h.promptFor('cloud'));
    expect(outcome.kind).toBe('sent');
    expect(h.transport.sent).toEqual([
      expect.objectContaining({ text: 'Sold', ref: { groupId: BAZAAR, messageId: 'm-cloud', senderId: 'seller-mina' } }),
    ]);
    expect(h.item('cloud').availability).toBe('claimed-by-me');
    expect(h.item('pikachu').promptState).toBe('open');
  });

  it('no sends nothing and closes the prompt', async () => {
    const h = harness();
    await h.post('cloud');
    h.dibs.userDeclines(h.promptFor('cloud'));
    expect(h.transport.sent).toHaveLength(0);
    expect(h.item('cloud').promptState).toBe('declined');
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(0);
  });

  it('a prompt can be answered once: a second yes is refused', async () => {
    const h = harness();
    await h.post('cloud');
    const promptId = h.promptFor('cloud');
    await h.dibs.userApproves(promptId);
    const again = await h.dibs.userApproves(promptId);
    expect(again).toMatchObject({ kind: 'refused', reason: 'prompt-not-open' });
    expect(h.transport.sent).toHaveLength(1);
  });

  it('practice mode records the choice and sends nothing', async () => {
    const h = harness({ mode: 'practice' });
    await h.post('cloud');
    const outcome = await h.dibs.userApproves(h.promptFor('cloud'));
    expect(outcome.kind).toBe('practice');
    expect(h.transport.sent).toHaveLength(0);
    expect(h.item('cloud').availability).toBe('open');
  });

  it('uses the reply each group expects', async () => {
    const h = harness();
    h.settings.groups[MARKET]!.claimText = 'Mine';
    await h.post('link', { groupId: MARKET, senderId: 'seller-okoro' });
    await h.dibs.userApproves(h.promptFor('link'));
    expect(h.transport.sent[0]).toMatchObject({ text: 'Mine', ref: { groupId: MARKET } });
  });

  it('withdraws the prompt when someone else replies Sold first', async () => {
    const h = harness();
    await h.post('sephiroth');
    const promptId = h.promptFor('sephiroth');
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-sephiroth', text: 'SOLD!!' }, h.images);

    expect(h.item('sephiroth')).toMatchObject({ availability: 'claimed-by-other', promptState: 'withdrawn' });
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(0);
    expect(await h.dibs.userApproves(promptId)).toMatchObject({ kind: 'refused', reason: 'prompt-not-open' });
    expect(h.transport.sent).toHaveLength(0);
  });

  it('keeps who claimed it first: their name and number, and nobody else who replied after', async () => {
    const h = harness();
    await h.post('sephiroth');
    const dev = { name: 'Dev Malhotra', phone: '12025550147' };
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-sephiroth', text: 'Sold', who: dev }, h.images);
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-2', quotes: 'm-sephiroth', text: 'Sold', who: { name: 'Late', phone: '12025550148' } }, h.images);

    expect(h.item('sephiroth')).toMatchObject({ availability: 'claimed-by-other', buyer: dev, note: 'Dev Malhotra claimed it first.' });
    expect(h.item('sephiroth').figures.map((figure) => figure.buyer)).toEqual([dev]);
    expect(h.audit.all().at(-1)).toMatchObject({ type: 'prompt-withdrawn', detail: 'Dev Malhotra claimed it first.' });
  });

  it('keeps no buyer for your own claim, the seller marking it sold, or a sender WhatsApp did not name', async () => {
    const h = harness();
    await h.post('cloud');
    await h.post('pikachu');
    await h.post('sephiroth');
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'me', fromMe: true, quotes: 'm-cloud', text: 'Sold', who: { name: 'Me', phone: '12025550100' } }, h.images);
    h.transport.step({ atMs: 0, type: 'edited', groupId: BAZAAR, messageId: 'm-pikachu', caption: 'SOLD' }, h.images);
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-x', quotes: 'm-sephiroth', text: 'Sold', who: { name: '  ', phone: 'not-a-number' } }, h.images);

    expect(h.item('cloud')).toMatchObject({ availability: 'claimed-by-me', buyer: null });
    expect(h.item('cloud').figures[0]!.buyer).toBeNull();
    expect(h.item('pikachu')).toMatchObject({ availability: 'claimed-by-other', buyer: null });
    expect(h.item('sephiroth')).toMatchObject({ availability: 'claimed-by-other', buyer: null, note: 'Someone else claimed it first.' });
  });

  it('does not prompt for an item that was claimed while its photo was being checked', async () => {
    const h = harness();
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'm-cloud', senderId: 'seller-mina', image: 'cloud' }, h.images);
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-cloud', text: 'sold' }, h.images);
    await h.dibs.engine.settled();
    expect(h.item('cloud')).toMatchObject({ status: 'match', availability: 'claimed-by-other', promptState: null });
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(0);
  });

  it('ignores chatter: unquoted replies and replies that are not claims', async () => {
    const h = harness();
    await h.post('cloud');
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: null, text: 'Sold' }, h.images);
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-cloud', text: 'how much is this one and is it sold with the stand?' }, h.images);
    expect(h.item('cloud').availability).toBe('open');
  });

  it('withdraws the prompt when the seller removes the item or marks it sold', async () => {
    const h = harness();
    await h.post('cloud');
    await h.post('pikachu');
    h.transport.step({ atMs: 0, type: 'revoked', groupId: BAZAAR, messageId: 'm-cloud' }, h.images);
    h.transport.step({ atMs: 0, type: 'edited', groupId: BAZAAR, messageId: 'm-pikachu', caption: 'SOLD' }, h.images);
    expect(h.item('cloud')).toMatchObject({ availability: 'removed', promptState: 'withdrawn' });
    expect(h.item('pikachu')).toMatchObject({ availability: 'claimed-by-other', promptState: 'withdrawn' });
  });

  it('notices a claim made from the phone and closes the prompt', async () => {
    const h = harness();
    await h.post('cloud');
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'me', fromMe: true, quotes: 'm-cloud', text: 'Sold' }, h.images);
    expect(h.item('cloud')).toMatchObject({ availability: 'claimed-by-me', promptState: 'withdrawn' });
  });

  it('refuses when the original message cannot be quoted', async () => {
    const h = harness();
    await h.post('cloud', { quotable: false });
    expect(await h.dibs.userApproves(h.promptFor('cloud'))).toMatchObject({ kind: 'refused', reason: 'cannot-quote' });
    expect(h.transport.sent).toHaveLength(0);
  });

  it('refuses when the group stopped being watched after the prompt opened', async () => {
    const h = harness();
    await h.post('cloud');
    h.settings.groups[BAZAAR]!.watching = false;
    expect(await h.dibs.userApproves(h.promptFor('cloud'))).toMatchObject({ kind: 'refused', reason: 'group-not-watched' });
  });

  it('refuses an answer that arrives after the prompt timed out', async () => {
    const h = harness();
    await h.post('cloud');
    const promptId = h.promptFor('cloud');
    h.clock.now += h.settings.prompt.timeoutSec * 1000 + 1;
    expect(await h.dibs.userApproves(promptId)).toMatchObject({ kind: 'refused', reason: 'prompt-expired' });
    expect(h.transport.sent).toHaveLength(0);
    expect(h.item('cloud').promptState).toBe('expired');
  });

  it('reports a failed send and does not retry it', async () => {
    const h = harness();
    await h.post('cloud');
    h.transport.failNextSend('connection lost');
    const outcome = await h.dibs.userApproves(h.promptFor('cloud'));
    expect(outcome).toMatchObject({ kind: 'failed', message: 'connection lost' });
    expect(h.transport.sent).toHaveLength(0);
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(0);
  });

  it('spaces out back-to-back claims, and drops one that is taken during the wait', async () => {
    const h = harness();
    await h.post('cloud');
    await h.post('pikachu');
    await h.post('sephiroth');

    const waits: number[] = [];
    h.onSleep.fn = (ms) => {
      waits.push(ms);
      if (waits.length === 2) {
        h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-sephiroth', text: 'sold' }, h.images);
      }
    };
    const results = await Promise.all([
      h.dibs.userApproves(h.promptFor('cloud')),
      h.dibs.userApproves(h.promptFor('pikachu')),
      h.dibs.userApproves(h.promptFor('sephiroth')),
    ]);

    expect(results.map((result) => result.kind)).toEqual(['sent', 'sent', 'refused']);
    expect(results[2]).toMatchObject({ reason: 'already-claimed' });
    expect(waits).toEqual([2000, 2000]);
    expect(h.transport.sent.map((reply) => reply.ref.messageId)).toEqual(['m-cloud', 'm-pikachu']);
  });

  it('stops at the daily claim limit', async () => {
    const h = harness();
    h.settings.limits.maxClaimsPerDay = 1;
    await h.post('cloud');
    await h.post('pikachu');
    await h.dibs.userApproves(h.promptFor('cloud'));
    expect(await h.dibs.userApproves(h.promptFor('pikachu'))).toMatchObject({ kind: 'refused', reason: 'daily-limit' });
    expect(h.transport.sent).toHaveLength(1);
  });

  it('writes every prompt and answer to the activity log', async () => {
    const h = harness();
    await h.post('cloud');
    await h.post('pikachu');
    await h.dibs.userApproves(h.promptFor('cloud'));
    h.dibs.userDeclines(h.promptFor('pikachu'));
    expect(h.audit.all().map((entry) => entry.type)).toEqual([
      'prompt-opened',
      'prompt-opened',
      'approved',
      'sent',
      'prompt-declined',
    ]);
  });
});

describe('photos with several figures', () => {
  const reply = (h: ReturnType<typeof harness>, key: string, text: string, fromMe = false) =>
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: fromMe ? 'me' : 'buyer-dev', fromMe, quotes: `m-${key}`, text }, h.images);
  const suggestion = (h: ReturnType<typeof harness>, key: string) =>
    h.dibs.engine.snapshot().prompts.find((prompt) => prompt.itemId === h.item(key).id)?.suggestedText;

  it('offers to claim the wanted numbers when each figure has its own price', async () => {
    const h = harness();
    const trio = await h.post('trio', { caption: '550/220/650' });

    expect(trio.status).toBe('match');
    expect(trio.numbered).toBe(true);
    expect(trio.sale).toMatchObject({ mode: 'each', prices: [550, 220, 650] });
    expect(trio.figures.map((figure) => [figure.number, figure.outcome, figure.price])).toEqual([
      [1, 'match', 550],
      [2, 'match', 220],
      [3, 'skip', 650],
    ]);
    expect(trio.figures[2]!.identified).toBe('Naruto (Naruto)');
    expect(suggestion(h, 'trio')).toBe('Sold 1 2');

    await h.dibs.userApproves(h.promptFor('trio'));
    expect(h.transport.sent.map((sent) => sent.text)).toEqual(['Sold 1 2']);
    expect(h.item('trio').figures.map((figure) => figure.takenBy)).toEqual(['me', 'me', null]);
  });

  it('sends the reply the person typed instead of the suggestion', async () => {
    const h = harness();
    await h.post('trio', { caption: '550/220/650' });
    await h.dibs.userApproves(h.promptFor('trio'), 'Sold 1');
    expect(h.transport.sent.map((sent) => sent.text)).toEqual(['Sold 1']);
    expect(h.item('trio').figures.map((figure) => figure.takenBy)).toEqual(['me', null, null]);
  });

  it('claims a set with the plain claim word, and says how many are wanted', async () => {
    const h = harness();
    const set = await h.post('set5', { caption: '2000 for all' });
    expect(set.sale).toMatchObject({ mode: 'set', total: 2000 });
    expect(set.figures.filter((figure) => figure.outcome === 'match').map((figure) => figure.number)).toEqual([1, 2]);
    expect(set.figures.every((figure) => figure.price === null)).toBe(true);
    expect(suggestion(h, 'set5')).toBe('Sold');
  });

  it('leaves a crossed-out figure out of the suggestion, and does not prompt when it was the only wanted one', async () => {
    const h = harness();
    const crossed = await h.post('crossed', { caption: '400/600/300' });
    expect(crossed.figures.map((figure) => figure.crossedOut)).toEqual([false, true, false]);
    expect(suggestion(h, 'crossed')).toBe('Sold 1');

    const other = harness();
    other.profile.interests.find((interest) => interest.id === 'persona')!.enabled = false;
    const item = await other.post('crossed', { caption: '400/600/300' });
    expect(item).toMatchObject({ status: 'skip', promptState: null, missed: false });
    expect(item.note).toContain('crossed out');
    expect(other.dibs.engine.snapshot().prompts).toHaveLength(0);
  });

  it('updates the suggestion when another buyer takes one of the numbers', async () => {
    const h = harness();
    await h.post('trio', { caption: '550/220/650' });
    reply(h, 'trio', 'Sold 2');

    expect(h.item('trio')).toMatchObject({ availability: 'open', promptState: 'open', missed: false });
    expect(h.item('trio').figures.map((figure) => figure.takenBy)).toEqual([null, 'other', null]);
    expect(suggestion(h, 'trio')).toBe('Sold 1');

    // A number nobody wanted changes nothing for the person.
    reply(h, 'trio', 'sold 3');
    expect(suggestion(h, 'trio')).toBe('Sold 1');
    expect(h.item('trio').availability).toBe('open');
  });

  it('marks the photo missed once every wanted number has gone to someone else', async () => {
    const h = harness();
    await h.post('trio', { caption: '550/220/650' });
    reply(h, 'trio', 'Sold 1 2');

    expect(h.item('trio')).toMatchObject({ availability: 'open', promptState: 'withdrawn', missed: true });
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(0);
    expect(h.audit.all().at(-1)).toMatchObject({ type: 'prompt-withdrawn', detail: 'The ones you wanted were claimed first.' });

    reply(h, 'trio', 'sold 3');
    expect(h.item('trio').availability).toBe('claimed-by-other');
  });

  it('keeps who took each number, including one claimed while the photo was being checked', async () => {
    const h = harness();
    const dev = { name: 'Dev Malhotra', phone: '12025550147' };
    const noor = { name: null, phone: '919812345678' };
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'm-trio', senderId: 'seller-mina', image: 'trio', caption: '550/220/650' }, h.images);
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-trio', text: 'Sold 1', who: dev }, h.images);
    await h.dibs.engine.settled();
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-noor', quotes: 'm-trio', text: 'sold 3', who: noor }, h.images);

    expect(h.item('trio').figures.map((figure) => [figure.takenBy, figure.buyer])).toEqual([
      ['other', dev],
      [null, null],
      ['other', noor],
    ]);
    // Nobody took the whole photo.
    expect(h.item('trio').buyer).toBeNull();
  });

  it('gives every figure in a set the buyer of the set', async () => {
    const h = harness();
    const dev = { name: 'Dev Malhotra', phone: '12025550147' };
    await h.post('set5', { caption: '2000 for all' });
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-set5', text: 'Sold', who: dev }, h.images);
    expect(h.item('set5').buyer).toEqual(dev);
    expect(h.item('set5').figures.every((figure) => figure.takenBy === 'other' && figure.buyer?.phone === dev.phone)).toBe(true);
  });

  it('treats a set as one item: a claim for it takes everything', async () => {
    const h = harness();
    await h.post('set5', { caption: '2000 for all' });
    reply(h, 'set5', 'Sold');
    expect(h.item('set5')).toMatchObject({ availability: 'claimed-by-other', promptState: 'withdrawn', missed: true });
  });

  it('counts a numbered claim that lands while the photo is still being checked', async () => {
    const h = harness();
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'm-trio', senderId: 'seller-mina', image: 'trio', caption: '550/220/650' }, h.images);
    reply(h, 'trio', 'Sold 1');
    await h.dibs.engine.settled();
    expect(h.item('trio').figures.map((figure) => figure.takenBy)).toEqual(['other', null, null]);
    expect(suggestion(h, 'trio')).toBe('Sold 2');
  });

  it('follows a caption the seller edits', async () => {
    const h = harness();
    await h.post('trio', { caption: '900' });
    expect(h.item('trio').sale.mode).toBe('unclear');
    expect(suggestion(h, 'trio')).toBe('Sold 1 2');
    h.transport.step({ atMs: 0, type: 'edited', groupId: BAZAAR, messageId: 'm-trio', caption: '900 for all' }, h.images);
    expect(h.item('trio').sale).toMatchObject({ mode: 'set', total: 900 });
    expect(suggestion(h, 'trio')).toBe('Sold');
  });
});

describe('missing out', () => {
  it('flags a wanted figure another buyer took first, and not one the person skipped or did not want', async () => {
    const h = harness();
    const sold = (key: string) =>
      h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: `m-${key}`, text: 'Sold' }, h.images);

    await h.post('sephiroth');
    sold('sephiroth');
    expect(h.item('sephiroth').missed).toBe(true);

    await h.post('cloud');
    h.dibs.userDeclines(h.promptFor('cloud'));
    sold('cloud');
    expect(h.item('cloud')).toMatchObject({ availability: 'claimed-by-other', missed: false });

    await h.post('tanjiro');
    sold('tanjiro');
    expect(h.item('tanjiro').missed).toBe(false);

    await h.post('pikachu');
    h.clock.now += h.settings.prompt.timeoutSec * 1000 + 1;
    h.dibs.engine.tick();
    sold('pikachu');
    expect(h.item('pikachu')).toMatchObject({ promptState: 'expired', missed: true });

    await h.post('link');
    h.transport.step({ atMs: 0, type: 'revoked', groupId: BAZAAR, messageId: 'm-link' }, h.images);
    expect(h.item('link').missed).toBe(false);
  });

  it('is not a miss when the person claimed it themselves', async () => {
    const h = harness({ mode: 'practice' });
    await h.post('cloud');
    await h.dibs.userApproves(h.promptFor('cloud'));
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-cloud', text: 'Sold' }, h.images);
    expect(h.item('cloud').missed).toBe(false);
  });
});

describe('switching listening off', () => {
  const WHY = 'Listening was switched off.';

  it('closes what was being asked and asks nothing until it is back on', async () => {
    const h = harness();
    await h.post('cloud');
    // Still being checked when listening stops.
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'm-pikachu', senderId: 'seller-mina', image: 'pikachu' }, h.images);
    await h.dibs.engine.stop();
    h.dibs.engine.closePrompts(WHY);
    await h.dibs.engine.settled();

    expect(h.dibs.engine.snapshot()).toMatchObject({ connection: 'closed', prompts: [] });
    expect(h.item('cloud')).toMatchObject({ promptState: 'withdrawn', note: WHY });
    expect(h.item('pikachu').status).toBe('match');
    expect(h.item('pikachu').promptState ?? null).toBeNull();

    // Posts made while it is off are not read at all.
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'm-link', senderId: 'seller-mina', image: 'link' }, h.images);
    await h.dibs.engine.settled();
    expect(h.dibs.engine.snapshot().items.map((item) => item.ref.messageId).sort()).toEqual(['m-cloud', 'm-pikachu']);

    await h.dibs.engine.start();
    await h.post('sephiroth');
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(1);
    expect(h.dibs.engine.snapshot().connection).toBe('open');
  });

  it('cannot be answered after it closed', async () => {
    const h = harness();
    await h.post('cloud');
    const promptId = h.promptFor('cloud');
    await h.dibs.engine.stop();
    h.dibs.engine.closePrompts(WHY);
    expect(await h.dibs.userApproves(promptId)).toMatchObject({ kind: 'refused' });
    expect(h.transport.sent).toHaveLength(0);
  });
});

describe('replying from the feed', () => {
  it('opens a reply for a photo the person skipped, and sends only when they press Send', async () => {
    const h = harness();
    await h.post('cloud');
    h.dibs.userDeclines(h.promptFor('cloud'));
    expect(h.item('cloud').promptState).toBe('declined');

    expect(h.dibs.userAsks(h.item('cloud').id)).toEqual({ ok: true });
    expect(h.item('cloud').promptState).toBe('open');
    expect(h.dibs.engine.snapshot().prompts).toMatchObject([{ asked: true, suggestedText: 'Sold' }]);
    // Opening the box posts nothing.
    expect(h.transport.sent).toHaveLength(0);

    expect(await h.dibs.userApproves(h.promptFor('cloud'), 'Sold please')).toMatchObject({ kind: 'sent', text: 'Sold please' });
    expect(h.transport.sent).toMatchObject([{ text: 'Sold please', ref: { messageId: 'm-cloud' } }]);
  });

  it('works for a photo Dibs never asked about, and keeps the reply open when another figure in it is taken', async () => {
    const h = harness();
    await h.post('tanjiro');
    expect(h.item('tanjiro')).toMatchObject({ status: 'skip', promptState: null });
    expect(h.dibs.engine.snapshot().prompts).toHaveLength(0);

    expect(h.dibs.userAsks(h.item('tanjiro').id)).toEqual({ ok: true });
    expect(h.dibs.engine.snapshot().prompts).toMatchObject([{ asked: true }]);
    expect(await h.dibs.userApproves(h.promptFor('tanjiro'))).toMatchObject({ kind: 'sent', text: 'Sold' });
  });

  it('can be reopened after it timed out', async () => {
    const h = harness();
    await h.post('cloud');
    h.clock.now += 10 * 60_000;
    h.dibs.engine.tick();
    expect(h.item('cloud').promptState).toBe('expired');
    expect(h.dibs.userAsks(h.item('cloud').id)).toEqual({ ok: true });
    expect(await h.dibs.userApproves(h.promptFor('cloud'))).toMatchObject({ kind: 'sent' });
  });

  it('says why when there is nothing to reply to', async () => {
    const h = harness();
    await h.post('cloud');
    await h.dibs.userApproves(h.promptFor('cloud'));
    expect(h.dibs.userAsks(h.item('cloud').id)).toEqual({ ok: false, error: 'You already replied to this one.' });

    await h.post('sephiroth');
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-sephiroth', text: 'Sold' }, h.images);
    expect(h.dibs.userAsks(h.item('sephiroth').id)).toEqual({ ok: false, error: 'Someone else already claimed it.' });

    await h.post('link');
    h.dibs.userDeclines(h.promptFor('link'));
    await h.dibs.engine.stop();
    expect(h.dibs.userAsks(h.item('link').id)).toEqual({ ok: false, error: 'Switch listening on to reply.' });
    expect(h.dibs.userAsks('no-such-item')).toMatchObject({ ok: false });
    expect(h.transport.sent).toHaveLength(1);
  });

  it('a practice reply counts as the one reply for that photo', async () => {
    const h = harness({ mode: 'practice' });
    await h.post('cloud');
    h.dibs.userDeclines(h.promptFor('cloud'));
    h.dibs.userAsks(h.item('cloud').id);
    expect(await h.dibs.userApproves(h.promptFor('cloud'))).toMatchObject({ kind: 'practice' });
    expect(h.dibs.userAsks(h.item('cloud').id)).toMatchObject({ ok: false });
    expect(h.transport.sent).toHaveLength(0);
  });
});

describe('several accounts', () => {
  it('checks a photo two accounts both see once, against one daily limit', async () => {
    const first = harness();
    const second = harness({ classifier: first.dibs.classifier });
    await first.post('cloud');
    await second.post('cloud');
    expect(second.item('cloud').status).toBe('match');
    expect(first.dibs.classifier.stats.checksToday).toBe(1);

    // Each account still asks, and answers, for itself.
    expect(first.dibs.engine.snapshot().prompts).toHaveLength(1);
    expect(second.dibs.engine.snapshot().prompts).toHaveLength(1);
    await first.dibs.userApproves(first.promptFor('cloud'));
    expect(first.transport.sent).toHaveLength(1);
    expect(second.transport.sent).toHaveLength(0);
    expect(second.item('cloud').promptState).toBe('open');
  });
});

describe('replying within a budget', () => {
  type H = ReturnType<typeof harness>;
  const series = (h: H, id: string) => h.profile.interests.find((interest) => interest.id === id)!;
  /** Replying by itself is on, with a limit for the day, and one series has a price. */
  const withBudget = (id: string, budget: number, options: Parameters<typeof harness>[0] = {}, dayLimit = 5000): H => {
    const h = harness(options);
    replying(h.profile, dayLimit);
    series(h, id).budget = budget;
    return h;
  };
  const prompts = (h: H) => h.dibs.engine.snapshot().prompts;
  const post = (h: H, key: string, caption: string) =>
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: `m-${key}`, senderId: 'seller-mina', image: key, caption }, h.images);

  it('replies by itself, once, to a certain match at a price within budget', async () => {
    const h = withBudget('ff7', 700, {}, 3000);
    const cloud = await h.post('cloud', { caption: '650' });

    expect(h.transport.sent).toEqual([expect.objectContaining({ text: 'Sold', ref: { groupId: BAZAAR, messageId: 'm-cloud', senderId: 'seller-mina' } })]);
    expect(cloud).toMatchObject({ availability: 'claimed-by-me', promptState: 'approved', claim: { kind: 'sent', text: 'Sold', by: 'budget' }, missed: false });
    // The photo keeps why, to be read afterwards.
    expect(cloud.why).toBe('Certain, 650, within your 700 for Final Fantasy VII.');
    // There was nothing to ask, and the log has one line for it, with what the day has come to.
    expect(prompts(h)).toEqual([]);
    expect(h.audit.all()).toMatchObject([{ type: 'sent-by-itself', itemId: cloud.id, detail: 'Replied "Sold" at 650, within your 700. 650 of 3,000 today.' }]);
    expect(h.spend.today(false)).toEqual({ total: 650, count: 1 });
  });

  it('asks as usual, and says why on the photo, when the price is over, missing or unclear', async () => {
    const h = withBudget('ff7', 600);
    expect(await h.post('cloud', { caption: '650' })).toMatchObject({ promptState: 'open', why: '650 is over your 600 for Final Fantasy VII.', claim: null });
    expect(await h.post('sephiroth')).toMatchObject({ promptState: 'open', claim: null, why: 'The caption has no plain price.' });
    expect(prompts(h)).toHaveLength(2);
    expect(h.transport.sent).toEqual([]);
    expect(h.spend.today(false).total).toBe(0);

    // The person can still say yes themselves, and that is never counted as Dibs spending by itself.
    expect(await h.dibs.userApproves(h.promptFor('cloud'))).toMatchObject({ kind: 'sent', by: 'you' });
    expect(h.spend.today(false)).toEqual({ total: 0, count: 0 });
    // The reason is still there after the answer.
    expect(h.item('cloud').why).toBe('650 is over your 600 for Final Fantasy VII.');
  });

  it('asks when it is not certain, however low the price', async () => {
    const h = withBudget('zelda', 5000);
    // The practice Link is a likely match, not a certain one.
    expect(await h.post('link', { caption: '450' })).toMatchObject({ promptState: 'open', claim: null, why: 'Likely, not certain. Dibs replies by itself only when certain.' });
    expect(h.transport.sent).toEqual([]);
  });

  it('does nothing without a price, with the switch off, without a limit for the day, or for a series without one', async () => {
    const none = harness();
    expect(await none.post('cloud', { caption: '650' })).toMatchObject({ promptState: 'open', why: null });

    // Off, the card still says what Dibs would have done.
    const off = withBudget('ff7', 700);
    off.profile.budgetsOn = false;
    expect(await off.post('cloud', { caption: '650' })).toMatchObject({ promptState: 'open', why: 'Within your 700. Dibs would have replied by itself.' });
    expect(await off.post('sephiroth', { caption: '900' })).toMatchObject({ promptState: 'open', why: '900 is over your 700 for Final Fantasy VII.' });

    const noLimit = withBudget('ff7', 700);
    noLimit.profile.dayLimit = null;
    expect(await noLimit.post('cloud', { caption: '650' })).toMatchObject({ promptState: 'open', claim: null });

    const other = withBudget('ff7', 700);
    expect(await other.post('pikachu', { caption: '250' })).toMatchObject({ promptState: 'open', why: null });
    for (const h of [none, off, noLimit, other]) {
      expect(h.transport.sent).toEqual([]);
      expect(h.spend.today(false).total).toBe(0);
    }
  });

  it('goes by the list as it is when the photo has been checked, not when it arrived', async () => {
    const h = withBudget('ff7', 700);
    post(h, 'cloud', '650');
    // Switched off while the photo was still being looked at.
    h.profile.budgetsOn = false;
    await h.dibs.engine.settled();
    expect(h.item('cloud')).toMatchObject({ promptState: 'open', claim: null });
    expect(h.transport.sent).toEqual([]);
  });

  it('holds every character in the series to the one price', async () => {
    const h = withBudget('ff7', 650);
    expect((await h.post('cloud', { caption: '650' })).claim).toMatchObject({ kind: 'sent', by: 'budget' });
    expect(await h.post('sephiroth', { caption: '700' })).toMatchObject({ promptState: 'open', why: '700 is over your 650 for Final Fantasy VII.' });
    expect(h.transport.sent).toHaveLength(1);
  });

  it('stops at the day’s limit, asks instead, says so once, and starts again the next day', async () => {
    const told: string[] = [];
    const h = withBudget('ff7', 800, {}, 1000);
    series(h, 'pokemon').budget = 800;
    expect((await h.post('cloud', { caption: '650' })).claim).toMatchObject({ kind: 'sent', by: 'budget' });
    // 650 has gone. 700 more would pass 1,000, so this one is asked about, and its Send still works.
    const sephiroth = await h.post('sephiroth', { caption: '700' });
    expect(sephiroth).toMatchObject({ promptState: 'open', claim: null, why: '700 would go over today’s 1,000.' });
    // Something that still fits is still replied to.
    expect((await h.post('pikachu', { caption: '250' })).claim).toMatchObject({ kind: 'sent', by: 'budget' });
    expect(h.spend.today(false)).toEqual({ total: 900, count: 2 });
    for (const entry of h.audit.all()) if (entry.type === 'limit-reached') told.push(entry.detail);
    expect(told).toEqual(['650 of today’s 1,000 is used. Dibs asks about anything that would go over it.']);

    // A reply the person sends is not held to this limit, and does not count toward it.
    expect(await h.dibs.userApproves(h.promptFor('sephiroth'))).toMatchObject({ kind: 'sent', by: 'you' });
    expect(h.spend.today(false).total).toBe(900);

    // Tomorrow is a new day.
    h.clock.now += 24 * 3600_000;
    expect(h.spend.today(false).total).toBe(0);
    expect(h.spend.left(1000, false)).toBe(1000);
  });

  it('keeps the day’s total between launches', async () => {
    const first = withBudget('ff7', 800, {}, 1000);
    await first.post('cloud', { caption: '650' });
    const second = withBudget('ff7', 800, { spendFile: first.spendFile }, 1000);
    expect(second.spend.today(false).total).toBe(650);
    expect(await second.post('sephiroth', { caption: '700' })).toMatchObject({ promptState: 'open', why: '700 would go over today’s 1,000.' });
    expect(second.transport.sent).toEqual([]);
  });

  it('two photos at once cannot both spend the same room', async () => {
    const h = withBudget('ff7', 800, {}, 1000);
    post(h, 'cloud', '650');
    post(h, 'sephiroth', '700');
    await h.dibs.engine.settled();
    expect(h.transport.sent).toHaveLength(1);
    expect(h.spend.today(false).total).toBeLessThanOrEqual(1000);
    expect(prompts(h)).toHaveLength(1);
  });

  it('in practice mode records what it would have replied, sends nothing, and spends none of the real day', async () => {
    const h = withBudget('ff7', 700, { mode: 'practice' }, 1000);
    expect((await h.post('cloud', { caption: '650' })).claim).toMatchObject({ kind: 'practice', text: 'Sold', by: 'budget' });
    expect(h.transport.sent).toEqual([]);
    expect(h.audit.all()).toMatchObject([{ type: 'practice-claim', detail: 'Practice mode: would have replied "Sold" by itself, at 650, within your 700. Nothing was sent.' }]);
    expect(h.spend.today(false).total).toBe(0);
    // A practice run still shows the limit working.
    expect(h.spend.today(true)).toEqual({ total: 650, count: 1 });
    expect(await h.post('sephiroth', { caption: '700' })).toMatchObject({ promptState: 'open', why: '700 would go over today’s 1,000.' });
  });

  it('stops replying by itself after a reply that may not have gone, until it is started again', async () => {
    const h = withBudget('ff7', 800);
    h.transport.failNextSend('socket closed');
    const cloud = await h.post('cloud', { caption: '650' });
    expect(cloud.claim).toMatchObject({ kind: 'failed' });
    // It may have been posted, so it counts.
    expect(h.spend.today(false).total).toBe(650);
    expect(h.spend.stopped).toMatchObject({ why: 'failed' });
    expect(h.audit.all().map((entry) => entry.type)).toEqual(['send-failed', 'stopped']);

    // The switch is still on, but Dibs asks, and says why.
    expect(h.profile.budgetsOn).toBe(true);
    expect(await h.post('sephiroth', { caption: '700' })).toMatchObject({ promptState: 'open', claim: null, why: 'Within your 800. Replying by itself is stopped, so Dibs is asking.' });
    expect(h.transport.sent).toHaveLength(0);

    h.spend.resume();
    series(h, 'pokemon').budget = 300;
    expect((await h.post('pikachu', { caption: '100' })).claim).toMatchObject({ kind: 'sent', by: 'budget' });
  });

  it('can be paused by the person without switching it off', async () => {
    const h = withBudget('ff7', 800);
    h.spend.stop('paused');
    expect(await h.post('cloud', { caption: '650' })).toMatchObject({ promptState: 'open', claim: null });
    h.spend.resume();
    expect((await h.post('sephiroth', { caption: '700' })).claim).toMatchObject({ kind: 'sent', by: 'budget' });
  });

  it('reads the price after the seller’s item number, not the number itself', async () => {
    const h = withBudget('pokemon', 300);
    // 457 would be over the budget. The price is 250.
    const pikachu = await h.post('pikachu', { caption: '457- 250' });
    expect(pikachu.sale).toMatchObject({ itemNo: 457, total: 250, sure: true });
    expect(pikachu.claim).toMatchObject({ kind: 'sent', by: 'budget' });

    // The same seller's next photo has only the next number on it: no price, so it is asked about.
    series(h, 'ff7').budget = 5000;
    const cloud = await h.post('cloud', { caption: '458' });
    expect(cloud.sale).toMatchObject({ itemNo: 458, total: null });
    expect(cloud).toMatchObject({ promptState: 'open', claim: null });
    expect(h.transport.sent).toHaveLength(1);

    // Another seller's lone number is a price like any other.
    const sephiroth = await h.post('sephiroth', { caption: '459', senderId: 'seller-okoro' });
    expect(sephiroth.sale).toMatchObject({ itemNo: null, total: 459 });
    expect(sephiroth.claim).toMatchObject({ kind: 'sent', by: 'budget' });
  });

  it('remembers a seller’s numbering across a restart', async () => {
    const first = withBudget('ff7', 5000);
    await first.post('pikachu', { caption: '457- 250' });
    const h = withBudget('ff7', 5000);
    h.dibs.engine.restore(first.dibs.engine.snapshot().items);
    expect((await h.post('cloud', { caption: '458' })).sale).toMatchObject({ itemNo: 458, total: null });
    expect(h.transport.sent).toEqual([]);
  });

  it('reads the caption of a kept photo again, so one an older Dibs mis-priced is put right without a reply', async () => {
    const first = withBudget('ff7', 5000);
    const kept = await first.post('cloud', { caption: '457- 250' });
    // As an older Dibs stored it: the item number taken for the price.
    const old = {
      ...kept,
      claim: null,
      promptState: null,
      sale: { ...kept.sale, itemNo: null, sure: false, total: 457 },
    };
    const h = withBudget('ff7', 5000);
    h.dibs.engine.restore([old]);
    await h.dibs.engine.settled();
    const [restored] = h.dibs.engine.snapshot().items;
    expect(restored!.sale).toMatchObject({ itemNo: 457, total: 250, sure: true });
    expect(restored).toMatchObject({ claim: null, promptState: null });
    expect(h.transport.sent).toEqual([]);
    expect(old.sale.total).toBe(457);
  });

  it('in a numbered photo, claims what fits and asks about the rest', async () => {
    // Cloud (1) is certain at 550. Tifa (2) is only likely, so Dibs replies for Cloud and asks about Tifa.
    const h = withBudget('ff7', 600, {}, 3000);
    const trio = await h.post('trio', { caption: '550/220/650' });
    expect(h.transport.sent).toMatchObject([{ text: 'Sold 1' }]);
    expect(trio.part).toMatchObject({ text: 'Sold 1', amount: 550, numbers: [1], practice: false });
    expect(trio.figures.map((figure) => figure.takenBy)).toEqual(['me', null, null]);
    // That was not the photo's one answer: it is still open, and the card is about what is left.
    expect(trio).toMatchObject({ availability: 'open', claim: null, promptState: 'open', why: 'Dibs already replied “Sold 1” (550). This is for number 2.' });
    expect(prompts(h)).toMatchObject([{ itemId: trio.id, suggestedText: 'Sold 2' }]);
    expect(h.spend.today(false)).toEqual({ total: 550, count: 1 });
    expect(h.audit.all().filter((entry) => entry.type === 'sent-by-itself')).toMatchObject([{ detail: 'Replied "Sold 1" at 550, within your 600. 550 of 3,000 today.' }]);

    // The person answers for the rest, once.
    expect(await h.dibs.userApproves(h.promptFor('trio'))).toMatchObject({ kind: 'sent', text: 'Sold 2', by: 'you' });
    expect(h.item('trio').figures.map((figure) => figure.takenBy)).toEqual(['me', 'me', null]);
    expect(h.transport.sent.map((reply) => reply.text)).toEqual(['Sold 1', 'Sold 2']);
    expect(h.dibs.userAsks(h.item('trio').id)).toMatchObject({ ok: false });

    // With only Cloud asked for, everything wanted fits, and there is nothing left to ask.
    const only = withBudget('ff7', 600);
    series(only, 'ff7').want = 'only';
    series(only, 'ff7').only = ['Cloud Strife'];
    const all = await only.post('trio', { caption: '550/220/650' });
    expect(only.transport.sent).toMatchObject([{ text: 'Sold 1' }]);
    expect(all).toMatchObject({ claim: { kind: 'sent', text: 'Sold 1', by: 'budget' }, part: null, availability: 'claimed-by-me' });
    expect(prompts(only)).toEqual([]);
  });

  it('in practice, the card for the rest leaves out the numbers Dibs would have answered for', async () => {
    const h = withBudget('ff7', 600, { mode: 'practice' });
    const trio = await h.post('trio', { caption: '550/220/650' });
    expect(trio.part).toMatchObject({ text: 'Sold 1', practice: true });
    expect(trio.figures.map((figure) => figure.takenBy)).toEqual([null, null, null]);
    expect(trio.why).toBe('In practice Dibs would have replied “Sold 1” (550) by itself. This is for number 2.');
    expect(prompts(h)).toMatchObject([{ suggestedText: 'Sold 2' }]);
    // Another buyer takes number 3, which nobody wanted. The suggestion still leaves out number 1.
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-trio', text: 'Sold 3' }, h.images);
    expect(prompts(h)).toMatchObject([{ suggestedText: 'Sold 2' }]);
    expect(h.transport.sent).toEqual([]);
  });

  it('never takes a set, and asks instead with the sum', async () => {
    const h = withBudget('zelda', 5000);
    const set = await h.post('set5', { caption: '2000 for all' });
    expect(set).toMatchObject({ promptState: 'open', claim: null });
    expect(set.why).toMatch(/^Sold as a set: 2,000 for 5\. Your prices for the 2 you want add up to 10,000\. A set is always asked\.$/);
    expect(h.transport.sent).toEqual([]);
  });

  it('sends nothing for a figure another buyer took while the photo was being checked', async () => {
    const h = withBudget('ff7', 700);
    post(h, 'cloud', '650');
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-cloud', text: 'sold' }, h.images);
    await h.dibs.engine.settled();
    expect(h.item('cloud')).toMatchObject({ availability: 'claimed-by-other', claim: null, missed: true });
    expect(h.transport.sent).toEqual([]);
    expect(h.audit.all()).toEqual([]);
  });

  it('sends nothing for a photo that finishes checking after listening was switched off', async () => {
    const h = withBudget('ff7', 700);
    post(h, 'cloud', '650');
    await h.dibs.engine.stop();
    await h.dibs.engine.settled();
    expect(h.item('cloud')).toMatchObject({ status: 'match', claim: null });
    expect(h.transport.sent).toEqual([]);
  });

  it('counts against the daily claim limit, and says so instead of opening a card that could not send', async () => {
    const h = withBudget('ff7', 700);
    series(h, 'pokemon').budget = 300;
    h.settings.limits.maxClaimsPerDay = 1;
    await h.post('cloud', { caption: '650' });
    const pikachu = await h.post('pikachu', { caption: '250' });

    expect(h.transport.sent.map((reply) => reply.ref.messageId)).toEqual(['m-cloud']);
    expect(pikachu).toMatchObject({ promptState: null, claim: { kind: 'refused', reason: 'daily-limit' } });
    expect(pikachu.note).toBe('It was within your price, but today’s claim limit is reached, so nothing was sent. The limit is in Settings.');
    // No card: its Send would be refused by the same limit.
    expect(prompts(h)).toEqual([]);
    // Nothing was spent on it.
    expect(h.spend.today(false)).toEqual({ total: 650, count: 1 });
    // Once the limit is raised, the person can still reply from the feed.
    h.settings.limits.maxClaimsPerDay = 5;
    expect(h.dibs.userAsks(pikachu.id)).toEqual({ ok: true });
    expect(await h.dibs.userApproves(h.promptFor('pikachu'))).toMatchObject({ kind: 'sent', by: 'you' });
  });

  it('keeps the day’s claim count between launches, by the person’s own day', async () => {
    const first = withBudget('ff7', 700);
    first.settings.limits.maxClaimsPerDay = 1;
    await first.post('cloud', { caption: '650' });
    expect(first.dibs.claimsToday()).toBe(1);

    const second = harness({ sentTimes: first.sentTimes });
    second.settings.limits.maxClaimsPerDay = 1;
    expect(second.dibs.claimsToday()).toBe(1);
    await second.post('pikachu');
    expect(await second.dibs.userApproves(second.promptFor('pikachu'))).toMatchObject({ kind: 'refused', reason: 'daily-limit' });

    // The next day it starts again.
    const tomorrow = harness({ sentTimes: first.sentTimes, clock: { now: first.clock.now + 24 * 3600_000 } });
    tomorrow.settings.limits.maxClaimsPerDay = 1;
    expect(tomorrow.dibs.claimsToday()).toBe(0);
    await tomorrow.post('pikachu');
    expect(await tomorrow.dibs.userApproves(tomorrow.promptFor('pikachu'))).toMatchObject({ kind: 'sent' });
  });

  it('keeps the gap between two replies, and drops one that is taken during the wait', async () => {
    const h = withBudget('ff7', 800);
    const waits: number[] = [];
    h.onSleep.fn = (ms) => {
      waits.push(ms);
      // Another buyer takes Sephiroth while Dibs is waiting its turn.
      h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-sephiroth', text: 'Sold' }, h.images);
    };
    post(h, 'cloud', '650');
    post(h, 'sephiroth', '700');
    await h.dibs.engine.settled();

    expect(waits).toEqual([2000]);
    expect(h.transport.sent.map((reply) => reply.ref.messageId)).toEqual(['m-cloud']);
    expect(h.item('sephiroth')).toMatchObject({ availability: 'claimed-by-other', missed: true, claim: { kind: 'refused', reason: 'already-claimed' } });
    // It is gone, so there is nothing left to ask, and nothing was spent on it.
    expect(prompts(h)).toEqual([]);
    expect(h.spend.today(false).total).toBe(650);
  });

  it('is decided once: a caption the seller edits afterwards does not set it off', async () => {
    const h = withBudget('ff7', 700);
    await h.post('cloud', { caption: '900' });
    h.transport.step({ atMs: 0, type: 'edited', groupId: BAZAAR, messageId: 'm-cloud', caption: '600' }, h.images);
    await h.dibs.engine.settled();
    expect(h.item('cloud')).toMatchObject({ promptState: 'open', claim: null, sale: { total: 600 } });
    expect(h.transport.sent).toEqual([]);
  });

  it('tells the app each time it replied or tried to, with what the day has come to', async () => {
    const told: string[] = [];
    const h = withBudget('ff7', 700, {}, 1000);
    // The harness has no listener of its own, so one is wired the way the app does it.
    const { createDibs } = await import('../../src/core/compose.ts');
    const dibs = createDibs({
      transport: h.transport,
      vision: h.vision,
      audit: h.audit,
      media: { put: () => '0'.repeat(32) },
      settings: () => h.settings,
      profile: () => h.profile,
      now: () => h.clock.now,
      onBudgetClaim: (item, outcome, cost) => told.push(`${item.ref.messageId} ${outcome.kind} ${cost.amount} ${cost.today}/${cost.limit}`),
      onDayLimit: (item, cost) => told.push(`${item.ref.messageId} limit ${cost.today}/${cost.limit}`),
    });
    await h.dibs.engine.stop();
    void dibs.engine.start();
    post(h, 'cloud', '650');
    await dibs.engine.settled();
    post(h, 'sephiroth', '700');
    await dibs.engine.settled();
    expect(told).toEqual(['m-cloud sent 650 650/1000', 'm-sephiroth limit 650/1000']);
  });
});

describe('a summary of what was sold', () => {
  const SUMMARY = 'Summary of 18th December (Lot 2612/073)';
  const priced = () => {
    const h = harness();
    replying(h.profile, 5000);
    h.profile.interests.find((interest) => interest.id === 'ff7')!.budget = 5000;
    return h;
  };

  it('is never looked at, asked about or replied to, even with a figure Dibs would be certain of and a price that fits', async () => {
    const h = priced();
    const summary = await h.post('cloud', { caption: SUMMARY });

    expect(summary).toMatchObject({ availability: 'not-for-sale', status: 'skip', promptState: null, claim: null, best: null, figures: [], identified: 'A summary of what was sold' });
    expect(summary.why).toContain('summary');
    expect(h.vision.calls).toBe(0);
    expect(h.dibs.engine.snapshot().prompts).toEqual([]);
    expect(h.transport.sent).toEqual([]);
    expect(h.audit.all()).toEqual([]);
    expect(h.spend.today(false)).toEqual({ total: 0, count: 0 });

    // It cannot be replied to by hand either, and what buyers say under it changes nothing.
    expect(h.dibs.userAsks(summary.id)).toEqual({ ok: false, error: 'This is a summary of what was sold, not something for sale.' });
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-1', quotes: 'm-cloud', text: 'Sold' }, h.images);
    expect(h.item('cloud')).toMatchObject({ availability: 'not-for-sale', missed: false });
    expect(h.transport.sent).toEqual([]);
  });

  it('is told from a sale by how the caption opens, so a price with a word beside it is still a sale', async () => {
    const { saysSummary } = await import('../../src/core/listing.ts');
    for (const caption of [SUMMARY, 'summary of 19th December (Lot 2612/077)', 'SUMMARY - lot 12', '*Summary* of today', 'Recap 18 Dec', 'Here is the summary of last night']) {
      expect(saysSummary(caption), caption).toBe(true);
    }
    for (const caption of ['650', '457 - 250', '550/220/650', '2000 for all', 'Cloud 650', 'Rs 250 fixed', '', null, undefined, 'summer set 900']) {
      expect(saysSummary(caption), String(caption)).toBe(false);
    }
  });

  it('is left alone when whoever looked at the photo says it is no offer, but can still be replied to by hand', async () => {
    const h = priced();
    h.vision.learn(h.images.get('cloud')!.bytes, { numbered: false, notForSale: true, figures: [{ series: 'Final Fantasy VII', character: 'Cloud Strife', confidence: 'certain' }] });
    const sheet = await h.post('cloud', { caption: '650' });

    expect(sheet).toMatchObject({ availability: 'open', status: 'skip', promptState: null, claim: null, best: null, figures: [] });
    expect(sheet.why).toBe('Not something for sale. Dibs read this as a summary or a notice, so it did not ask.');
    expect(h.dibs.engine.snapshot().prompts).toEqual([]);
    expect(h.transport.sent).toEqual([]);
    // If that was wrong, the person can still answer it themselves.
    expect(h.dibs.userAsks(sheet.id)).toEqual({ ok: true });
  });

  it('kept in the feed by an older Dibs, which asked about it, is set aside when the app opens', async () => {
    const first = harness();
    const asked = await first.post('cloud', { caption: SUMMARY.replace('Summary', 'Totals') });
    expect(asked).toMatchObject({ status: 'match', promptState: 'open', availability: 'open' });
    const kept = { ...asked, sale: { ...asked.sale, caption: SUMMARY } };

    const h = priced();
    h.dibs.engine.restore([kept]);
    const item = h.dibs.engine.snapshot().items[0]!;
    expect(item).toMatchObject({ availability: 'not-for-sale', status: 'skip', best: null, figures: [], missed: false });
    expect(h.dibs.userAsks(item.id)).toMatchObject({ ok: false });
    expect(h.transport.sent).toEqual([]);
  });
});

describe('a group that is closed, where only admins can post', () => {
  it('refuses the person’s reply before trying it, keeps nothing to send later, and lets them answer once it opens', async () => {
    const h = harness();
    h.transport.closed.add(BAZAAR);
    await h.post('cloud', { caption: '650' });

    expect(await h.dibs.userApproves(h.promptFor('cloud'))).toEqual({ kind: 'refused', at: h.clock.now, reason: 'group-closed' });
    expect(h.transport.sent).toEqual([]);
    expect(h.item('cloud')).toMatchObject({ availability: 'open', note: 'The group is closed, so only admins can post there. Nothing was sent.' });
    expect(h.dibs.claimsToday()).toBe(0);

    // The group opening sends nothing by itself.
    h.transport.closed.delete(BAZAAR);
    h.clock.now += 60_000;
    h.dibs.engine.tick();
    await h.dibs.engine.settled();
    expect(h.transport.sent).toEqual([]);

    // The person can answer it now, once.
    expect(h.dibs.userAsks(h.item('cloud').id)).toEqual({ ok: true });
    expect(await h.dibs.userApproves(h.promptFor('cloud'))).toMatchObject({ kind: 'sent', text: 'Sold' });
    expect(h.transport.sent).toHaveLength(1);
  });

  it('keeps Dibs from replying by itself, spends nothing, and does not stop it for the next group', async () => {
    const h = harness();
    replying(h.profile, 5000);
    h.profile.interests.find((interest) => interest.id === 'ff7')!.budget = 5000;
    h.transport.closed.add(BAZAAR);
    const cloud = await h.post('cloud', { caption: '650' });

    expect(h.transport.sent).toEqual([]);
    expect(cloud).toMatchObject({ availability: 'open', claim: { kind: 'refused', reason: 'group-closed' } });
    expect(cloud.note).toContain('The group is closed');
    expect(h.spend.today(false)).toEqual({ total: 0, count: 0 });
    expect(h.spend.stopped).toBeNull();

    // Opening the group does not send what was held back.
    h.transport.closed.delete(BAZAAR);
    h.clock.now += 60_000;
    h.dibs.engine.tick();
    await h.dibs.engine.settled();
    expect(h.transport.sent).toEqual([]);
  });

  it('is not asked about at all in practice, where nothing is sent anyway', async () => {
    const h = harness({ mode: 'practice' });
    h.transport.closed.add(BAZAAR);
    await h.post('cloud', { caption: '650' });
    expect(await h.dibs.userApproves(h.promptFor('cloud'))).toMatchObject({ kind: 'practice' });
  });
});
