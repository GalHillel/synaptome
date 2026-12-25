import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readRequest } from '../src/index';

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

  it('leaves the words of other languages as they are and says which it could not read', () => {
    expect(readRequest('база данных')).toEqual({ text: 'база данных', translated: [], unknown: ['база', 'данных'] });
    expect(readRequest('Prüfe die Datenbank')).toEqual({ text: 'Prüfe die Datenbank', translated: [], unknown: [] });
    expect(readRequest('בדוק את база')).toEqual({ text: 'check база', translated: expect.arrayContaining([{ from: 'בדוק', to: 'check' }]), unknown: ['база'] });
    expect(readRequest('テストを書いてください').text).not.toContain('ください');
  });
});
