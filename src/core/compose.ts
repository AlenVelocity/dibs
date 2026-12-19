import { ApprovalGate, ClaimService, type SentTimes } from './approval.ts';
import { money, type BudgetClaim } from './budget.ts';
import { Classifier } from './classifier.ts';
import { Engine, type MediaStore } from './engine.ts';
import { ForwardService } from './forward.ts';
import type { Profile } from './interests.ts';
import type { Settings } from './settings.ts';
import { SpendLedger } from './spend.ts';
import { splitTransport, type Transport } from './transport.ts';
import type { AuditLog, ClaimOutcome, ForwardOutcome, ItemView, PromptView, Recipient } from './types.ts';
import type { VisionProvider } from './vision/provider.ts';

export interface DibsOptions {
  transport: Transport;
  vision: VisionProvider;
  /**
   * A classifier to share, so several accounts count against one daily limit
   * and a photo seen by two of them is checked once. Made from `vision` if absent.
   */
  classifier?: Classifier;
  media: MediaStore;
  audit: AuditLog;
  settings: () => Settings;
  profile: () => Profile;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  onChange?: () => void;
  onPrompt?: (prompt: PromptView, item: ItemView) => void;
  /**
   * What Dibs has spent by itself today. Shared, so every account counts
   * against the one limit. Made here, and held in memory, if absent.
   */
  spend?: SpendLedger;
  /** Where the times of posted replies are kept, so the day's claim count survives a restart. */
  sentTimes?: SentTimes;
  /**
   * Dibs replied to a photo without asking, because it was within a price the
   * person set. Called once the reply has gone, or has not. `today` is what
   * has gone by itself today, this reply included.
   */
  onBudgetClaim?: (item: ItemView, outcome: ClaimOutcome, spend: { amount: number; today: number; limit: number | null }) => void;
  /** The day's limit kept Dibs from replying by itself, for the first time today. It asks instead. */
  onDayLimit?: (item: ItemView, spend: { today: number; limit: number }) => void;
}

export interface Dibs {
  engine: Engine;
  classifier: Classifier;
  /**
   * The person answered yes on a prompt. The only way anything is sent.
   * `text` is the reply they typed; without it the suggestion is sent as shown.
   */
  userApproves(promptId: string, text?: string): Promise<ClaimOutcome>;
  /** The person answered no. Sends nothing. */
  userDeclines(promptId: string): void;
  /** Replies this account has posted today, counted against the daily claim limit. */
  claimsToday(): number;
  /** The person wants to reply to a photo in the feed. Opens the reply box and sends nothing. */
  userAsks(itemId: string): { ok: true } | { ok: false; error: string };
  /**
   * The person chose a friend to forward a photo to. The only way anything is
   * forwarded. A question still open about that photo is closed as skipped.
   */
  userForwards(itemId: string, people: Recipient[]): Promise<ForwardOutcome[]>;
}

/**
 * Wires the app together. The transport is split here: the engine gets the
 * read half, and the send half goes to ClaimService and ForwardService and
 * nowhere else. A reply goes out for one of two reasons, both wired here: the
 * person pressed Send (userApproves), or the figure was within a budget they
 * set (claimWithinBudget).
 */
