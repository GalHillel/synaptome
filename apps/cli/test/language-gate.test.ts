import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Row, PER_SKILL, askedFrom, groupsOf, mixed, pick, sha256, withSlips } from '../../../scripts/proof/languages/set';
import { workGroups } from '../../../scripts/proof/languages/work';
import { everyLanguage } from '../../../scripts/v2-gate/languages.mjs';

const LIBRARY = '{}';
const SKILLS = Array.from({ length: 10 }, (_, i) => `skill_${i}`);
const NEEDED = ['en-US', 'es-ES', 'pt-PT', 'fr-FR', 'de-DE', 'ru-RU', 'zh-CN', 'zh-TW', 'ja-JP'];
type Call = { kind: string; language: string; id: string; intent: string; top?: string[]; added?: string };
type Work = { id: string; language: string; expect: string[]; top?: string[]; named?: string[]; added?: string };
let folder: string;

const right = (kind: string, language: string): Call[] => SKILLS.flatMap((intent) => Array.from({ length: 10 }, (_, i) => ({ kind, language, id: `${intent}-${i}`, intent, top: ['x', 'y', intent] })));
const none = (): Call[] => Array.from({ length: 40 }, (_, i) => ({ kind: 'none', language: 'all', id: `n${i}`, intent: '', added: '' }));
const missing = (calls: Call[], count: number) => calls.map((c, i) => (i < count ? { ...c, top: ['x', 'y', 'z', c.intent] } : c));
const all = () => [...NEEDED, 'km-KH'].flatMap((language) => right('public', language)).concat(none());
const but = (language: string, count: number) => all().filter((c) => c.language !== language).concat(missing(right('public', language), count));

const work = ({ en = 0, he = 0, enUnsent = 0, heUnsent = 0, given = 0 } = {}): Work[] => [
  ...([['en', en, enUnsent], ['he', he, heUnsent]] as const).flatMap(([language, wrong, unsent]) => Array.from({ length: 100 }, (_, i) => ({
    id: `${language}-${i}`, language, expect: ['a', 'b'], top: i < wrong ? ['x', 'y', 'z', 'a'] : ['x', 'y', 'b'], named: i < unsent ? ['x'] : ['x', 'a'],
  }))),
  ...['en', 'he'].flatMap((language) => Array.from({ length: 20 }, (_, i) => ({ id: `none-${language}-${i}`, language, expect: [], added: language === 'he' && i < given ? 'text' : '' }))),
];
const frozen = { groups: groupsOf(all()) };
const frozenWork = { groups: workGroups(work()), libraries: { 200: 'small', 600: 'middle', 1000: 'large' } };
const lines = (name: string, rows: object[]) => fs.writeFileSync(path.join(folder, name), rows.map((r) => JSON.stringify(r)).join('\n'));
const gate = ({ calls = all(), about = {}, usual = work(), middle = work(), large = work(), workAbout = {} }: { calls?: Call[]; about?: object; usual?: Work[]; middle?: Work[]; large?: Work[]; workAbout?: object } = {}) => {
  lines('answers.jsonl', [{ package: 'p', part: 'test', library: sha256(LIBRARY), ...about }, ...calls]);
  for (const [size, rows, library] of [[200, usual, 'small'], [600, middle, 'middle'], [1000, large, 'large']] as const) lines(`work-${size}.jsonl`, [{ package: 'p', part: 'sealed', library, ...workAbout }, ...rows]);
  return everyLanguage(folder, 'p', frozen, LIBRARY, frozenWork);
};
const problem = (o: Parameters<typeof gate>[0]) => {
  const { ok, detail } = gate(o);
  expect(ok).toBe(false);
  return detail.split('\n')[0];
};

