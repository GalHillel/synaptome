import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIMENSIONS, WordVectors, encodeEnglish, packFolder, readRequest, tokenTable, unit } from '../src/index';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'language-pack-'));
const before = process.env.SYNAPTOME_LANGUAGE_PACK;

const direction = (axis: number) => Int8Array.from({ length: DIMENSIONS }, (_, i) => (i === axis ? 100 : 0));
const TOKENS: [string, Int8Array][] = [
  ['база', direction(1)],
  ['дан', direction(1)],
  ['##ных', direction(1)],
  ['безопасность', direction(2)],
  ['datenbank', direction(1)],
  ['sicherheit', direction(2)],
  ['странность', direction(9)],
];

beforeAll(() => {
  fs.writeFileSync(path.join(folder, 'tokens.bin'), Buffer.from(tokenTable(TOKENS.map(([token], id) => [token, id])).buffer));
  fs.writeFileSync(path.join(folder, 'vectors.bin'), Buffer.concat(TOKENS.map(([, row]) => Buffer.from(row.buffer))));
  fs.writeFileSync(path.join(folder, 'english.bin'), encodeEnglish([['database', 1], ['security', 2], ['the', 7]].map(([word, axis]) => ({ word: String(word), vector: unit(Float32Array.from(direction(Number(axis)))) }))));
  process.env.SYNAPTOME_LANGUAGE_PACK = folder;
});
afterAll(() => {
  if (before === undefined) delete process.env.SYNAPTOME_LANGUAGE_PACK;
  else process.env.SYNAPTOME_LANGUAGE_PACK = before;
});

describe('reading a request', () => {
  it('leaves English, code and accented English as they were written', () => {
    for (const text of ['Add an index to the orders table', 'const naïve = await fetch(url);\n  return naïve ?? null;', 'Update the café résumé page', '']) expect(readRequest(text)).toEqual({ text, translated: [], unknown: [] });
  });

  it('reads Hebrew words with prefixes, plurals and phrases from the word list', () => {
    expect(readRequest('כשהשרת קורס').text).toContain('server');
    expect(readRequest('ובשאילתות').text).toBe('query sql');
    expect(readRequest('תמצא את שורש הבעיה').text).toBe('find root cause');
    expect(readRequest('בדיקות יחידה למחלקה').text).toBe('unit tests class');
  });

  it('gives each Hebrew word its usual meaning, and finds single words outside the phrases', () => {
    expect(readRequest('פתחי את הקובץ').text).toBe('open file');
    expect(readRequest('פתחו את הקובץ').text).toBe('open file');
    expect(readRequest('בדוק שהקובץ תקין').text).toBe('check file valid');
    for (const text of ['התקן את החבילה', 'תתקין את החבילה', 'להתקין את החבילה', 'שתתקיני את החבילה']) expect(readRequest(text).text, text).toMatch(/^install /);
    expect(readRequest('תכין מאזן').text).toContain('balance sheet');
    expect(readRequest('קדימה').text).toBe('go ahead');
  });

  it('has no entry of the word list that another one hides or that no lookup reaches', () => {
    const { he } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../data/lexicon.json'), 'utf8'));
    const verbs = Object.values<string>(he.verbs).flatMap((v) => v.split(' '));
    expect(verbs.filter((v, i) => verbs.indexOf(v) !== i)).toEqual([]);
    expect(Object.values<string>(he.phrases).flatMap((v) => v.split('|')).filter((p) => !p.includes(' '))).toEqual([]);
  });

  it('keeps names and technical words of a mixed request in place', () => {
    const { text } = readRequest('תוסיף אינדקס לטבלת orders ב־PostgreSQL 16');
    expect(text).toMatch(/^add indexes table orders .*PostgreSQL 16$/);
  });

  it('reads other languages through the word table, piece by piece when a word is not in it', () => {
    expect(readRequest('база данных').text).toBe('database database');
    expect(readRequest('Prüfe die Datenbank und die Sicherheit').translated).toEqual([
      { from: 'Datenbank', to: 'database' },
      { from: 'Sicherheit', to: 'security' },
    ]);
  });

  it('says which words it could not read', () => {
    expect(readRequest('безопасность странность').unknown).toEqual(['странность']);
  });

  it('goes on without the word table and reports the words as unknown', () => {
    process.env.SYNAPTOME_LANGUAGE_PACK = path.join(folder, 'missing');
    try {
      expect(packFolder()).toBeNull();
      expect(readRequest('база данных')).toEqual({ text: 'база данных', translated: [], unknown: ['база', 'данных'] });
      expect(readRequest('Prüfe die Datenbank')).toMatchObject({ text: 'Prüfe die Datenbank', translated: [] });
    } finally {
      process.env.SYNAPTOME_LANGUAGE_PACK = folder;
    }
  });

  it.each([
    ['english.bin', Buffer.alloc(3)],
    ['tokens.bin', Buffer.alloc(0)],
    ['tokens.bin', Buffer.alloc(16)],
    ['vectors.bin', Buffer.alloc(10)],
  ])('goes on when %s of the word table is damaged', (file, content) => {
    const damaged = fs.mkdtempSync(path.join(os.tmpdir(), 'language-damaged-'));
    fs.cpSync(folder, damaged, { recursive: true });
    fs.writeFileSync(path.join(damaged, file), content);
    process.env.SYNAPTOME_LANGUAGE_PACK = damaged;
    try {
      expect(readRequest('база данных')).toEqual({ text: 'база данных', translated: [], unknown: ['база', 'данных'] });
      expect(readRequest('Prüfe die Datenbank')).toMatchObject({ text: 'Prüfe die Datenbank', translated: [] });
    } finally {
      process.env.SYNAPTOME_LANGUAGE_PACK = folder;
      readRequest('база');
      fs.rmSync(damaged, { recursive: true, force: true });
    }
  });
});

describe('the word table', () => {
  it('refuses two tokens that would be taken for each other', () => {
    expect(() => tokenTable([['same', 1], ['same', 2]])).toThrow(/share a mark/);
  });

  it('returns no vector for text without a known piece', () => {
    const table = new WordVectors(folder);
    expect(table.vector('???')).toBeNull();
    expect(table.nearest('???')).toEqual([]);
    for (const _ of [1, 2]) {
      expect(table.nearest('Datenbank', 2).map((m) => m.word)).toEqual(['database', 'security']);
      expect(table.nearest('Datenbank').map((m) => m.word)).toEqual(['database']);
    }
    table.close();
  });
});
