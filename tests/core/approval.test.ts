import { describe, expect, it } from 'vitest';
import { Approval, ApprovalGate, ClaimService } from '../../src/core/approval.ts';
import { defaultGroupSettings } from '../../src/core/settings.ts';
import { MemoryAuditLog, type MessageRef } from '../../src/core/types.ts';

const ref: MessageRef = { groupId: 'g', messageId: 'm1', senderId: 'seller' };

function setup() {
  const audit = new MemoryAuditLog();
  const sent: { ref: MessageRef; text: string }[] = [];
  const gate = new ApprovalGate({ audit, timeoutMs: () => 60_000 });
  const claims = new ClaimService({
    audit,
    sender: {
      sendQuotedText: async (to, text) => {
        sent.push({ ref: to, text });
        return { messageId: 'sent-1' };
      },
      forwardMessage: async () => {
        throw new Error('ClaimService never forwards.');
      },
    },
    context: {
      mode: () => 'live',
      group: () => ({ ...defaultGroupSettings('Group'), watching: true }),
      availability: () => 'open',
      canQuote: () => true,
      limits: () => ({ minGapMs: 0, maxClaimsPerDay: 10 }),
    },
  });
  return { audit, sent, gate, claims };
}

describe('the send path', () => {
  it('cannot be given a home-made approval', async () => {
    const { claims, sent } = setup();
    expect(() => new Approval(Symbol('guess'), {} as never, 'Sold', 'you')).toThrow();
    expect(() => new Approval(Symbol('guess'), {} as never, 'Sold', 'budget')).toThrow();

    const lookalike = { promptId: 'p', itemId: 'g|m1', ref, text: 'Sold' } as unknown as Approval;
    expect(await claims.execute(lookalike)).toMatchObject({ kind: 'refused', reason: 'approval-invalid' });

    const forged = Object.create(Approval.prototype, {
      ref: { value: ref },
      text: { value: 'Sold' },
      itemId: { value: 'g|m1' },
      promptId: { value: 'p' },
    }) as Approval;
    expect(await claims.execute(forged)).toMatchObject({ kind: 'refused', reason: 'approval-invalid' });
    expect(sent).toHaveLength(0);
  });

  it('uses an approval once', async () => {
    const { gate, claims, sent } = setup();
    const prompt = gate.openPrompt({ id: 'g|m1', ref }, 'Sold');
    const approved = gate.approveFromUser(prompt.id);
    if (!approved.ok) throw new Error('expected an approval');

    expect((await claims.execute(approved.approval)).kind).toBe('sent');
    expect(await claims.execute(approved.approval)).toMatchObject({ kind: 'refused', reason: 'approval-reused' });
    expect(sent).toEqual([{ ref, text: 'Sold' }]);
  });

  it('never replies twice to one item, even through a second prompt', async () => {
    const { gate, claims, sent } = setup();
    const first = gate.approveFromUser(gate.openPrompt({ id: 'g|m1', ref }, 'Sold').id);
    const second = gate.approveFromUser(gate.openPrompt({ id: 'g|m1', ref }, 'Sold').id);
    if (!first.ok || !second.ok) throw new Error('expected approvals');

    await claims.execute(first.approval);
    expect(await claims.execute(second.approval)).toMatchObject({ kind: 'refused', reason: 'already-sent' });
    expect(sent).toHaveLength(1);
  });

  it('opening a prompt twice for one item shows one prompt', () => {
    const { gate } = setup();
    const a = gate.openPrompt({ id: 'g|m1', ref }, 'Sold');
    const b = gate.openPrompt({ id: 'g|m1', ref }, 'Sold');
    expect(b.id).toBe(a.id);
    expect(gate.openPrompts()).toHaveLength(1);
  });

  it('binds the approval to the message the prompt was opened for', () => {
    const { gate } = setup();
    const mutable = { ...ref };
    const prompt = gate.openPrompt({ id: 'g|m1', ref: mutable }, 'Sold');
    mutable.messageId = 'some-other-message';
    const approved = gate.approveFromUser(prompt.id);
    if (!approved.ok) throw new Error('expected an approval');
    expect(approved.approval.ref.messageId).toBe('m1');
    expect(Object.isFrozen(approved.approval)).toBe(true);
  });

  it('sends exactly what the person typed, tidied to one line', async () => {
    const { gate, claims, sent, audit } = setup();
    const prompt = gate.openPrompt({ id: 'g|m1', ref }, 'Sold 1 2');
    const approved = gate.approveFromUser(prompt.id, '  Sold 1 only\nplease ');
    if (!approved.ok) throw new Error('expected an approval');
    expect(approved.approval.text).toBe('Sold 1 only please');
    await claims.execute(approved.approval);
    expect(sent).toEqual([{ ref, text: 'Sold 1 only please' }]);
    expect(audit.all().map((entry) => entry.detail)).toContain('You chose to reply "Sold 1 only please".');
  });

  it('sends the suggestion as shown when no text is given, including an updated one', async () => {
    const { gate, claims, sent } = setup();
    const prompt = gate.openPrompt({ id: 'g|m1', ref }, 'Sold 1 2');
    gate.suggest('g|m1', 'Sold 1');
    expect(gate.openPrompts()[0]!.suggestedText).toBe('Sold 1');
    const approved = gate.approveFromUser(prompt.id);
    if (!approved.ok) throw new Error('expected an approval');
    await claims.execute(approved.approval);
    expect(sent).toEqual([{ ref, text: 'Sold 1' }]);
  });

  it('keeps the prompt open when the reply is empty or far too long', () => {
    const { gate } = setup();
    const prompt = gate.openPrompt({ id: 'g|m1', ref }, 'Sold');
    expect(gate.approveFromUser(prompt.id, '   ')).toMatchObject({ ok: false, reason: 'no-text', stillOpen: true });
    expect(gate.approveFromUser(prompt.id, 'x'.repeat(201))).toMatchObject({ ok: false, reason: 'text-too-long', stillOpen: true });
    expect(gate.openPrompts()).toHaveLength(1);
    expect(gate.approveFromUser(prompt.id, 'Sold').ok).toBe(true);
  });
});

