import { describe, expect, it } from 'vitest';
import { tempSystem, upsertCapability } from '@synaptome/core';
import { evidenceStrategy, joinWords } from '../src/index';

const TASK = 'Extract the totals from these invoice PDF files into a table';

function registry(status: string, noise: number) {
  const sys = tempSystem();
  const add = (id: string, name: string, description: string, state: string) =>
    upsertCapability(sys, { id, name, description, kind: 'skill', domain: 'general', tags: ['invoice', 'pdf'], entryFile: 'SKILL.md', quality: { total: 90 }, security: { tier: 'A', trust: 'REVIEWED_COMMUNITY' } } as any, { status: state as any, body: description });
  for (let i = 0; i < noise; i++) add(`noise-${i}`, `invoice-pdf-extract-${i}`, 'Extract totals from invoice PDF files into a table.', status);
  add('reader', 'invoice-reader', 'Extract totals from invoice PDF documents for the accounting team. Use when invoices must be read.', 'approved');
  return sys;
}

describe('an approved capability among many that may not be used', () => {
  for (const status of ['registered', 'blocked'])
    for (const noise of [0, 40, 120, 300])
      it(`is still selected and listed with ${noise} ${status} look-alikes`, () => {
        const sys = registry(status, noise);
        try {
          const decision = evidenceStrategy(sys).route(TASK);
          expect(decision.selected.map((s) => s.capabilityId)).toEqual(['reader']);
          expect(joinWords(sys, { ...decision, selected: [] }).near!.map((m) => m.capabilityId)).toEqual(['reader']);
          if (noise) expect(decision.excluded.some((e) => /not approved|blocked/.test(e.reason))).toBe(true);
        } finally {
          sys.dispose();
        }
      });
});
