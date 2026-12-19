import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = join(import.meta.dirname, '../../src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const filesMentioning = (needle: string): string[] =>
  sourceFiles(SRC)
    .filter((path) => readFileSync(path, 'utf8').includes(needle))
    .map((path) => relative(SRC, path))
    .sort();

/**
 * These fail the build if a new file starts sending or approving. Adding a
 * file here should be a deliberate, reviewed decision.
 */
describe('who is allowed to send', () => {
  it('only the transports and ClaimService touch sendQuotedText', () => {
    expect(filesMentioning('sendQuotedText')).toEqual([
      'core/approval.ts',
      'core/mock-transport.ts',
      'core/transport.ts',
      'whatsapp/baileys-transport.ts',
    ]);
  });

  it('only the transports and ForwardService touch forwardMessage', () => {
    expect(filesMentioning('forwardMessage')).toEqual(['core/forward.ts', 'core/mock-transport.ts', 'core/transport.ts', 'whatsapp/baileys-transport.ts']);
  });

  it('only the wiring calls forwardFromUser, and only the main process calls userForwards', () => {
    expect(filesMentioning('forwardFromUser')).toEqual(['core/compose.ts', 'core/forward.ts']);
    expect(filesMentioning('userForwards').filter((path) => !path.startsWith('main/'))).toEqual(['core/compose.ts']);
  });

  it('only the wiring replies within a budget, and only the engine is given the way to ask for it', () => {
    expect(filesMentioning('approveWithinBudget')).toEqual(['core/approval.ts', 'core/compose.ts']);
    expect(filesMentioning('claimWithinBudget')).toEqual(['core/compose.ts']);
    expect(filesMentioning('onWithinBudget')).toEqual(['core/compose.ts', 'core/engine.ts']);
    // The rule itself is called in one place, for a photo that has just been checked.
    expect(filesMentioning('withinBudget(')).toEqual(['core/budget.ts', 'core/engine.ts']);
  });

  it('only the wiring calls approveFromUser, and only the main process calls userApproves', () => {
    expect(filesMentioning('approveFromUser')).toEqual(['core/approval.ts', 'core/compose.ts']);
    expect(filesMentioning('userApproves').filter((path) => !path.startsWith('main/'))).toEqual(['core/compose.ts']);
  });
});
