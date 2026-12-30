import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { firstLook } from '../src/first-data';
import { cellsOf } from '../src/rows';

let root: string;
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'first-data-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const asRead = (text: string) => `<content>\n${text.split('\n').slice(0, 2000).map((line, i) => `${i + 1}: ${line}`).join('\n')}\n</content>`;
function look(file: string, text: string, more: object = {}, sent: Record<string, string> = {}) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
  return firstLook(root, { tool: 'read', input: { filePath: path.join(root, file), ...more }, output: asRead(text) }, sent);
}
const row = (i: number) => [`2026-03-${String((i % 28) + 1).padStart(2, '0')}`, `S-${1000 + i}`, ['north', 'south', 'harbour'][i % 3], String(20 + (i % 50))];
const csv = (rows: string[][]) => `${['day', 'id', 'place', 'amount'].join()}\n${rows.map((r) => r.join()).join('\n')}\n`;
const rows = (n = 400) => Array.from({ length: n }, (_, i) => row(i));

describe('the first look at a large file of data', () => {
  it('says what is in each column, and gives the beginning and the end', () => {
    const { text } = look('data/sales.csv', csv(rows()))!;
    expect(text).toContain('\n1: day,id,place,amount\n');
    expect(text).toContain('\n401: 2026-03-08,S-1399,north,69\n');
    expect(text).toContain('It has 401 lines and 400 rows.');
    expect(text).toContain('\nday: 2026-03-01 to 2026-03-28, 28 different\n');
    expect(text).toContain('\nid: S-1000 to S-1399, 400 different\n');
    expect(text).toContain('\nplace: north (134), south (133), harbour (133)\n');
    expect(text).toContain('\namount: numbers, 20 to 69, 50 different\n');
    expect(text).not.toContain('Unlike the others');
  });

  it('names each kind of row that is unlike the others, with its line', () => {
    const all = rows();
    all[9][3] = '';
    all[49][3] = '31 kg';
    all[99][0] = '10.03.2026';
    all[149][2] = 'nroth';
    all[199][3] = '99999';
    all[249] = ['2026-03-05', 'S-1249'];
    all[299] = [...all[298]];
    const { text } = look('sales.csv', csv(all))!;
    for (const said of [
      '1 line: not the columns of the others\nline 251: 2026-03-05,S-1249',
      '1 line: day is written differently\nline 101: 10.03.2026',
      '1 line: place has a value that is rare\nline 151: ',
      '1 line: amount is empty\nline 11: ',
      '1 line: amount is not a number\nline 51: ',
      '1 line: amount is far from the others\nline 201: ',
      '1 line: the same as an earlier one\nline 301: ',
    ]) expect(text).toContain(said);
  });

  it('tells lines of a log apart by whether something failed, not by their other numbers', () => {
    const lines = Array.from({ length: 400 }, (_, i) => `step ${i} took ${i * 7} ms with 0 errors`);
    lines[120] = 'step 120 took 840 ms with 3 errors';
    lines[300] = 'step 300 took 2100 ms with 10 errors';
    const { text } = look('run.log', lines.join('\n'))!;
    expect(text).toContain('398 lines like: step 0 took 0 ms with 0 errors\n');
    expect(text).toContain('2 lines: a failure is reported\nline 121: step 120 took 840 ms with 3 errors\nline 301: ');
  });

  it('counts what it does not show', () => {
    const all = rows();
    for (let i = 0; i < 30; i++) all[i * 10][3] = 'n/a';
    const { text } = look('sales.csv', csv(all))!;
    expect(text).toContain('30 lines: amount is not a number; the first 5, then lines 52, 62, 72, 82, 92, 102, 112, 122, 132, 142, 152, 162, 172, 182, 192 and more\n');
  });

  it('reads lines of JSON, and a list in a JSON file', () => {
    const records = rows().map(([day, id, place, amount]) => ({ day, id, place, amount: Number(amount) }) as Record<string, unknown>);
    delete records[20].amount;
    const lines = records.map((r) => JSON.stringify(r));
    lines[70] = lines[70].slice(0, 25);
    const { text } = look('events.jsonl', lines.join('\n'))!;
    expect(text).toContain('It has 400 lines and 400 rows.');
    expect(text).toContain('line 71: {"day":"2026-03-15","id":');
    expect(text).toContain('1 line: amount is empty\nline 21: ');
    expect(look('events.json', JSON.stringify({ from: 'shop', events: records }, null, 1))!.text).toContain('1 item: amount is empty\nitem 21: ');
  });

  it('shows of a log what comes often, what failed and what is rare', () => {
    const lines = Array.from({ length: 600 }, (_, i) => `2026-03-02 10:${String(i % 60).padStart(2, '0')}:07 INFO request ${i} done in ${i % 90} ms`);
    lines[333] = '2026-03-02 10:33:09 FATAL out of memory in worker 4';
    lines[400] = '2026-03-02 10:40:01 INFO configuration was loaded again from disk';
    const { text } = look('logs/server.log', lines.join('\n'))!;
    expect(text).toContain('598 lines like: 2026-03-02 10:00:07 INFO request 0 done in 0 ms');
    expect(text).toContain('1 line: a failure is reported\nline 334: 2026-03-02 10:33:09 FATAL out of memory in worker 4');
    expect(text).toContain('line 401: 2026-03-02 10:40:01 INFO configuration was loaded again from disk');
  });

  it('keeps the zeros in front of a number that is a name', () => {
    const { text } = look('parts.csv', `part,count\n${Array.from({ length: 400 }, (_, i) => `${String(i).padStart(4, '0')},${i % 30}`).join('\n')}`)!;
    expect(text).toContain('\npart: 0000 to 0399, 400 different\n');
  });

  it('counts no rows where a cell goes on in the next line', () => {
    const { text } = look('notes.csv', `id,note\n${Array.from({ length: 300 }, (_, i) => (i === 90 ? '90,"two\nlines"' : `${i},paid in full`)).join('\n')}`)!;
    expect(text).toContain('It has 302 lines. What');
    expect(text).toContain('line 92: 90,"two\nline 93: lines"');
  });

  it('is given once, and the second time the file is whole', () => {
    const { sent } = look('sales.csv', csv(rows()))!;
    expect(look('sales.csv', csv(rows()), {}, sent)).toBeNull();
  });

  it.each<[string, string, object]>([
    ['a small file', csv(rows(30)), {}],
    ['a part of the file', csv(rows()), { offset: 100 }],
    ['its first lines', csv(rows()), { limit: 50 }],
  ])('changes nothing for %s', (_, text, more) => expect(look('sales.csv', text, more)).toBeNull());

  it('changes nothing for prose, for settings, for code and for a file that may not be read', () => {
    const prose = Array.from({ length: 200 }, (_, i) => `${'abcdefghij'[i % 10].repeat((i % 17) + 1)} ${'word '.repeat((i % 13) + 1)}${i % 7 ? 'and' : 'or'} so on`).join('\n');
    expect(look('notes.txt', prose)).toBeNull();
    expect(look('settings.json', JSON.stringify(Object.fromEntries(rows().map(([, id, place]) => [id, { place }])), null, 1))).toBeNull();
    expect(look('sales.ts', csv(rows()))).toBeNull();
    fs.writeFileSync(path.join(root, '.gitignore'), 'private/\n');
    expect(look('private/sales.csv', csv(rows()))).toBeNull();
  });
});

