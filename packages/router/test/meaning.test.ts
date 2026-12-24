import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { tempSystem, upsertCapability } from '@synaptome/core';
import { closeness, learnMeaning, packVectors, rankByMeaning, textsOf, withoutMeaning } from '../src';

const SUBJECTS = [/release|גרסה/i, /invoice|חשבונית/i, /database|מסד/i, /photo|תמונה/i];
const encode = async (text: string) => {
  const vector = Float32Array.from([...SUBJECTS.map((subject) => (subject.test(text) ? 1 : 0)), 0.1]);
  return vector.map((x) => x / Math.hypot(...vector));
};
let sys: ReturnType<typeof tempSystem>;
beforeEach(() => { sys = tempSystem(); });
afterEach(() => sys.dispose());
const add = (id: string, description: string, o: { status?: string; hash?: string } = {}) =>
  upsertCapability(sys, { id, name: id.split('.')[1], description, kind: 'skill', domain: 'docs', entryFile: 'SKILL.md' } as any, { status: o.status ?? 'approved', contentHash: o.hash ?? 'a1' } as any);
const learnAll = async (body: (id: string) => string = () => '') => {
  for (const skill of withoutMeaning(sys, 'm', 100)) await learnMeaning(sys, 'm', skill, body(skill.id), encode);
};
const rank = async (text: string, terms: string[] = [], limit = 3) => rankByMeaning(sys, 'm', await encode(text), terms, limit).map((x) => x.capabilityId);

describe('the texts of a skill', () => {
  it('are its name with the description, each sentence, and the parts under their headings', () => {
    const body = `Opening words that say what this skill is good for.\n# Steps\nCollect the merged changes since the last tag.\n\`\`\`sh\nnpm run secret\n\`\`\`\n<!-- hidden note -->\n- [Read the guide](https://example.test/page) before the release is written.\n## Short\nNo.`;
    expect(textsOf({ name: 'release-notes', description: 'Write release  notes. Use after a merge! Short.', body })).toEqual({
      head: 'release notes: Write release notes. Use after a merge! Short.',
      sentences: ['Write release notes.', 'Use after a merge!'],
      parts: ['Opening words that say what this skill is good for.', 'Steps. Collect the merged changes since the last tag. [Read the guide] before the release is written.'],
    });
  });

  it('split sentences of languages that write no space between them', () => {
    expect(textsOf({ name: 'x', description: '根据合并的更改编写清晰的发布说明文档。为用户解释每一项重要的变化和影响。', body: '' }).sentences).toEqual(['根据合并的更改编写清晰的发布说明文档。', '为用户解释每一项重要的变化和影响。']);
  });

  it('keep the heading on every part of a long section, and stop after twenty-four parts', () => {
    const { parts, sentences } = textsOf({ name: 'x', description: 'One more sentence here. '.repeat(30), body: `# Long\n${'A line of forty-four letters about the subject\n'.repeat(1200)}` });
    expect(parts).toHaveLength(24);
    expect(parts.every((part) => part.startsWith('Long. A line') && part.length < 800)).toBe(true);
    expect(sentences).toHaveLength(10);
  });
});

it('a packed vector gives the same closeness up to one part in a hundred', () => {
  const vectors = [0, 1, 2].map((k) => Float32Array.from({ length: 384 }, (_, i) => Math.sin(i * (k + 1)) / 14));
  const exact = vectors.map((v) => v.reduce((sum, x, i) => sum + x * vectors[0][i], 0));
  closeness(packVectors(vectors), vectors[0]).forEach((x, k) => expect(x).toBeCloseTo(exact[k], 2));
  expect(closeness(packVectors([]), vectors[0])).toEqual([]);
  expect(closeness(packVectors([new Float32Array(4)]), new Float32Array(4))).toEqual([0]);
});

describe('ranking by meaning', () => {
  it('finds the skill for a request that shares no word with it', async () => {
    add('t.notes', 'Write release notes from merged changes');
    add('t.bill', 'Prepare an invoice for a customer');
    add('t.tables', 'Design database tables and their relations');
    await learnAll();
    expect(await rank('כתוב מה חדש בגרסה הזו')).toEqual(['t.notes', 't.bill', 't.tables']);
    expect((await rank('כתוב מה חדש בגרסה הזו', [], 1))).toHaveLength(1);
    const [first, second] = rankByMeaning(sys, 'm', await encode('חשבונית'), [], 2);
    expect(first).toMatchObject({ capabilityId: 't.bill' });
    expect(first.sentence).toBeGreaterThan(0.95);
    expect(first.score).toBeGreaterThan(second.score);
  });

  it('uses the text of the skill, the words of the request, and prefers the shorter of two that are equally close', async () => {
    add('t.album', 'Keep everything of a family in one place');
    add('t.diary', 'Keep everything of a person in one place');
    await learnAll((id) => (id === 't.album' ? '# Pictures\nSort every photo by the day on which it was taken.' : '# Days\nWrite down what happened on each day of the year.'));
    expect(await rank('תמונה')).toEqual(['t.album', 't.diary']);
    add('t.travel', 'Plan the days of a journey abroad');
    add('t.trip', 'Plan the days of an outing nearby');
    await learnAll((id) => (id === 't.travel' ? '# One\nA longer text about packing and booking things.\n# Two\nAnother part about tickets, trains and hotels.' : ''));
    const order = await rank('something else', [], 9);
    expect(order.indexOf('t.trip')).toBeLessThan(order.indexOf('t.travel'));
    expect((await rank('something else', ['person'], 1))).toEqual(['t.diary']);
  });

  it('follows what is stored after the first request: a skill read later, one read again, and one whose vectors are gone', async () => {
    add('t.notes', 'Writes a release announcement');
    await learnAll();
    expect(await rank('גרסה')).toEqual(['t.notes']);
    add('t.bill', 'Makes an invoice');
    expect(await rank('חשבונית')).toEqual(['t.notes']);
    await learnAll();
    expect(await rank('חשבונית')).toEqual(['t.bill', 't.notes']);
    add('t.notes', 'Restores a photo');
    expect(await rank('תמונה')).toEqual(['t.bill']);
    await learnAll();
    expect((await rank('תמונה'))[0]).toBe('t.notes');
    sys.db.run("DELETE FROM skill_meanings WHERE capability_id = 't.notes'");
    expect(await rank('תמונה')).toEqual(['t.bill']);
  });

  it('leaves out skills that may not be used and those whose text has changed since', async () => {
    add('t.notes', 'Write release notes from merged changes');
    add('t.old', 'Write release notes the old way', { status: 'deprecated' });
    add('t.new', 'Write release letters to customers');
    expect(withoutMeaning(sys, 'm', 10).map((s) => s.id).sort()).toEqual(['t.new', 't.notes']);
    await learnAll();
    expect(withoutMeaning(sys, 'm', 10)).toEqual([]);
    expect(withoutMeaning(sys, 'other', 1)).toHaveLength(1);
    add('t.new', 'Prepare an invoice for a customer');
    expect(await rank('release')).toEqual(['t.notes']);
    expect(withoutMeaning(sys, 'm', 10).map((s) => s.id)).toEqual(['t.new']);
    await learnAll();
    expect(await rank('invoice', [], 1)).toEqual(['t.new']);
    add('t.new', 'Prepare an invoice for a customer', { hash: 'b2' });
    expect(withoutMeaning(sys, 'm', 10).map((s) => s.id)).toEqual(['t.new']);
    sys.db.run("UPDATE capabilities SET status = 'blocked' WHERE id = 't.notes'");
    expect(await rank('release')).toEqual([]);
  });
});
