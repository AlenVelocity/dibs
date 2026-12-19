import { ApprovalGate, ClaimService } from './approval.ts';
import type { BudgetClaim } from './budget.ts';
import { Classifier } from './classifier.ts';
import { Engine, type MediaStore } from './engine.ts';
import { ForwardService } from './forward.ts';
import type { Profile } from './interests.ts';
import type { Settings } from './settings.ts';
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
  /** Dibs replied to a photo without asking, because it was within a budget. Called once the reply has gone, or has not. */
  onBudgetClaim?: (item: ItemView, outcome: ClaimOutcome) => void;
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
  });
  const claims = new ClaimService({
    sender,
    audit: options.audit,
    now,
    sleep: options.sleep,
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

  /** The engine found a figure within budget. The reply goes through the same checks, limits and log as any other. */
  async function claimWithinBudget(item: ItemView, claim: BudgetClaim): Promise<void> {
    const approval = gate.approveWithinBudget(item, claim.text, claim.why);
    const outcome: ClaimOutcome = approval ? await claims.execute(approval) : { kind: 'refused', at: now(), reason: 'no-text' };
    if (outcome.kind === 'refused') engine.noteBudgetRefused(item.id, outcome);
    else engine.noteClaim(item.id, outcome);
    options.onBudgetClaim?.(item, outcome);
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
    userAsks(itemId) {
      return engine.ask(itemId);
    },
  };
}
