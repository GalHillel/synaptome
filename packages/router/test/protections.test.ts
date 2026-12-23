import { expect, it } from 'vitest';
import { tempSystem, upsertCapability } from '@synaptome/core';
import { renderHostContext } from '../src/index';

it('the text for the agent stays within its limit, with the note about skills that are not approved', () => {
  const sys = tempSystem();
  try {
    const selected = [1, 2, 3, 4].map((n) => {
      upsertCapability(sys, { id: `local.s${n}`, name: `skill-${n}`, description: 'Write clear release notes from a list of merged changes and name the people who will notice them.', kind: 'skill', domain: 'docs', tags: [], entryFile: 'SKILL.md', security: { tier: 'A' } } as any, { status: 'registered', origin: 'host-inventory', contentHash: `h${n}` });
      return { capabilityId: `local.s${n}`, name: `skill-${n}`, score: 1, confidence: 0.9, evidence: ['release notes'] };
    });
    let most = 0;
    for (let maxTokens = 40; maxTokens < 500; maxTokens += 3) {
      const r = renderHostContext(sys, { selected } as any, { maxTokens });
      expect(r.tokens, `limit ${maxTokens}`).toBeLessThanOrEqual(maxTokens);
      most = Math.max(most, r.offered.length);
    }
    expect(most).toBe(4);
  } finally {
    sys.dispose();
  }
});
