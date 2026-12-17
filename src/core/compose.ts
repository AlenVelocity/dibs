import { ApprovalGate, ClaimService } from './approval.ts';
import { Classifier } from './classifier.ts';
import { Engine, type MediaStore } from './engine.ts';
import type { Profile } from './interests.ts';
import type { Settings } from './settings.ts';
import { splitTransport, type Transport } from './transport.ts';
import type { AuditLog, ClaimOutcome, ItemView, PromptView } from './types.ts';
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
}

/**
 * Wires the app together. The transport is split here: the engine gets the
 * read half, and the send half goes to ClaimService and nowhere else.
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

  return {
    engine,
    classifier,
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