export function createDibs(options: DibsOptions): Dibs {
  const { reader, sender } = splitTransport(options.transport);
  const now = options.now ?? Date.now;
  const spend = options.spend ?? new SpendLedger({ now });
  const practising = () => options.settings().mode !== 'live';

  const gate = new ApprovalGate({
    audit: options.audit,
    timeoutMs: () => options.settings().prompt.timeoutSec * 1000,
    now,
  });
  const classifier =
    options.classifier ??
    new Classifier({
      provider: options.vision,
      maxChecksPerDay: () => options.settings().vision.maxChecksPerDay,
      now,
    });
  const engine = new Engine({
    reader,
    classifier,
    gate,
    media: options.media,
    settings: options.settings,
    profile: options.profile,
    now,
    onChange: options.onChange,
    onPrompt: options.onPrompt,
    onWithinBudget: (item, claim) => claimWithinBudget(item, claim),
    budgetRoom: () => {
      const limit = options.profile().dayLimit;
      if (spend.stopped) return null;
      return limit === null ? 0 : spend.left(limit, practising());
    },
    onOverLimit: (item) => {
      const limit = options.profile().dayLimit;
      // Said once a day, however many photos it holds back.
      if (limit === null || practising() || !spend.noteLimit()) return;
      const today = spend.today(false).total;
      options.audit.append({
        at: now(),
        type: 'limit-reached',
        itemId: item.id,
        groupId: item.ref.groupId,
        detail:
          today >= limit
            ? `Today’s ${money(limit)} is used up. Dibs asks before every reply until tomorrow.`
            : `${money(today)} of today’s ${money(limit)} is used. Dibs asks about anything that would go over it.`,
      });
      options.onDayLimit?.(item, { today, limit });
    },
  });
  const claims = new ClaimService({
    sender,
    audit: options.audit,
    now,
    sleep: options.sleep,
    sentTimes: options.sentTimes,
    context: {
      mode: () => options.settings().mode,
      group: (groupId) => options.settings().groups[groupId],
      availability: (ref) => engine.availabilityOf(ref),
      canQuote: (ref) => reader.canQuote(ref),
      limits: () => {
        const { minGapSec, maxClaimsPerDay } = options.settings().limits;
        return { minGapMs: minGapSec * 1000, maxClaimsPerDay };
      },
    },
  });

  const forwards = new ForwardService({
    sender,
    audit: options.audit,
    now,
    context: {
      mode: () => options.settings().mode,
      canForward: (ref) => reader.canQuote(ref),
    },
  });

  /**
   * The engine found a figure within the person's price. The reply goes
   * through the same checks and limits as any other. Its cost is set aside
   * before it is sent, so two photos at once cannot both use the same room in
   * the day's limit, and written down once it has gone.
   */
  async function claimWithinBudget(item: ItemView, claim: BudgetClaim): Promise<void> {
    const hold = spend.hold(claim.amount, practising());
    const approval = gate.approveWithinBudget(item, claim.text, claim.partial);
    const outcome: ClaimOutcome = approval ? await claims.execute(approval) : { kind: 'refused', at: now(), reason: 'no-text' };
    const limit = options.profile().dayLimit;
    const entry = (practice: boolean) => ({ at: outcome.at, amount: claim.amount, practice, itemId: item.id, groupId: item.ref.groupId, text: claim.text });
    const log = (type: 'sent-by-itself' | 'practice-claim' | 'stopped', detail: string) =>
      options.audit.append({ at: now(), type, itemId: item.id, groupId: item.ref.groupId, detail });

    if (outcome.kind === 'sent') {
      spend.settle(hold, entry(false));
      const total = limit === null ? '' : ` ${money(spend.today(false).total)} of ${money(limit)} today.`;
      log('sent-by-itself', `Replied "${outcome.text}" ${claim.log}.${total}`);
      engine.noteClaim(item.id, outcome, claim);
    } else if (outcome.kind === 'practice') {
      spend.settle(hold, entry(true));
      log('practice-claim', `Practice mode: would have replied "${outcome.text}" by itself, ${claim.log}. Nothing was sent.`);
      engine.noteClaim(item.id, outcome, claim);
    } else if (outcome.kind === 'failed') {
      // It may have been posted, so it counts. Dibs stops until the person has looked.
      spend.settle(hold, entry(false));
      spend.stop('failed');
      log('stopped', 'A reply may not have been posted, so Dibs stopped replying by itself. Start it again on What you collect.');
      engine.noteClaim(item.id, outcome);
    } else {
      spend.settle(hold, null);
      engine.noteBudgetRefused(item.id, outcome);
    }
    options.onBudgetClaim?.(item, outcome, { amount: claim.amount, today: spend.today(outcome.kind === 'practice').total, limit });
  }

  return {
    engine,
    classifier,
    async userForwards(itemId, people) {
      const { items, prompts } = engine.snapshot();
      const item = items.find((candidate) => candidate.id === itemId);
      if (!item) return people.map(() => ({ kind: 'refused', at: now(), message: 'That photo is no longer in the feed.' }));
      // One person at a time, in the order they were chosen. Each gets their own answer.
      const outcomes: ForwardOutcome[] = [];
      for (const to of people) {
        const outcome = await forwards.forwardFromUser(item, to);
        outcomes.push(outcome);
        if (outcome.kind === 'forwarded' || outcome.kind === 'practice') {
          engine.noteForward(item.id, { to: outcome.to, phone: to.phone, at: outcome.at, practice: outcome.kind === 'practice' });
        }
      }
      if (outcomes.some((outcome) => outcome.kind === 'forwarded' || outcome.kind === 'practice')) {
        // Passing it on is an answer: the question about it closes without a reply.
        const open = prompts.find((prompt) => prompt.itemId === item.id);
        const declined = open && gate.decline(open.id, 'You forwarded it instead. No reply was posted to the group.');
        if (declined) engine.noteDeclined(declined);
      }
      return outcomes;
    },
    async userApproves(promptId, text) {
      const approved = gate.approveFromUser(promptId, text);
      if (!approved.ok) {
        const outcome: ClaimOutcome = { kind: 'refused', at: now(), reason: approved.reason };
        // An empty or over-long reply leaves the prompt open to be fixed.
        if (approved.itemId && !approved.stillOpen) engine.noteRefused(approved.itemId, outcome);
        return outcome;
      }
      const outcome = await claims.execute(approved.approval);
      engine.noteClaim(approved.approval.itemId, outcome);
      return outcome;
    },
    userDeclines(promptId) {
      const prompt = gate.decline(promptId);
      if (prompt) engine.noteDeclined(prompt);
    },
    claimsToday() {
      return claims.claimsToday();
    },
    userAsks(itemId) {
      return engine.ask(itemId);
    },
  };
}
