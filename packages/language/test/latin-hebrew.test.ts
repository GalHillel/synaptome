import { expect, it } from 'vitest';
import { inHebrewLetters } from '../src/latin-hebrew';

const isEnglish = (word: string) => ['react', 'commit', 'api', 'data'].includes(word.toLowerCase());
const read = (text: string) => inHebrewLetters(text, isEnglish);

it.each([
  ['tasbir li eich osim et ze', 'תסביר לי איך עושים את זה'],
  ['lama habdika nichshelet?', 'למה הבדיקה נכשלת?'],
  ['tzarich letaken et hataut bakod', 'צריך לתקן את הטעות בקוד'],
  ['TATZIG LI et hadoch', 'תציג לי את הדוח'],
  ['ma ze?', 'מה זה?'],
])('writes the Hebrew that %j says', (latin, hebrew) => {
  expect(read(latin)).toBe(hebrew);
});

it('leaves English words and names as they are, and joins a particle to an English word', () => {
  expect(read('tosif bdikot le React bevakasha')).toBe('תוסיף בדיקות ל-React בבקשה');
  expect(read('commit li et ze')).toBe('commit לי את זה');
  expect(read('tasbir li et ze Dana')).toBe('תסביר לי את זה Dana');
});

it.each([
  'fix the bug in the login page',
  'ma prise de courant ne marche plus',
  'zet het licht uit in de keuken',
  'Et tu, Brute?',
  'spela musik al',
  'תסביר לי eich osim et ze',
  '',
  '123 !',
])('does not take %j for Hebrew', (text) => {
  expect(read(text)).toBeNull();
});

it('reads the beginning of a very long text and keeps the rest of it', () => {
  const long = `tasbir li eich osim et ze, ${'lama habdika nichshelet '.repeat(400)}sof.`;
  const hebrew = read(long)!;
  expect(hebrew.startsWith('תסביר לי איך עושים את זה, למה הבדיקה נכשלת ')).toBe(true);
  expect(hebrew.endsWith('lama habdika nichshelet sof.')).toBe(true);
});
