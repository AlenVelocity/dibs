import type { ItemView } from '../core/types.ts';

/** One seller's run of photos in a group, as the feed shows it. */
export interface Lot {
  id: string;
  groupId: string;
  groupName: string;
  /** When its newest photo was posted. */
  latestAt: number;
  /** Newest first. */
  items: ItemView[];
}

/**
 * Groups the feed's photos into lots. `items` come newest first, the way the
 * engine hands them over, and that order is kept: the newest photo leads its
 * lot, and the lot with the newest photo leads the feed. A lot that gets a new
 * photo moves to the top.
 */
export function lotsOf(items: readonly ItemView[]): Lot[] {
  const lots = new Map<string, Lot>();
  for (const item of items) {
    const lot = lots.get(item.lotId);
    if (lot) lot.items.push(item);
    else lots.set(item.lotId, { id: item.lotId, groupId: item.ref.groupId, groupName: item.groupName, latestAt: item.timestamp, items: [item] });
  }
  return [...lots.values()];
}
