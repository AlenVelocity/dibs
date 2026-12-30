import type { ApprovalGate } from './approval.ts';
import { money, withinBudget, type BudgetClaim } from './budget.ts';
import type { Classifier } from './classifier.ts';
import { decide } from './decide.ts';
import { enabledInterests, hasBudgets, repliesByItself, type Profile } from './interests.ts';
import { claimedNumbers, isAvailable, parseSale, priceAt, saysSummary, suggestClaim, wantedFigures } from './listing.ts';
import { isClaimText, type Settings } from './settings.ts';
import type { TransportReader } from './transport.ts';
import {
  refKey,
  REFUSAL_TEXT,
  type Availability,
  type Buyer,
  type ClaimOutcome,
  type ConnectionState,
  type ItemImage,
  type ItemView,
  type MessageRef,
  type PromptView,
  type TransportEvent,
  type ForwardNote,
} from './types.ts';
import { describeVerdict, type VisionVerdict } from './vision/provider.ts';

/** Messages older than this when they arrive are history, not a live sale. */
export const STALE_MS = 60_000;
export const CLOSED_UNANSWERED = 'Dibs was closed before you answered.';
export const CLOSED_UNCHECKED = 'Dibs was closed before this photo was checked.';
const MAX_ITEMS = 600;
const MAX_FIGURES = 40;

/** What a summary is called in the feed, and why Dibs left it alone. */
const SUMMARY = 'A summary of what was sold';
const SUMMARY_WHY = 'The caption says this is a summary, not something for sale. Dibs never asks about one or replies to it.';
const NOT_AN_OFFER_WHY = 'Not something for sale. Dibs read this as a summary or a notice, so it did not ask.';

/** A sender as a buyer worth keeping: a name of sensible length and a plain number. Null when neither is known. */
function buyerOf(who: Buyer | undefined): Buyer | null {
  const name = who?.name?.trim().slice(0, 80) || null;
  const phone = who?.phone && /^\d{8,15}$/.test(who.phone) ? who.phone : null;
  return name || phone ? { name, phone } : null;
}

/**
 * Makes a verdict safe to claim by: every figure needs its own positive
 * number. If the model's numbers cannot be trusted they are replaced by the
 * order the figures were listed in.
 */
function tidy(verdict: VisionVerdict): VisionVerdict {
  const figures = verdict.figures.slice(0, MAX_FIGURES);
  const numbers = figures.map((figure) => figure.number);
  const usable = numbers.every((n) => Number.isInteger(n) && n > 0) && new Set(numbers).size === numbers.length;
  if (!usable) return { ...verdict, numbered: false, figures: figures.map((figure, index) => ({ ...figure, number: index + 1 })) };
  return { ...verdict, figures: [...figures].sort((a, b) => a.number - b.number) };
}

export interface MediaStore {
  /** Keeps the image and returns an id the UI can load it by. */
  put(image: ItemImage): string;
}

export interface EngineOptions {
  reader: TransportReader;
  classifier: Classifier;
  gate: ApprovalGate;
  media: MediaStore;
  settings: () => Settings;
  profile: () => Profile;
  now?: () => number;
  onChange?: () => void;
  onPrompt?: (prompt: PromptView, item: ItemView) => void;
  /**
   * A figure is within a budget the person set, so the reply can go without
   * asking. The engine cannot send: whoever is given this does. Without it,
   * budgets do nothing and everything is asked about.
   */
  onWithinBudget?: (item: ItemView, claim: BudgetClaim) => Promise<void>;
  /**
   * What is left of the day's limit for replies Dibs sends by itself. Null
   * while it has stopped itself or the person paused it. Without this there
   * is no limit to hold a reply against.
   */
  budgetRoom?: () => number | null;
  /** The day's limit was the only thing that kept Dibs from replying to this photo by itself. */
  onOverLimit?: (item: ItemView) => void;
}

export interface EngineSnapshot {
  connection: ConnectionState;
  /** Newest first. */
  items: ItemView[];
  prompts: PromptView[];
  ignored: { history: number; unwatched: number };
}

/**
 * Watches the groups, works out which posted figures are wanted, and opens
 * prompts for them. It holds the read half of the transport only: it has no
 * way to post anything.
 */
