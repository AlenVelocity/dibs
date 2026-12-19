/** The time alone: 21:02. */
export const clock = (ms: number): string => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const startOfDay = (ms: number): number => new Date(ms).setHours(0, 0, 0, 0);

/**
 * When something was posted. Today it is the time alone; the feed is kept
 * between launches, so anything older says which day as well.
 */
export function dayTime(ms: number, now: number = Date.now()): string {
  const daysAgo = Math.round((startOfDay(now) - startOfDay(ms)) / 86_400_000);
  if (daysAgo <= 0) return clock(ms);
  if (daysAgo === 1) return `Yesterday, ${clock(ms)}`;
  return `${new Date(ms).toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${clock(ms)}`;
}