describe('a reply within budget', () => {
  it('is a genuine approval that says where it came from, and is used once', async () => {
    const { gate, claims, sent, audit } = setup();
    const approval = gate.approveWithinBudget({ id: 'g|m1', ref }, ' Sold ')!;
    expect(approval).toMatchObject({ by: 'budget', text: 'Sold', itemId: 'g|m1', ref, partial: false });

    expect(await claims.execute(approval)).toMatchObject({ kind: 'sent', text: 'Sold', by: 'budget' });
    expect(await claims.execute(approval)).toMatchObject({ kind: 'refused', reason: 'approval-reused' });
    expect(sent).toEqual([{ ref, text: 'Sold' }]);
    // Whoever asked for the reply writes the one line about it, with what it cost. The service only notes the refusal.
    expect(audit.all().map((entry) => entry.type)).toEqual(['refused']);
  });

  it('for part of a photo leaves room for one answer from the person about the rest, and no more', async () => {
    const { gate, claims, sent } = setup();
    const item = { id: 'g|m1', ref };
    expect(await claims.execute(gate.approveWithinBudget(item, 'Sold 1', true)!)).toMatchObject({ kind: 'sent', text: 'Sold 1' });
    // Dibs never adds a second reply of its own.
    expect(await claims.execute(gate.approveWithinBudget(item, 'Sold 3', true)!)).toMatchObject({ kind: 'refused', reason: 'already-sent' });

    const rest = gate.approveFromUser(gate.openPrompt(item, 'Sold 3').id);
    expect(rest.ok && (await claims.execute(rest.approval))).toMatchObject({ kind: 'sent', text: 'Sold 3', by: 'you' });
    const third = gate.approveFromUser(gate.openPrompt(item, 'Sold 2').id);
    expect(third.ok && (await claims.execute(third.approval))).toMatchObject({ kind: 'refused', reason: 'already-sent' });
    expect(sent.map((reply) => reply.text)).toEqual(['Sold 1', 'Sold 3']);
  });

  it('is the one reply for that item: a prompt answered afterwards sends nothing', async () => {
    const { gate, claims, sent } = setup();
    const prompt = gate.openPrompt({ id: 'g|m1', ref }, 'Sold');
    // The question that was open is closed when the budget answers.
    await claims.execute(gate.approveWithinBudget({ id: 'g|m1', ref }, 'Sold')!);
    expect(gate.openPrompts()).toEqual([]);
    expect(gate.approveFromUser(prompt.id)).toMatchObject({ ok: false, reason: 'prompt-not-open' });

    const again = gate.approveFromUser(gate.openPrompt({ id: 'g|m1', ref }, 'Sold').id);
    expect(again.ok && (await claims.execute(again.approval))).toMatchObject({ kind: 'refused', reason: 'already-sent' });
    expect(sent).toHaveLength(1);
  });

  it('is not made for a reply that is empty or far too long', () => {
    const { gate, audit } = setup();
    expect(gate.approveWithinBudget({ id: 'g|m1', ref }, '   ')).toBeNull();
    expect(gate.approveWithinBudget({ id: 'g|m1', ref }, 'x'.repeat(500))).toBeNull();
    expect(audit.all()).toEqual([]);
  });

  it('a person’s own approval says so', () => {
    const { gate } = setup();
    const approved = gate.approveFromUser(gate.openPrompt({ id: 'g|m1', ref }, 'Sold').id);
    expect(approved.ok && approved.approval.by).toBe('you');
  });
});
