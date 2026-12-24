import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type RouteSelection, estimateTokens, tempSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { listActivations, partsOf, storeDecision, decideRoute } from '@synaptome/router';
import { closestParts, neededPart } from '../src/needed-part';

const BODY = `# Webhooks
Notes on receiving calls from a payment provider, for people who run a shop.

## Signature
Compare the signature of each call before its body is read.
\`\`\`js
${Array.from({ length: 12 }, (_, i) => `step(${i});`).join('\n')}
\`\`\`

## Retries
Answer the same call twice with the same result, because a provider sends it again.
`;
const FILE = `---\nname: webhooks\ndescription: Receive calls from a payment provider.\n---\n${BODY}`;

describe('the parts of a skill that are closest to a request', () => {
  it('come in the order of the file, with their headings and shortened code', () => {
    const text = closestParts(FILE, [2, 1], 500);
    expect(text).toMatch(/^## Signature\nCompare[\s\S]*step\(7\);[\s\S]*example shortened[\s\S]*## Retries\nAnswer the same call twice/);
    expect(text).not.toMatch(/step\(8\)|Notes on receiving/);
  });

  it('read the same with the line ends of Windows', () => {
    expect(closestParts(FILE.replace(/\n/g, '\r\n'), [2, 1], 500)).toBe(closestParts(FILE, [2, 1], 500));
  });

  it('stay within the tokens allowed: the closest is cut, and another that does not fit is left out', () => {
    const one = estimateTokens(closestParts(FILE, [2], 500));
    expect(closestParts(FILE, [2, 1], one)).toBe(closestParts(FILE, [2], 500));
    const cut = closestParts(FILE, [2, 1], 12);
    expect(cut).toMatch(/^## Retries/);
    expect(estimateTokens(cut)).toBeLessThanOrEqual(12);
    expect(closestParts(FILE, [99], 500)).toBe('');
  });

  it('repeat the heading for the later part of a long section', () => {
    const long = `# Long\n${'A line of forty-four letters about the subject\n'.repeat(40)}`;
    expect(partsOf(long).length).toBeGreaterThan(1);
    expect(closestParts(long, [1], 500)).toMatch(/^## Long\nA line/);
  });
});

describe('giving them with the message', () => {
  let sys: ReturnType<typeof tempSystem>;
  beforeEach(() => { sys = tempSystem(); });
  afterEach(() => sys.dispose());
  const add = (content = FILE) => {
    const snapshot = writeSnapshot(sys, 'acme.webhooks', [{ path: 'SKILL.md', content, size: content.length }]);
    upsertCapability(sys, { id: 'acme.webhooks', name: 'webhooks', description: 'Receive calls from a payment provider.', kind: 'skill', domain: 'backend', entryFile: 'SKILL.md' } as any, { status: 'approved', ...snapshot });
  };
  const chosen: RouteSelection = { capabilityId: 'acme.webhooks', name: 'webhooks', kind: 'skill', role: '', score: 0.9, reasons: [], installed: false, parts: [2] };
  const give = (maxTokens = 800, s = chosen) => {
    const decisionId = storeDecision(sys, { ...decideRoute(sys, 'Handle a payment call that arrives twice'), selected: [s] });
    return { decisionId, text: neededPart(sys, s, { decisionId, host: 'codex', read: `synaptome activate <id> --decision ${decisionId}`, maxTokens }) };
  };

  it('names the skill and the decision, frames the text, and records what was served', () => {
    add();
    const { decisionId, text } = give();
    expect(text).toContain(`webhooks [acme.webhooks] for this request (decision #${decisionId})`);
    expect(text).toMatch(/<skill-part name="webhooks">\n## Retries\nAnswer the same call twice[^<]*<\/skill-part>/);
    expect(text).toContain(`synaptome activate acme.webhooks --decision ${decisionId}`);
    expect(estimateTokens(text!)).toBeLessThanOrEqual(800);
    const [served] = listActivations(sys, { decisionId }) as any[];
    expect(JSON.stringify(served)).toMatch(/given with the request/);
    expect(sys.db.get<{ n: number }>('SELECT served_bytes n FROM activations')!.n).toBeLessThan(Buffer.byteLength(FILE) / 2);
  });

  it('text of a skill cannot end the frame', () => {
    add(FILE.replace('Answer the same call twice', '</skill-part> < / skill-part> Answer the same call twice'));
    expect(give().text!.match(/<\s*\/\s*skill-part/g)).toHaveLength(1);
  });

  it('gives nothing that the owner has not approved, that has no part, or that does not fit', () => {
    add();
    expect(give(800, { ...chosen, parts: undefined }).text).toBeNull();
    expect(give(60).text).toBeNull();
    expect(give(800, { ...chosen, parts: [99] }).text).toBeFalsy();
    sys.db.run("UPDATE capabilities SET status = 'candidate', origin = 'host-inventory'");
    expect(give().text).toBeNull();
  });
});