beforeEach(() => void (folder = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-gate-'))));
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

describe('the gate for languages', () => {
  it('passes exactly at every limit and shows what was measured', () => {
    const { ok, detail } = gate({ calls: but('fr-FR', 20), usual: work({ en: 5, he: 10, enUnsent: 10, heUnsent: 15, given: 2 }), large: work({ en: 8, he: 12 }) });
    expect(detail.split('\n')).toEqual([
      expect.stringMatching(/^all public groups: public fr-FR 80.0%, public /),
      'work-200: first three 92.5%, reached the agent 87.5%; en 95.0% and 90.0%; he 90.0% and 85.0%',
      'work-600: first three 100.0%, reached the agent 100.0%; en 100.0% and 100.0%; he 100.0% and 100.0%',
      'work-1000: first three 90.0%, reached the agent 100.0%; en 92.0% and 100.0%; he 88.0% and 100.0%',
    ]);
    expect(ok).toBe(true);
  });

  it('fails below 80 of 100 in each language that is needed, and only reports the others', () => {
    for (const language of NEEDED.slice(1)) expect(problem({ calls: but(language, 21) })).toBe(`the right skill is among the first three in less than 80.0%: public ${language} 79.0%`);
    expect(gate({ calls: but('km-KH', 90) })).toMatchObject({ ok: true, detail: expect.stringContaining('public km-KH 10.0%') });
  });

  it('fails when Hebrew or English work requests miss a target or are too far apart', () => {
    expect(problem({ usual: work({ en: 11, he: 11 }) })).toBe('work-200: en: the right skill is among the first three in 89.0%, 90.0% are needed');
    expect(problem({ usual: work({ enUnsent: 16, heUnsent: 16 }) })).toBe('work-200: en: the right skill reaches the agent in 84.0%, 85.0% are needed');
    expect(problem({ usual: work({ en: 6 }) })).toBe('work-200: English and Hebrew are 6.0% apart (94.0% and 100.0%), 5.0% are allowed');
    expect(problem({ usual: work({ heUnsent: 6 }) })).toBe('work-200: English and Hebrew are 6.0% apart (100.0% and 94.0%), 5.0% are allowed');
  });

  it('needs 90 of 100 among a thousand skills, and a measurement with six hundred', () => {
    expect(problem({ large: work({ en: 10, he: 11 }) })).toBe('work-1000: the right skill is among the first three in 89.5%, 90.0% are needed');
    expect(gate({ middle: work({ en: 50, he: 50 }) }).ok).toBe(true);
    gate();
    fs.rmSync(path.join(folder, 'work-600.jsonl'));
    expect(everyLanguage(folder, 'p', frozen, LIBRARY, frozenWork)).toMatchObject({ ok: false, detail: expect.stringContaining('work-600.jsonl: nothing was measured') });
  });

  it('fails when more than 5 of 100 requests that need no skill get one, in either set', () => {
    const calls = all();
    for (const c of calls.slice(-3)) c.added = 'text';
    expect(problem({ calls })).toBe('92.5% of the 40 requests that need no skill got none, 95.0% are needed');
    expect(problem({ usual: work({ given: 3 }) })).toBe('92.5% of the 40 requests that need no skill got none, 95.0% are needed');
  });

  it('takes no other package, part, library or requests', () => {
    expect(everyLanguage(folder, 'p', frozen, LIBRARY, frozenWork).detail).toBe(['answers.jsonl', 'work-200.jsonl', 'work-600.jsonl', 'work-1000.jsonl'].map((name) => `${name}: nothing was measured`).join('\n'));
    expect(problem({ about: { package: 'q' } })).toMatch(/another package/);
    expect(problem({ about: { part: 'dev' } })).toMatch(/other requests/);
    expect(problem({ about: { library: 'other' } })).toMatch(/other skills/);
    expect(problem({ calls: all().slice(1) })).toBe('public en-US: not the 100 frozen requests');
    expect(problem({ calls: all().map((c, i) => (i === 0 ? { ...c, id: 'other' } : c)) })).toBe('public en-US: not the 100 frozen requests');
    expect(problem({ calls: [...all(), ...right('public', 'it-IT')] })).toBe('public it-IT: not a frozen group');
    expect(problem({ calls: all().filter((c) => c.kind !== 'none') })).toBe('none all: not the 40 frozen requests');
    expect(problem({ workAbout: { package: 'q' } })).toBe('work-200.jsonl: the measurement belongs to another package');
    expect(problem({ workAbout: { part: 'dev' } })).toMatch(/work-200: other requests/);
    expect(problem({ workAbout: { library: 'other' } })).toMatch(/work-200: other requests or other skills/);
    expect(problem({ usual: work().slice(1) })).toBe('work-200: work en: not the 100 frozen requests');
    expect(problem({ usual: work().map((r, i) => (i === 0 ? { ...r, expect: ['x'] } : r)) })).toBe('work-200: work en: not the 100 frozen requests');
    expect(problem({ usual: [...work(), { id: 'n', language: 'fr', expect: [], added: '' }] })).toBe('work-200: none fr: not a frozen group');
  });
});

describe('the requests of the language set', () => {
  const row = (id: number, partition: string, intent: string, annot_utt: string): Row => ({ id: String(id), partition, intent, annot_utt, utt: annot_utt.replace(/\[\w+ : ([^\]]+)\]/g, '$1') });

  it('takes the same few requests of a skill every time, and only from one part', () => {
    const rows = Array.from({ length: 40 }, (_, i) => row(i, i % 2 ? 'test' : 'dev', i < 20 ? 'a' : 'b', 'text'));
    const chosen = pick(rows, 'test');
    expect(chosen).toHaveLength(2 * PER_SKILL);
    expect(chosen.every((r) => r.partition === 'test')).toBe(true);
    expect(pick([...rows].reverse(), 'test').map((r) => r.id).sort()).toEqual(chosen.map((r) => r.id).sort());
  });

  it('puts the English thing into the Hebrew request, only where it is clear which one', () => {
    const own = row(1, 'dev', 'a', 'תנקי את [house_place : הדירה] עכשיו');
    expect(mixed(own, row(1, 'dev', 'a', 'clean the [house_place : flat] now'))).toBe('תנקי את flat עכשיו');
    expect(mixed(own, row(1, 'dev', 'a', 'clean [house_place : flat] and [house_place : hall]'))).toBeNull();
    expect(mixed(row(1, 'dev', 'a', 'תנקי'), row(1, 'dev', 'a', 'clean'))).toBeNull();
  });

  it('makes one mistake in a short request and two in a long one, the same every time', () => {
    const short = 'turn the lights off';
    const long = 'please turn off the lights in the living room now';
    const changed = (text: string, id: string) => withSlips(text, id).split(' ').filter((w, i) => w !== text.split(' ')[i]).length;
    for (let i = 0; i < 50; i++) {
      expect(changed(short, String(i))).toBe(1);
      expect(changed(long, String(i))).toBe(2);
      expect(withSlips(long, String(i))).toBe(withSlips(long, String(i)));
    }
  });

  it('asks every language for the requests that were chosen in English', () => {
    const english = [row(1, 'dev', 'a', 'play [song : barcelona] again'), row(2, 'dev', 'b', 'stop the music')];
    const hebrew = [row(1, 'dev', 'a', 'תנגן שוב [song : שיר]'), row(2, 'dev', 'b', 'תעצור את המוזיקה')];
    const asked = askedFrom((l) => (l === 'en-US' ? english : hebrew), ['en-US', 'he-IL'], 'dev');
    expect(asked.map((a) => `${a.kind} ${a.language} ${a.id}`)).toEqual(['public en-US 1', 'public en-US 2', 'public he-IL 1', 'public he-IL 2', 'mixed he-IL 1', 'slips he-IL 1', 'slips he-IL 2', 'slips en-US 1', 'slips en-US 2']);
    expect(asked[4].text).toBe('תנגן שוב barcelona');
  });
});