export class Engine {
  private readonly options: EngineOptions;
  private readonly now: () => number;
  private readonly items = new Map<string, ItemView>();
  /** Items whose reply the person opened themselves. Those stay open whatever is on their list. */
  private readonly asked = new Set<string>();
  private readonly lastInLot = new Map<string, { lotId: string; at: number }>();
  private readonly ignored = { history: 0, unwatched: 0 };
  private connection: ConnectionState = 'idle';
  private unsubscribe: (() => void) | null = null;
  private readonly pending = new Set<Promise<void>>();
  /** Claims for numbered figures that arrived before the photo was checked. */
  private readonly early = new Map<string, { numbers: number[]; by: 'me' | 'other'; who: Buyer | null }[]>();
  /** The item number each seller last typed, for the ones who number their items. */
  private readonly lastItemNo = new Map<string, number>();
  /** For each photo, the seller's item number before it. A caption is read against that every time. */
  private readonly numberedAfter = new Map<string, number | null>();

  constructor(options: EngineOptions) {
    this.options = options;
    this.now = options.now ?? Date.now;
  }

  async start(): Promise<void> {
    this.unsubscribe = this.options.reader.subscribe((event) => this.handle(event));
    await this.options.reader.start();
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    await this.options.reader.stop();
    this.connection = 'closed';
    this.changed();
  }

  /** True between start and stop. Nothing new is asked while this is false. */
  get listening(): boolean {
    return this.unsubscribe !== null;
  }

  /**
   * Opens a reply for a photo the person picked in the feed: one they skipped,
   * one that timed out, or one Dibs never asked about. Opening it sends nothing;
   * the reply still goes through the same box and the same Send.
   */
  ask(itemId: string): { ok: true } | { ok: false; error: string } {
    const item = this.items.get(itemId);
    if (!item) return { ok: false, error: 'That photo is no longer in the feed.' };
    if (item.promptState === 'open') return { ok: true };
    if (!this.listening) return { ok: false, error: 'Switch listening on to reply.' };
    if (item.claim?.kind === 'sent' || item.claim?.kind === 'practice' || item.availability === 'claimed-by-me') {
      return { ok: false, error: 'You already replied to this one.' };
    }
    if (item.claim?.kind === 'failed') return { ok: false, error: 'Your earlier reply may have been posted. Check the group.' };
    if (item.availability === 'removed') return { ok: false, error: 'The seller removed this photo.' };
    if (item.availability === 'not-for-sale') return { ok: false, error: 'This is a summary of what was sold, not something for sale.' };
    if (item.availability !== 'open') return { ok: false, error: 'Someone else already claimed it.' };
    const group = this.options.settings().groups[item.ref.groupId];
    if (!group?.watching) return { ok: false, error: 'This group is switched off.' };
    this.options.gate.openPrompt(item, this.suggestion(item, group.claimText), true);
    this.asked.add(item.id);
    item.promptState = 'open';
    this.changed();
    return { ok: true };
  }

  /** Closes every open prompt and keeps the feed. For when listening is switched off. */
  closePrompts(why: string): void {
    for (const item of this.items.values()) {
      if (item.promptState === 'open' && this.options.gate.withdraw(item.id, why)) {
        item.promptState = 'withdrawn';
        item.note = why;
      }
    }
    this.changed();
  }

  /** Resolves once every photo received so far has been checked, and any reply within budget has gone. For tests. */
  async settled(): Promise<void> {
    while (this.pending.size > 0) await Promise.all([...this.pending]);
  }

  snapshot(): EngineSnapshot {
    return {
      connection: this.connection,
      // Newest first. Photos posted in the same second stay in the order they arrived, last one first.
      items: [...this.items.values()].reverse().sort((a, b) => b.timestamp - a.timestamp),
      prompts: this.options.gate.openPrompts(),
      ignored: { ...this.ignored },
    };
  }

