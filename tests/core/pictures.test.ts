import { describe, expect, it } from 'vitest';
import { NO_PICTURE_KEPT_MS, PICTURE_KEPT_MS, pictureKey, PictureStore, type PictureIndex } from '../../src/core/pictures.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const text = (picture: Uint8Array | null) => (picture ? new TextDecoder().decode(picture) : null);
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A store over memory, with a stand-in for WhatsApp that answers when told to. */
function harness(options: { index?: PictureIndex; files?: Record<string, string>; ready?: boolean; gapMs?: number; waitMs?: number } = {}) {
  const state = {
    now: 1_000_000,
    ready: options.ready ?? true,
    files: new Map<string, Uint8Array>(Object.entries(options.files ?? {}).map(([key, value]) => [key, bytes(value)])),
    saved: null as PictureIndex | null,
    asked: [] as string[],
    changed: [] as string[],
    answers: new Map<string, Uint8Array | null | Error>(),
  };
  const store = new PictureStore({
    index: options.index ?? {},
    saveIndex: (index) => void (state.saved = index),
    read: (key) => state.files.get(key) ?? null,
    write: (key, picture) => void state.files.set(key, picture),
    remove: (key) => void state.files.delete(key),
    fetch: async (key) => {
      state.asked.push(key);
      const answer = state.answers.has(key) ? state.answers.get(key)! : bytes(`picture ${key}`);
      if (answer instanceof Error) throw answer;
      return answer;
    },
    ready: () => state.ready,
    onChange: (key) => void state.changed.push(key),
    now: () => state.now,
    gapMs: options.gapMs ?? 0,
    // Long by default, so a test that says the connection is back is the only thing that wakes the store.
    waitMs: options.waitMs ?? 60_000,
  });
  /** Lets everything that is waiting be asked for and answered. */
  const settle = async () => {
    for (let round = 0; round < 12; round += 1) await new Promise((resolve) => setTimeout(resolve, 1));
  };
  return { store, state, settle };
}

