import { useEffect, useState, useSyncExternalStore, type RefObject } from 'react';
import { pictureKey } from '../core/pictures.ts';
import type { AppState, DibsApi, PictureOf } from '../shared/api.ts';

declare global {
  interface Window {
    dibs: DibsApi;
  }
}

export const dibs = (): DibsApi => window.dibs;

/** The latest app state, or null until the first one arrives. */
export function useAppState(): AppState | null {
  const [state, setState] = useState<AppState | null>(null);
  useEffect(() => {
    let live = true;
    void dibs()
      .getState()
      .then((first) => live && setState((current) => current ?? first));
    const stop = dibs().onState(setState);
    return () => {
      live = false;
      stop();
    };
  }, []);
  return state;
}

/** Re-renders on an interval, for countdowns and relative times. */
export function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

export const clockTime = (ms: number): string =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/*
 * Profile pictures. A picture is asked for only once its badge is on screen,
 * and looked at again when the main process says that one has arrived.
 */
const pictureVersions = new Map<string, number>();
const pictureWatchers = new Set<() => void>();
let picturesHeard = false;

function watchPictures(onChange: () => void): () => void {
  if (!picturesHeard) {
    picturesHeard = true;
    // One listener for the whole window, however many badges are showing.
    dibs().onPictures((accountId, keys) => {
      for (const key of keys) pictureVersions.set(`${accountId} ${key}`, (pictureVersions.get(`${accountId} ${key}`) ?? 0) + 1);
      for (const watcher of pictureWatchers) watcher();
    });
  }
  pictureWatchers.add(onChange);
  return () => void pictureWatchers.delete(onChange);
}

/** Goes up each time this picture arrives or changes. */
export function usePictureVersion(of: PictureOf | undefined): number {
  const name = of ? `${of.accountId} ${pictureKey(of.kind, of.id)}` : '';
  return useSyncExternalStore(watchPictures, () => pictureVersions.get(name) ?? 0);
}

let seenWatcher: IntersectionObserver | null = null;
const seenTold = new WeakMap<Element, () => void>();

/** True from the first time the element is on screen, or close to it. */
export function useSeen(ref: RefObject<Element | null>, wanted: boolean): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!wanted || seen || !element) return;
    seenWatcher ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) if (entry.isIntersecting) seenTold.get(entry.target)?.();
      },
      { rootMargin: '120px' },
    );
    const watcher = seenWatcher;
    seenTold.set(element, () => setSeen(true));
    watcher.observe(element);
    return () => {
      watcher.unobserve(element);
      seenTold.delete(element);
    };
  }, [ref, wanted, seen]);
  return seen;
}