  /**
   * Puts back the feed kept from the last time the app ran, before anything
   * new arrives. Nothing in it is asked about again: a question left open is
   * closed, and a photo that was still being checked stays unchecked. A seller
   * who is still posting carries on in the lot they were in.
   */
  restore(saved: readonly ItemView[]): void {
    // Oldest first, so the order photos arrived in is the order they are held in.
    const oldestFirst = [...saved].reverse().sort((a, b) => a.timestamp - b.timestamp);
    for (const kept of oldestFirst) {
      if (this.items.has(kept.id)) continue;
      const item: ItemView = { ...kept, figures: kept.figures.map((figure) => ({ ...figure })), earlier: true };
      if (item.promptState === 'open') {
        item.promptState = 'withdrawn';
        item.note = CLOSED_UNANSWERED;
      }
      if (item.status === 'checking') {
        item.status = 'unchecked';
        item.note = CLOSED_UNCHECKED;
      }
      // A summary kept by an older Dibs, which took it for a sale, is set aside now.
      if (item.availability === 'open' && !item.claim && saysSummary(item.sale.caption)) this.setAside(item);
      this.items.set(item.id, item);
      const seller = `${item.ref.groupId}|${item.ref.senderId}`;
      // The caption is read again, so a photo kept by an older Dibs, which took the seller's
      // item number for the price, shows the right price. Nothing is replied to from here.
      const after = this.lastItemNo.get(seller) ?? null;
      this.numberedAfter.set(item.id, after);
      item.sale = parseSale(item.sale.caption, Math.max(1, item.figures.length), item.sale.mode === 'unclear' ? undefined : item.sale.mode, { after });
      for (const [index, figure] of item.figures.entries()) figure.price = priceAt(item.sale, index);
      if (item.sale.itemNo !== null) this.lastItemNo.set(seller, item.sale.itemNo);
      const last = this.lastInLot.get(seller);
      if (!last || item.timestamp >= last.at) this.lastInLot.set(seller, { lotId: item.lotId, at: item.timestamp });
    }
    this.trim();
    this.changed();
  }

  availabilityOf(ref: MessageRef): Availability | 'unknown' {
    return this.items.get(refKey(ref))?.availability ?? 'unknown';
  }

  clear(): void {
    for (const item of this.items.values()) this.options.gate.withdraw(item.id, 'The feed was cleared.');
    this.items.clear();
    this.early.clear();
    this.lastInLot.clear();
    this.lastItemNo.clear();
    this.numberedAfter.clear();
    this.changed();
  }

  /** Closes prompts that have timed out. Call about once a second. */
  tick(): void {
    const expired = this.options.gate.sweep();
    for (const prompt of expired) this.setPromptState(prompt.itemId, 'expired');
    if (expired.length > 0) this.changed();
  }

  /**
   * A reply within the person's price was not posted after all. Nothing is
   * passed over in silence: the photo says why. A card is opened only when
   * its Send could work. One that the same limit would refuse is not.
   */
  noteBudgetRefused(itemId: string, outcome: Extract<ClaimOutcome, { kind: 'refused' }>): void {
    const item = this.items.get(itemId);
    if (!item) return;
    item.claim = outcome;
    item.promptState = null;
    item.note =
      outcome.reason === 'daily-limit'
        ? 'It was within your price, but today’s claim limit is reached, so nothing was sent. The limit is in Settings.'
        : `It was within your price, but Dibs did not reply. ${REFUSAL_TEXT[outcome.reason]}`;
    const fixable = outcome.reason === 'no-text' || outcome.reason === 'text-too-long';
    const group = this.options.settings().groups[item.ref.groupId];
    if (fixable && this.listening && item.availability === 'open' && group?.watching) this.openPrompt(item, group.claimText);
    this.changed();
  }

  /** The photo went to a friend, or would have in practice. */
  noteForward(itemId: string, forward: ForwardNote): void {
    const item = this.items.get(itemId);
    if (!item) return;
    item.forwards = [...item.forwards, forward];
    this.changed();
  }

  noteDeclined(prompt: PromptView): void {
    this.setPromptState(prompt.itemId, 'declined');
    this.changed();
  }

  noteRefused(itemId: string, outcome: ClaimOutcome): void {
    const item = this.items.get(itemId);
    if (!item) return;
    item.claim = outcome;
    item.promptState = outcome.kind === 'refused' && outcome.reason === 'prompt-expired' ? 'expired' : 'approved';
    this.changed();
  }