describe('profile pictures kept on this computer', () => {
  it('names a group’s picture by its id and a person’s by their number', () => {
    expect(pictureKey('group', '1203@g.us')).toBe('g:1203@g.us');
    expect(pictureKey('user', '12165550115')).toBe('u:12165550115');
  });

  it('has nothing the first time, asks once, and has the picture from then on', async () => {
    const { store, state, settle } = harness();
    expect(store.get('u:1')).toBeNull();
    expect(store.get('u:1')).toBeNull();
    await settle();
    expect(state.asked).toEqual(['u:1']);
    expect(state.changed).toEqual(['u:1']);
    expect(text(store.get('u:1'))).toBe('picture u:1');
    expect(text(state.files.get('u:1') ?? null)).toBe('picture u:1');
    expect(state.saved).toEqual({ 'u:1': { at: state.now, has: true } });
    await settle();
    expect(state.asked).toEqual(['u:1']);
  });

  it('asks for nothing until something is shown', async () => {
    const { state, settle } = harness();
    await settle();
    expect(state.asked).toEqual([]);
  });

  it('asks for one at a time, the one wanted last first, with a pause between', async () => {
    const { store, state } = harness({ gapMs: 40 });
    for (const key of ['u:1', 'u:2', 'u:3']) store.get(key);
    await tick();
    // The first was asked for the moment it was wanted. Of the rest, the newest goes next.
    expect(state.asked).toEqual(['u:1']);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(state.asked).toEqual(['u:1', 'u:3']);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(state.asked).toEqual(['u:1', 'u:3', 'u:2']);
  });

  it('remembers that someone has no picture, and tells nobody, since nothing changed', async () => {
    const { store, state, settle } = harness();
    state.answers.set('u:1', null);
    store.get('u:1');
    await settle();
    expect(store.get('u:1')).toBeNull();
    await settle();
    expect(state.asked).toEqual(['u:1']);
    expect(state.changed).toEqual([]);
    expect(state.files.size).toBe(0);
    expect(state.saved).toEqual({ 'u:1': { at: state.now, has: false } });
  });

  it('shows a kept picture straight away after a restart, without asking again', async () => {
    const { store, state, settle } = harness({ index: { 'g:a': { at: 1_000_000 - 1000, has: true } }, files: { 'g:a': 'kept' } });
    expect(text(store.get('g:a'))).toBe('kept');
    await settle();
    expect(state.asked).toEqual([]);
  });

  it('keeps showing an old picture while it checks for a newer one', async () => {
    const { store, state, settle } = harness({ index: { 'g:a': { at: 1_000_000 - PICTURE_KEPT_MS - 1, has: true } }, files: { 'g:a': 'old' } });
    state.answers.set('g:a', bytes('new'));
    expect(text(store.get('g:a'))).toBe('old');
    await settle();
    expect(state.asked).toEqual(['g:a']);
    expect(text(store.get('g:a'))).toBe('new');
    expect(state.changed).toEqual(['g:a']);
  });

  it('asks again about someone without a picture sooner than about someone with one', async () => {
    const at = 1_000_000 - NO_PICTURE_KEPT_MS - 1;
    const { store, state, settle } = harness({ index: { 'u:none': { at, has: false }, 'u:has': { at, has: true } }, files: { 'u:has': 'kept' } });
    store.get('u:none');
    store.get('u:has');
    await settle();
    expect(state.asked).toEqual(['u:none']);
  });

  it('drops a picture its owner took down', async () => {
    const { store, state, settle } = harness({ index: { 'u:1': { at: 1_000_000 - PICTURE_KEPT_MS - 1, has: true } }, files: { 'u:1': 'old' } });
    state.answers.set('u:1', null);
    store.get('u:1');
    await settle();
    expect(store.get('u:1')).toBeNull();
    expect(state.files.has('u:1')).toBe(false);
    expect(state.changed).toEqual(['u:1']);
  });

  it('leaves a picture alone for a minute after WhatsApp could not be asked, then tries again', async () => {
    const { store, state, settle } = harness();
    state.answers.set('u:1', new Error('timed out'));
    store.get('u:1');
    await settle();
    store.get('u:1');
    await settle();
    expect(state.asked).toEqual(['u:1']);
    expect(state.saved).toBeNull();
    state.now += 61_000;
    state.answers.delete('u:1');
    store.get('u:1');
    await settle();
    expect(state.asked).toEqual(['u:1', 'u:1']);
    expect(text(store.get('u:1'))).toBe('picture u:1');
  });

  it('waits while there is no connection and carries on when it is back', async () => {
    const { store, state, settle } = harness({ ready: false });
    store.get('g:a');
    store.get('u:1');
    await settle();
    expect(state.asked).toEqual([]);
    state.ready = true;
    store.resume();
    await settle();
    expect(state.asked).toEqual(['u:1', 'g:a']);
  });

  it('carries on by itself once the connection is back, even if nobody says so', async () => {
    const { store, state, settle } = harness({ ready: false, waitMs: 5 });
    store.get('g:a');
    await settle();
    expect(state.asked).toEqual([]);
    state.ready = true;
    await new Promise((resolve) => setTimeout(resolve, 30));
    await settle();
    expect(state.asked).toEqual(['g:a']);
    expect(text(store.get('g:a'))).toBe('picture g:a');
  });

  it('gives up on the ones scrolled past longest ago when a long list goes by', async () => {
    const { store, state, settle } = harness({ ready: false });
    for (let n = 0; n < 100; n += 1) store.get(`u:${n}`);
    state.ready = true;
    store.resume();
    await new Promise((resolve) => setTimeout(resolve, 400));
    await settle();
    expect(state.asked).toHaveLength(60);
    expect(state.asked[0]).toBe('u:99');
    expect(state.asked).not.toContain('u:0');
    expect(state.asked).toContain('u:40');
  });

  it('refuses something far too big to be a small picture', async () => {
    const { store, state, settle } = harness();
    state.answers.set('u:1', new Uint8Array(600 * 1024));
    store.get('u:1');
    await settle();
    expect(store.get('u:1')).toBeNull();
    expect(state.files.size).toBe(0);
  });

  it('asks for and writes nothing more once stopped', async () => {
    const { store, state, settle } = harness({ ready: false });
    store.get('u:1');
    store.stop();
    state.ready = true;
    store.resume();
    store.get('u:2');
    await settle();
    expect(state.asked).toEqual([]);
    expect(state.files.size).toBe(0);
  });
});
