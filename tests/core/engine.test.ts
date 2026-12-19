import { describe, expect, it } from 'vitest';
import { DEMO_FIGURES, demoScenario } from '../../src/core/demo.ts';
import { STALE_MS } from '../../src/core/engine.ts';
import { BAZAAR, MARKET, harness } from './helpers.ts';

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
    ff7.scope = 'listed';
    ff7.characters = [{ name: 'Sephiroth', cues: '' }];
    expect((await h.post('cloud')).status).toBe('skip');
    expect((await h.post('sephiroth')).status).toBe('match');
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
  const withBudget = (id: string, budget: number, options: Parameters<typeof harness>[0] = {}): H => {
    const h = harness(options);
    series(h, id).budget = budget;
    return h;
  };
  const prompts = (h: H) => h.dibs.engine.snapshot().prompts;

  it('replies by itself, once, to a certain match at a price within budget', async () => {
    const h = withBudget('ff7', 700);
    const cloud = await h.post('cloud', { caption: '650' });

    expect(h.transport.sent).toEqual([expect.objectContaining({ text: 'Sold', ref: { groupId: BAZAAR, messageId: 'm-cloud', senderId: 'seller-mina' } })]);
    expect(cloud).toMatchObject({ availability: 'claimed-by-me', promptState: 'approved', claim: { kind: 'sent', text: 'Sold', by: 'budget' }, missed: false });
    // There was nothing to ask, and the log says what it did and why.
    expect(prompts(h)).toEqual([]);
    expect(h.audit.all().map((entry) => entry.type)).toEqual(['within-budget', 'sent']);
    expect(h.audit.all()[0]!.detail).toBe('Cloud Strife at 650 (budget 700). Replying "Sold" without asking.');
  });

  it('asks as usual, and says why, when the price is over budget, missing or unclear', async () => {
    const h = withBudget('ff7', 600);
    expect(await h.post('cloud', { caption: '650' })).toMatchObject({ promptState: 'open', note: '650 is over your budget of 600.', claim: null });
    expect(await h.post('sephiroth')).toMatchObject({ promptState: 'open', claim: null });
    expect(h.item('sephiroth').note).toMatch(/price clear/);
    expect(prompts(h)).toHaveLength(2);
    expect(h.transport.sent).toEqual([]);

    // The person can still say yes themselves.
    expect(await h.dibs.userApproves(h.promptFor('cloud'))).toMatchObject({ kind: 'sent', by: 'you' });
  });

  it('asks when it is not certain, however low the price', async () => {
    const h = withBudget('zelda', 5000);
    // The practice Link is a likely match, not a certain one.
    expect(await h.post('link', { caption: '450' })).toMatchObject({ promptState: 'open', claim: null });
    expect(h.item('link').note).toMatch(/not certain/);
    expect(h.transport.sent).toEqual([]);
  });

  it('does nothing without a budget, with budgets paused, or for a series without one', async () => {
    const none = harness();
    expect(await none.post('cloud', { caption: '650' })).toMatchObject({ promptState: 'open', note: null });

    const paused = withBudget('ff7', 700);
    paused.profile.budgetsOn = false;
    expect(await paused.post('cloud', { caption: '650' })).toMatchObject({ promptState: 'open', note: null });

    const other = withBudget('ff7', 700);
    expect(await other.post('pikachu', { caption: '250' })).toMatchObject({ promptState: 'open', note: null });
    for (const h of [none, paused, other]) expect(h.transport.sent).toEqual([]);
  });

  it('goes by the budgets as they are when the photo has been checked, not when it arrived', async () => {
    const h = withBudget('ff7', 700);
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'm-cloud', senderId: 'seller-mina', image: 'cloud', caption: '650' }, h.images);
    // Paused while the photo was still being looked at.
    h.profile.budgetsOn = false;
    await h.dibs.engine.settled();
    expect(h.item('cloud')).toMatchObject({ promptState: 'open', claim: null });
    expect(h.transport.sent).toEqual([]);
  });

  it('holds every character in the series to the one budget', async () => {
    const h = withBudget('ff7', 650);
    expect((await h.post('cloud', { caption: '650' })).claim).toMatchObject({ kind: 'sent', by: 'budget' });
    expect(await h.post('sephiroth', { caption: '700' })).toMatchObject({ promptState: 'open', note: '700 is over your budget of 650.' });
    expect(h.transport.sent).toHaveLength(1);
  });

  it('in practice mode records what it would have replied and sends nothing', async () => {
    const h = withBudget('ff7', 700, { mode: 'practice' });
    expect((await h.post('cloud', { caption: '650' })).claim).toMatchObject({ kind: 'practice', text: 'Sold', by: 'budget' });
    expect(h.transport.sent).toEqual([]);
    expect(h.audit.all().map((entry) => entry.type)).toEqual(['within-budget', 'practice-claim']);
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

  it('claims by number in a numbered photo, and asks about all of it if any wanted figure falls outside', async () => {
    // Cloud (1) is certain at 550. Tifa (2) is only likely, so one reply could not cover both.
    const mixed = withBudget('ff7', 600);
    const both = await mixed.post('trio', { caption: '550/220/650' });
    expect(both).toMatchObject({ promptState: 'open', claim: null });
    expect(both.note).toMatch(/Not everything/);
    expect(prompts(mixed)).toMatchObject([{ suggestedText: 'Sold 1 2' }]);
    expect(mixed.transport.sent).toEqual([]);

    // With only Cloud on the list, everything wanted is within budget.
    const h = withBudget('ff7', 600);
    series(h, 'ff7').scope = 'listed';
    series(h, 'ff7').characters = [{ name: 'Cloud Strife', cues: '' }];
    const trio = await h.post('trio', { caption: '550/220/650' });
    expect(h.transport.sent).toMatchObject([{ text: 'Sold 1' }]);
    expect(trio.claim).toMatchObject({ kind: 'sent', text: 'Sold 1', by: 'budget' });
    expect(trio.figures.map((figure) => figure.takenBy)).toEqual(['me', null, null]);
    expect(prompts(h)).toEqual([]);
  });

  it('never takes a set, and asks instead', async () => {
    const h = withBudget('zelda', 5000);
    const set = await h.post('set5', { caption: '2000 for all' });
    expect(set).toMatchObject({ promptState: 'open', claim: null });
    expect(set.note).toMatch(/set/);
    expect(h.transport.sent).toEqual([]);
  });

  it('sends nothing for a figure another buyer took while the photo was being checked', async () => {
    const h = withBudget('ff7', 700);
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'm-cloud', senderId: 'seller-mina', image: 'cloud', caption: '650' }, h.images);
    h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-cloud', text: 'sold' }, h.images);
    await h.dibs.engine.settled();
    expect(h.item('cloud')).toMatchObject({ availability: 'claimed-by-other', claim: null, missed: true });
    expect(h.transport.sent).toEqual([]);
    expect(h.audit.all()).toEqual([]);
  });

  it('sends nothing for a photo that finishes checking after listening was switched off', async () => {
    const h = withBudget('ff7', 700);
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'm-cloud', senderId: 'seller-mina', image: 'cloud', caption: '650' }, h.images);
    await h.dibs.engine.stop();
    await h.dibs.engine.settled();
    expect(h.item('cloud')).toMatchObject({ status: 'match', claim: null });
    expect(h.transport.sent).toEqual([]);
  });

  it('counts against the daily limit, and asks instead of staying silent once it is reached', async () => {
    const h = withBudget('ff7', 700);
    series(h, 'pokemon').budget = 300;
    h.settings.limits.maxClaimsPerDay = 1;
    await h.post('cloud', { caption: '650' });
    const pikachu = await h.post('pikachu', { caption: '250' });

    expect(h.transport.sent.map((reply) => reply.ref.messageId)).toEqual(['m-cloud']);
    expect(pikachu).toMatchObject({ promptState: 'open', claim: { kind: 'refused', reason: 'daily-limit' } });
    expect(pikachu.note).toBe('It was within your budget, but Dibs did not reply. You have reached your claim limit for today.');
    expect(prompts(h)).toMatchObject([{ itemId: pikachu.id, asked: false }]);
  });

  it('keeps the gap between two replies, and drops one that is taken during the wait', async () => {
    const h = withBudget('ff7', 800);
    const waits: number[] = [];
    h.onSleep.fn = (ms) => {
      waits.push(ms);
      // Another buyer takes Sephiroth while Dibs is waiting its turn.
      h.transport.step({ atMs: 0, type: 'reply', groupId: BAZAAR, senderId: 'buyer-dev', quotes: 'm-sephiroth', text: 'Sold' }, h.images);
    };
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'm-cloud', senderId: 'seller-mina', image: 'cloud', caption: '650' }, h.images);
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'm-sephiroth', senderId: 'seller-mina', image: 'sephiroth', caption: '700' }, h.images);
    await h.dibs.engine.settled();

    expect(waits).toEqual([2000]);
    expect(h.transport.sent.map((reply) => reply.ref.messageId)).toEqual(['m-cloud']);
    expect(h.item('sephiroth')).toMatchObject({ availability: 'claimed-by-other', missed: true, claim: { kind: 'refused', reason: 'already-claimed' } });
    // It is gone, so there is nothing left to ask.
    expect(prompts(h)).toEqual([]);
  });

  it('is decided once: a caption the seller edits afterwards does not set it off', async () => {
    const h = withBudget('ff7', 700);
    await h.post('cloud', { caption: '900' });
    h.transport.step({ atMs: 0, type: 'edited', groupId: BAZAAR, messageId: 'm-cloud', caption: '600' }, h.images);
    await h.dibs.engine.settled();
    expect(h.item('cloud')).toMatchObject({ promptState: 'open', claim: null, sale: { total: 600 } });
    expect(h.transport.sent).toEqual([]);
  });

  it('tells the app each time it replied or tried to', async () => {
    const told: string[] = [];
    const h = withBudget('ff7', 700);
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
      onBudgetClaim: (item, outcome) => told.push(`${item.ref.messageId} ${outcome.kind}`),
    });
    await h.dibs.engine.stop();
    void dibs.engine.start();
    h.transport.step({ atMs: 0, type: 'item', groupId: BAZAAR, messageId: 'm-cloud', senderId: 'seller-mina', image: 'cloud', caption: '650' }, h.images);
    await dibs.engine.settled();
    expect(told).toEqual(['m-cloud sent']);
  });
});