  /**
   * A reply went, or would have in practice, or may not have. `part` is given
   * when Dibs replied by itself for some of the figures in a numbered photo:
   * that is not the photo's one answer, and the person is asked about the rest.
   */
  noteClaim(itemId: string, outcome: ClaimOutcome, part?: BudgetClaim): void {
    const item = this.items.get(itemId);
    if (!item) return;
    if (part?.partial && part.numbers && (outcome.kind === 'sent' || outcome.kind === 'practice')) {
      this.notePart(item, outcome, part.numbers, part.amount);
      return;
    }
    item.claim = outcome;
    item.promptState = 'approved';
    if (outcome.kind === 'sent') {
      const claimed = claimedNumbers(outcome.text);
      for (const figure of item.figures) {
        if (isAvailable(figure) && (claimed.all || claimed.numbers.includes(figure.number))) figure.takenBy = 'me';
      }
      item.availability = 'claimed-by-me';
    }
    if (outcome.kind === 'refused') item.note = REFUSAL_TEXT[outcome.reason];
    if (outcome.kind === 'failed') item.note = 'The reply may not have been posted. Check the group before trying anything else.';
    this.changed();
  }

  private notePart(item: ItemView, outcome: Extract<ClaimOutcome, { kind: 'sent' | 'practice' }>, numbers: number[], amount: number): void {
    const practice = outcome.kind === 'practice';
    item.part = { text: outcome.text, amount, numbers, at: outcome.at, practice };
    if (!practice) {
      this.take(item, numbers, 'me');
      if (!item.figures.some(isAvailable)) item.availability = 'claimed-by-me';
    }
    const left = wantedFigures(item.figures)
      .map((figure) => figure.number)
      .filter((number) => !numbers.includes(number));
    const group = this.options.settings().groups[item.ref.groupId];
    if (left.length > 0 && this.listening && item.availability === 'open' && group?.watching) {
      const replied = practice ? `In practice Dibs would have replied “${outcome.text}” (${money(amount)}) by itself.` : `Dibs already replied “${outcome.text}” (${money(amount)}).`;
      item.why = `${replied} This is for ${left.length === 1 ? 'number' : 'numbers'} ${left.join(' and ')}.`;
      this.openPrompt(item, group.claimText);
    }
    this.noteLoss(item);
    this.changed();
  }

  private handle(event: TransportEvent): void {
    switch (event.type) {
      case 'connection':
        this.connection = event.state;
        this.changed();
        return;
      case 'item':
        this.onItem(event);
        return;
      case 'reply':
        this.onReply(event);
        return;
      case 'revoked':
        this.markGone(refKey(event), 'removed', 'The seller removed this item.');
        return;
      case 'edited': {
        const group = this.options.settings().groups[event.groupId];
        if (!group?.watching) return;
        if (isClaimText(event.caption, group)) {
          this.markGone(refKey(event), 'claimed-by-other', 'The seller marked it as sold.');
        } else {
          this.reprice(refKey(event), event.caption, group.claimText);
        }
        return;
      }
    }
  }

  private onItem(event: Extract<TransportEvent, { type: 'item' }>): void {
    const settings = this.options.settings();
    const group = settings.groups[event.ref.groupId];
    if (!group?.watching) {
      this.ignored.unwatched += 1;
      return;
    }
    if (group.sellerIds.length > 0 && !group.sellerIds.includes(event.ref.senderId)) return;
    if (!event.live || this.now() - event.timestamp > STALE_MS) {
      // Old messages are never checked or prompted: the sale is long over.
      this.ignored.history += 1;
      return;
    }
    const id = refKey(event.ref);
    if (this.items.has(id)) return;

    const seller = `${event.ref.groupId}|${event.ref.senderId}`;
    const after = this.lastItemNo.get(seller) ?? null;
    this.numberedAfter.set(id, after);
    const sale = parseSale(event.caption, 1, undefined, { after });
    if (sale.itemNo !== null) this.lastItemNo.set(seller, sale.itemNo);

    const item: ItemView = {
      id,
      ref: { ...event.ref },
      groupName: group.name,
      lotId: this.lotFor(event.ref, event.timestamp, settings.lotGapMin * 60_000),
      timestamp: event.timestamp,
      imageId: this.options.media.put(event.image),
      status: 'checking',
      identified: null,
      figures: [],
      numbered: false,
      sale,
      best: null,
      note: null,
      why: null,
      part: null,
      availability: 'open',
      buyer: null,
      missed: false,
      promptState: null,
      claim: null,
      forwards: [],
      earlier: false,
    };
    // The seller's summary of a sale is not an offer. It is kept in the feed and never looked at, asked about or replied to.
    if (saysSummary(event.caption)) this.setAside(item);
    this.items.set(id, item);
    this.trim();
    this.changed();
    if (item.availability === 'not-for-sale') return;

    const work = this.check(item, event.image).finally(() => this.pending.delete(work));
    this.pending.add(work);
  }

