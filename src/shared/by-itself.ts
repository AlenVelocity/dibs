import { wouldReply } from '../core/budget.ts';
import type { Profile } from '../core/interests.ts';
import type { ItemView } from '../core/types.ts';
import type { AppState } from './api.ts';

/** True when Dibs answered for this photo, or for some of the figures in it, without asking. */
export const repliedByItself = (item: ItemView): boolean =>
  item.part !== null || ((item.claim?.kind === 'sent' || item.claim?.kind === 'practice') && item.claim.by === 'budget');

/** What Dibs would have replied to by itself across every photo in every account's feed: how many, of how many checked, and what they come to. */
export function rehearse(state: AppState, profile: Profile): { replies: number; photos: number; total: number } {
  let replies = 0;
  let photos = 0;
  let total = 0;
  for (const account of state.accounts) {
    for (const item of account.feed.items) {
      if (item.figures.length === 0) continue;
      photos += 1;
      const claim = wouldReply(item, profile, account.settings.groups[item.ref.groupId]?.claimText ?? 'Sold');
      if (!claim) continue;
      replies += 1;
      total += claim.amount;
    }
  }
  return { replies, photos, total };
}
