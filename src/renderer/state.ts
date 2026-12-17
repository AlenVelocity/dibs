import { useEffect, useState } from 'react';
import type { AppState, DibsApi } from '../shared/api.ts';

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