  private async check(item: ItemView, image: ItemImage): Promise<void> {
    const profile = this.options.profile();
    if (enabledInterests(profile).length === 0) {
      item.status = 'unchecked';
      item.note = 'Add something you collect and new items will be checked.';
      this.changed();
      return;
    }

    const result = await this.options.classifier.classify(image, profile, item.sale.caption);
    if (!this.items.has(item.id)) return;

    if (result.status === 'over-limit') {
      item.status = 'unchecked';
      item.note = 'Today’s check limit was reached, so this one was not looked at.';
    } else if (result.status === 'error') {
      item.status = 'error';
      item.note = `Could not check this photo: ${result.message}`;
    } else {
      const verdict = tidy(result.verdict);
      if (!verdict.forSale) {
        // Whoever looked at the photo says it is no offer. It is not asked about; it can still be replied to by hand, in case that was wrong.
        item.status = 'skip';
        const seen = describeVerdict(verdict);
        item.identified = seen === 'unclear' ? 'A summary or a notice' : seen;
        item.why = NOT_AN_OFFER_WHY;
        this.early.delete(item.id);
        this.changed();
        return;
      }
      const decision = decide(verdict, profile);
      item.status = decision.outcome;
      item.best = decision.best;
      item.identified = describeVerdict(verdict);
      item.numbered = verdict.numbered;
      item.sale = parseSale(item.sale.caption, verdict.figures.length, verdict.sale, this.captionContext(item.id));
      item.figures = verdict.figures.map((figure, index) => ({
        number: figure.number,
        crossedOut: figure.crossedOut,
        takenBy: null,
        buyer: null,
        identified: figure.identified,
        outcome: decision.figures[index]!.outcome,
        best: decision.figures[index]!.best,
        price: priceAt(item.sale, index),
        rule: decision.figures[index]!.rule,
      }));
      // When a rule of the person's own kept Dibs from asking, the photo says which.
      if (decision.outcome !== 'match') item.why = item.figures.find((figure) => figure.rule && !figure.crossedOut)?.rule ?? null;
      if (decision.outcome !== 'match' && item.figures.some((figure) => figure.crossedOut && figure.outcome === 'match')) {
        item.note = 'The one you would want is already crossed out in this photo.';
      }

      // The item, or figures in it, may have been claimed while the photo was being checked.
      if (item.availability !== 'open') this.takeAll(item);
      for (const claim of this.early.get(item.id) ?? []) this.take(item, claim.numbers, claim.by, claim.who);
      this.early.delete(item.id);
      if (item.availability === 'open' && item.figures.length > 0 && !item.figures.some(isAvailable)) {
        item.availability = item.figures.some((figure) => figure.takenBy === 'other') ? 'claimed-by-other' : 'claimed-by-me';
      }

      const group = this.options.settings().groups[item.ref.groupId];
      // A photo that finishes checking after listening was switched off does not ask, and is not replied to.
      if (this.listening && item.availability === 'open' && wantedFigures(item.figures).length > 0 && group?.watching) {
        // A price is looked at once, here. A caption the seller edits later only changes what is asked.
        // The list is read again, so a price changed or switched off while the photo was being checked counts.
        const claim = this.options.onWithinBudget ? this.budgetClaim(item, group.claimText) : null;
        if (claim) {
          item.why = claim.why;
          // The price is the answer for these figures, so there is no question about them. Whoever holds the send half replies.
          if (!claim.partial) item.promptState = 'approved';
          const reply = this.options.onWithinBudget!(item, claim)
            .catch(() => undefined)
            .finally(() => this.pending.delete(reply));
          this.pending.add(reply);
        } else {
          this.openPrompt(item, group.claimText);
        }
      }
      this.noteLoss(item);
    }
    this.changed();
  }

