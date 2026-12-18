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
    expect(() => new Approval(Symbol('guess'), {} as never, 'Sold')).toThrow();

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
