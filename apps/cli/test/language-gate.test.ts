import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type Row, PER_SKILL, askedFrom, groupsOf, mixed, pick, sha256, withSlips } from '../../../scripts/proof/languages/set';
import { everyLanguage } from '../../../scripts/v2-gate/languages.mjs';

const LIBRARY = '{}';
const SKILLS = Array.from({ length: 10 }, (_, i) => `skill_${i}`);
type Call = { kind: string; language: string; id: string; intent: string; top?: string[]; added?: string };
let folder: string;

const right = (kind: string, language: string): Call[] => SKILLS.flatMap((intent) => Array.from({ length: 10 }, (_, i) => ({ kind, language, id: `${intent}-${i}`, intent, top: ['x', 'y', intent] })));
const none = (): Call[] => Array.from({ length: 40 }, (_, i) => ({ kind: 'none', language: 'all', id: `n${i}`, intent: '', added: '' }));
const missing = (calls: Call[], count: number) => calls.map((c, i) => (i < count ? { ...c, top: ['x', 'y', 'z', c.intent] } : c));
const all = () => [...right('public', 'en-US'), ...right('public', 'he-IL'), ...none()];
const frozen = { groups: groupsOf(all()) };
const gate = (calls: Call[], about: object = {}) => {
  fs.writeFileSync(path.join(folder, 'answers.jsonl'), [{ package: 'p', part: 'test', library: sha256(LIBRARY), ...about }, ...calls].map((line) => JSON.stringify(line)).join('\n'));
  return everyLanguage(folder, 'p', frozen, LIBRARY);
};

beforeEach(() => void (folder = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-gate-'))));
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

describe('the gate for languages', () => {
  it('passes at 90 of 100 in a language, when English is not more than five points better', () => {
    expect(gate(all())).toEqual({ ok: true, detail: '' });
    expect(gate([...missing(right('public', 'en-US'), 5), ...missing(right('public', 'he-IL'), 10), ...none()])).toEqual({ ok: true, detail: '' });
  });

  it('fails below 90 of 100, and names the language', () => {
    expect(gate([...missing(right('public', 'en-US'), 8), ...missing(right('public', 'he-IL'), 11), ...none()]).detail).toBe('the right skill is among the first three in less than 90.0%: public he-IL 89.0%');
  });

  it('fails when a language is more than five points below English', () => {
    expect(gate([...right('public', 'en-US'), ...missing(right('public', 'he-IL'), 6), ...none()]).detail).toBe('the right skill is among the first three in less than 95.0%: public he-IL 94.0%');
  });

  it('fails when more than 5 of 100 requests that need no skill get one', () => {
    const calls = none();
    for (const c of calls.slice(0, 3)) c.added = 'text';
    expect(gate([...all().filter((c) => c.kind !== 'none'), ...calls]).detail).toBe('92.5% of the requests that need no skill got none, 95.0% are needed');
  });

  it('takes no other package, part, library or requests', () => {
    expect(everyLanguage(folder, 'p', frozen, LIBRARY).detail).toBe('nothing was measured');
    expect(gate(all(), { package: 'q' }).detail).toMatch(/another package/);
    expect(gate(all(), { part: 'dev' }).detail).toMatch(/other requests/);
    expect(gate(all(), { library: 'other' }).detail).toMatch(/other skills/);
    expect(gate(all().slice(1)).detail).toBe('public en-US: not the 100 frozen requests');
    expect(gate(all().map((c, i) => (i === 0 ? { ...c, id: 'other' } : c))).detail).toBe('public en-US: not the 100 frozen requests');
    expect(gate([...all(), ...right('public', 'fr-FR')]).detail).toBe('public fr-FR: not a frozen group');
    expect(gate(all().filter((c) => c.kind !== 'none')).detail).toBe('none all: not the 40 frozen requests');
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