  private onReply(event: Extract<TransportEvent, { type: 'reply' }>): void {
    if (!event.quotedMessageId) return;
    const group = this.options.settings().groups[event.groupId];
    if (!group?.watching || !isClaimText(event.text, group)) return;
    const id = refKey({ groupId: event.groupId, messageId: event.quotedMessageId });
    const item = this.items.get(id);
    if (!item) return;

    const by = event.fromMe ? 'me' : 'other';
    // Who it went to, when that was someone else and WhatsApp said who.
    const who = by === 'other' ? buyerOf(event.who) : null;
    const claim = claimedNumbers(event.text);
    const checking = item.status === 'checking';
    // "Sold 2" takes one figure out of a photo of several, unless they sell as a set.
    if (!claim.all && item.sale.mode !== 'set' && (item.figures.length > 1 || checking)) {
      if (checking) {
        this.early.set(id, [...(this.early.get(id) ?? []), { numbers: claim.numbers, by, who }]);
        return;
      }
      if (item.availability !== 'open') return;
      if (!this.take(item, claim.numbers, by, who)) return;
      if (!item.figures.some(isAvailable)) {
        item.availability = item.figures.some((figure) => figure.takenBy === 'other') ? 'claimed-by-other' : 'claimed-by-me';
      }
      this.afterTake(item, group.claimText, by);
      return;
    }
    if (by === 'me') this.markGone(id, 'claimed-by-me', 'You claimed it from another device.');
    else this.markGone(id, 'claimed-by-other', who?.name ? `${who.name} claimed it first.` : 'Someone else claimed it first.', who);
  }

  /**
   * The reply Dibs may post by itself for this photo, if any. Otherwise the
   * photo is asked about, and `item.why` says what stopped it: the price, how
   * sure Dibs is, the day's limit, or that replying by itself is off.
   */
  private budgetClaim(item: ItemView, claimWord: string): BudgetClaim | null {
    const profile = this.options.profile();
    if (!hasBudgets(profile)) return null;
    const room = this.options.budgetRoom ? this.options.budgetRoom() : Infinity;
    if (repliesByItself(profile) && room !== null) {
      const decision = withinBudget(item, profile, claimWord, { room });
      if (decision.overLimit) this.options.onOverLimit?.(item);
      if (!decision.claim) item.why = decision.why;
      return decision.claim;
    }
    // Not replying by itself now. The card still says what it would have done.
    const would = withinBudget(item, profile, claimWord, { room: Infinity, rehearse: true });
    if (!would.claim) item.why = would.why;
    else if (repliesByItself(profile)) item.why = `${would.claim.within} Replying by itself is stopped, so Dibs is asking.`;
    else item.why = `${would.claim.within} Dibs would have replied by itself.`;
    return null;
  }

  /** What Dibs would reply for this photo now, leaving out numbers it has answered for already. */
  private suggestion(item: ItemView, claimWord: string): string {
    return suggestClaim(item.figures, item.sale, claimWord, item.part?.numbers);
  }

  /** Asks about a photo: opens the question and lets the app know, so the card comes up. */
  private openPrompt(item: ItemView, claimWord: string): void {
    const prompt = this.options.gate.openPrompt(item, this.suggestion(item, claimWord));
    item.promptState = 'open';
    this.options.onPrompt?.(prompt, item);
  }

  private captionContext(itemId: string): { after: number | null } {
    return { after: this.numberedAfter.get(itemId) ?? null };
  }

  /** Marks numbered figures as taken, and by whom when it was someone else. Returns false when nothing changed. */
  private take(item: ItemView, numbers: number[], by: 'me' | 'other', who: Buyer | null = null): boolean {
    let changed = false;
    for (const figure of item.figures) {
      if (numbers.includes(figure.number) && isAvailable(figure)) {
        figure.takenBy = by;
        figure.buyer = by === 'other' ? who : null;
        changed = true;
      }
    }
    return changed;
  }