it('reads quoted cells', () => {
  expect(cellsOf('a,"b, ""c""",,d', ',')).toEqual(['a', 'b, "c"', '', 'd']);
  expect(cellsOf('"open', ',')).toBeNull();
  expect(cellsOf('"a"b,c', ',')).toBeNull();
  expect(cellsOf('a,""', ',')).toEqual(['a', '']);
});

function random(seed: number) {
  let state = seed;
  return (below: number) => ((state = (state * 48271) % 2147483647), state % below);
}

it('is right in 200 invented files, and names the rows that were changed', () => {
  const planted = { all: 0, named: 0 };
  for (let seed = 1; seed <= 200; seed++) {
    const next = random(seed * 7919);
    const [count, step, places] = [120 + next(1500), 1 + next(9), 2 + next(6)];
    const all = Array.from({ length: count }, (_, i) => [`2026-0${1 + next(9)}-${10 + next(19)}`, `R${100000 + i}`, `place${next(places)}`, String(next(400) * step)]);
    const at = new Map<number, string>();
    const change = [
      (r: string[]) => { r[3] = `${r[3]} kg`; return 'amount is not a number'; },
      (r: string[]) => { r[3] = ''; return 'amount is empty'; },
      (r: string[]) => { r[0] = '3 May'; return 'day is written differently'; },
      (r: string[]) => { r.pop(); return 'not the columns of the others'; },
      (r: string[], i: number) => { r.splice(0, 4, ...all[i ? i - 1 : 1]); return 'the same as an earlier one'; },
    ];
    for (let n = next(12); n > 0; n--) {
      const i = 2 + next(count - 3);
      if ([i - 1, i, i + 1].some((near) => at.has(near))) continue;
      at.set(i, change[next(change.length)](all[i], i));
    }
    const { text } = look(`${seed}.csv`, csv(all))!;
    const whole = all.filter((r) => r.length === 4);
    const amounts = whole.map((r) => r[3]).filter((v) => /^\d+$/.test(v)).map(Number);
    expect(text).toContain(`It has ${count + 1} lines and ${count} rows.`);
    expect(text).toContain(`\namount: numbers, ${Math.min(...amounts)} to ${Math.max(...amounts)}, ${new Set(whole.map((r) => r[3]).filter(Boolean)).size} different`);
    for (const place of new Set(whole.map((r) => r[2]))) expect(text).toContain(`${place} (${whole.filter((r) => r[2] === place).length})`);
    expect(text.length).toBeLessThan(4000);
    for (const [i, why] of at) {
      planted.all++;
      const said = text.slice(text.indexOf('[Unlike the others:]')).split(/\n(?=\d+ (?:line|item)s?: )/).find((part) => part.includes(why)) ?? '';
      planted.named += Number(new RegExp(`\\b${i + 2}\\b`).test(said));
    }
  }
  expect(planted.all).toBeGreaterThan(500);
  expect(planted.named / planted.all).toBeGreaterThanOrEqual(0.95);
});
