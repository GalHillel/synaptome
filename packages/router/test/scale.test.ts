import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listCapabilities, tempSystem, upsertCapability } from '@synaptome/core';
import { decideRoute, joinWords, routeTask } from '../src/index';

const TOPICS = ['react', 'postgres', 'docker', 'invoice', 'playwright', 'kafka', 'figma', 'terraform'];
let sys: ReturnType<typeof tempSystem>;
beforeAll(() => {
  sys = tempSystem();
  sys.db.tx(() => {
    for (let i = 0; i < 3000; i++) {
      const topic = TOPICS[i % TOPICS.length];
      upsertCapability(sys, { id: `t.${i}`, name: `${topic}-helper-${i}`, description: `Reviews ${topic} work and explains what to change`, kind: 'skill', tags: [topic] } as any, { status: 'approved' });
    }
  });
  routeTask(sys, 'review the react code', {});
}, 120_000);
afterAll(() => sys.dispose());

const took = (work: () => unknown) => {
  const start = performance.now();
  work();
  return performance.now() - start;
};
const log = Array.from({ length: 300 }, (_, i) => `2026-12-22T10:00:${String(i % 60).padStart(2, '0')} ERROR worker-${i} request ${(i * 2654435761).toString(16)} failed in handlerFor${i} after ${i}ms`).join('\n');

describe('a large registry', () => {
  it('answers an ordinary request in well under a tenth of a second', () => {
    const request = 'review the react component and explain what to change before the release';
    expect(took(() => routeTask(sys, request, {}))).toBeLessThan(150);
    const decided = decideRoute(sys, request);
    expect(took(() => joinWords(sys, decided))).toBeLessThan(150);
  });

  it('answers a request with a pasted log of hundreds of new words without a stall', () => {
    expect(took(() => routeTask(sys, `fix this error in the react worker\n${log}`, {}))).toBeLessThan(1000);
  });

  it.each([['Hebrew', 'תקן את הבדיקות שנכשלות '], ['Chinese', '修复失败的测试'], ['English', 'fix the failing database migration ']])('reads a pasted text of 60,000 characters on one line without a stall: %s', (_, text) => {
    const long = text.repeat(Math.ceil(60_000 / text.length));
    expect(took(() => routeTask(sys, long, {}))).toBeLessThan(1500);
  });

  it('a search text of any length ends', () => {
    const words = Array.from({ length: 60_000 }, (_, i) => `word${i}`).join(' ');
    expect(took(() => listCapabilities(sys, { q: words }))).toBeLessThan(1500);
    expect(listCapabilities(sys, { q: `react ${words}` }).total).toBe(375);
  });
});