  private takeAll(item: ItemView): void {
    const by = item.availability === 'claimed-by-me' ? 'me' : item.availability === 'claimed-by-other' ? 'other' : null;
    if (!by) return;
    for (const figure of item.figures) {
      if (!isAvailable(figure)) continue;
      figure.takenBy = by;
      figure.buyer = by === 'other' ? item.buyer : null;
    }
  }

  /** Brings an open prompt in line with which figures are still there. */
  private afterTake(item: ItemView, claimWord: string, by: 'me' | 'other'): void {
    if (item.promptState === 'open') {
      if (item.availability !== 'open' || (!this.asked.has(item.id) && wantedFigures(item.figures).length === 0)) {
        const why = by === 'me' ? 'You claimed it from another device.' : 'The ones you wanted were claimed first.';
        if (this.options.gate.withdraw(item.id, why)) {
          item.promptState = 'withdrawn';
          item.note = why;
        }
      } else {
        this.options.gate.suggest(item.id, this.suggestion(item, claimWord));
      }
    }
    this.noteLoss(item);
    this.changed();
  }

  /** Flags an item as missed when another buyer took everything wanted in it first. */
  private noteLoss(item: ItemView): void {
    if (item.status !== 'match' || item.claim || item.promptState === 'declined' || item.promptState === 'open') return;
    if (item.availability === 'claimed-by-me' || item.availability === 'removed') return;
    const wanted = item.figures.filter((figure) => figure.outcome === 'match' && !figure.crossedOut);
    const lostAll = wanted.length > 0 ? wanted.every((figure) => figure.takenBy === 'other') : item.availability === 'claimed-by-other';
    if (lostAll) item.missed = true;
  }

  /** The seller changed the caption: prices, and so the suggested reply, may differ. */
  private reprice(id: string, caption: string, claimWord: string): void {
    const item = this.items.get(id);
    if (!item) return;
    item.sale = parseSale(caption, Math.max(1, item.figures.length), item.sale.mode === 'unclear' ? undefined : item.sale.mode, this.captionContext(id));
    for (const [index, figure] of item.figures.entries()) figure.price = priceAt(item.sale, index);
    if (item.promptState === 'open') this.options.gate.suggest(id, this.suggestion(item, claimWord));
    this.changed();
  }

  /** Marks a photo as the seller's summary: nothing in it is on offer, so nothing about it is wanted, asked or answered. */
  private setAside(item: ItemView): void {
    item.availability = 'not-for-sale';
    item.status = 'skip';
    item.identified = SUMMARY;
    item.figures = [];
    item.best = null;
    item.missed = false;
    item.note = null;
    item.why = SUMMARY_WHY;
  }

  /** `who` is the buyer it went to, when it was claimed by someone else and WhatsApp said who. */
  private markGone(id: string, availability: Exclude<Availability, 'open'>, why: string, who: Buyer | null = null): void {
    const item = this.items.get(id);
    if (!item || item.availability !== 'open') return;
    item.availability = availability;
    item.buyer = availability === 'claimed-by-other' ? who : null;
    this.takeAll(item);
    if (this.options.gate.withdraw(id, why)) {
      item.promptState = 'withdrawn';
      item.note = why;
    }
    this.noteLoss(item);
    this.changed();
  }

  private setPromptState(itemId: string, state: NonNullable<ItemView['promptState']>): void {
    const item = this.items.get(itemId);
    if (item) item.promptState = state;
  }

  private lotFor(ref: MessageRef, at: number, gapMs: number): string {
    const seller = `${ref.groupId}|${ref.senderId}`;
    const last = this.lastInLot.get(seller);
    const lotId = last && at - last.at <= gapMs ? last.lotId : `${seller}|${at}`;
    this.lastInLot.set(seller, { lotId, at });
    return lotId;
  }

  private trim(): void {
    if (this.items.size <= MAX_ITEMS) return;
    const oldest = [...this.items.values()].sort((a, b) => a.timestamp - b.timestamp);
    for (const item of oldest.slice(0, this.items.size - MAX_ITEMS)) {
      if (item.promptState === 'open') continue;
      this.items.delete(item.id);
      this.numberedAfter.delete(item.id);
    }
  }

  private changed(): void {
    this.options.onChange?.();
  }
}
