import { describe, expect, it } from 'vitest';
import { asGiven, guesses, isLike, knownValues, matchTemplate, newIn, placeOf, shapeOf, templateOf, typedIn, unexplained, wordsOf } from '../src/request';

describe('the words of a request', () => {
  it('are taken with their numbers, paths and quotes', () => {
    expect(wordsOf('Add "North Gate" from requests/REQ-1.json, 12% by 2026-03-01.')).toEqual(['Add', 'North Gate', 'from', 'requests/REQ-1.json', ',', '12%', 'by', '2026-03-01', '.']);
    expect(typedIn('תכין את דוח 2026-W12 עם סף 5 בשביל דנה')).toEqual(['2026-W12', '5']);
    expect([shapeOf('2026-W12'), shapeOf('REQ-123456'), shapeOf('North Gate')]).toEqual(['0000-A00', 'A-0+', 'A A']);
  });
});

describe('what a request says that no earlier one said', () => {
  const earlier = ['Make the manifest for week 2026-W12, dated 2026-03-20.', 'תכין את הדוח של שבוע 12 ותכתוב אותו לתיקייה'];

  it.each<[string, string[]]>([
    ['Make the manifest for week 2026-W30, dated 2026-07-20.', []],
    ['Make the manifest for week 2026-W30, dated 2026-07-20. Leave out fragile parcels.', ['Leave out fragile parcels.']],
    ['Make the manifest for week 2026-W30, but without the parcels of Anna, dated 2026-07-20.', ['but without the parcels of Anna,']],
    ['Thanks!\nMake the manifest for week 2026-W30', []],
    ['תכין את הדוח של שבוע 13, בלי ההזמנות שבוטלו', ['בלי ההזמנות שבוטלו']],
  ])('%s', (request, added) => expect(newIn(request, earlier)).toEqual(added));
});

describe('the template of a request', () => {
  const template = templateOf('Make the manifest for week 2026-W12, dated 2026-03-20.', { week: '2026-W12', date: '2026-03-20' })!;

  it('finds the values in a request that says the same', () => {
    expect(matchTemplate('make the manifest  for week 2026-W30, dated 2026-07-20.', template)).toEqual({ week: '2026-W30', date: '2026-07-20' });
  });

  it.each([
    'Make the manifest for week 2026-W30, dated 2026-07-20. Leave out fragile parcels.',
    'Make the manifest for week 30, dated 2026-07-20.',
    'Make the MANIFEST for week 2026-W30, dated 2026-07-20.',
    'Remake the manifest for week 2026-W30, dated 2026-07-20.',
  ])('does not take another one: %s', (request) => expect(matchTemplate(request, template)).toBeNull());

  it('takes a name for a value, but not a word that says something else', () => {
    const rota = templateOf('Write the rota for Anna.', { who: 'Anna' })!;
    expect(matchTemplate('Write the rota for Ben.', rota)).toEqual({ who: 'Ben' });
    expect(matchTemplate('Write the rota for nobody.', rota)).toBeNull();
    const hebrew = templateOf('תכתוב תורנות עבור דנה', { who: 'דנה' })!;
    expect(matchTemplate('תכתוב תורנות עבור כולם', hebrew)).toBeNull();
  });

  it('needs the same value in each of its places', () => {
    const twice = templateOf('Copy a1 and check a1', { id: 'a1' })!;
    expect(matchTemplate('Copy b2 and check b2', twice)).toEqual({ id: 'b2' });
    expect(matchTemplate('Copy b2 and check b3', twice)).toBeNull();
  });

  it('is nothing for a value that the request does not say as a word', () => {
    expect(templateOf('Make 2026-W12', { week: '2026-W1' })).toBeNull();
    expect(templateOf('Make 2026-W12', { week: '' })).toBeNull();
  });
});

describe('the values of a request', () => {
  it('have the kind that they had before', () => {
    expect(asGiven({ limit: '12' }, { limit: 5 })).toEqual({ limit: 12 });
    expect(asGiven({ limit: 'many' }, { limit: 5 })).toBeNull();
    expect(asGiven({}, { limit: 5 })).toBeNull();
  });

  it('are known when only one word has the form of the earlier one, also inside a path', () => {
    expect(knownValues('Use pickups/2026-W17.csv', { week: '2026-W12' })).toEqual({ week: '2026-W17' });
    expect(knownValues('From 2026-W17 to 2026-W18', { week: '2026-W12' })).toEqual({});
    expect(knownValues('Write it for Ben', { who: 'Anna' })).toEqual({});
  });

  it('are looked for in what was written when they are free words', () => {
    expect(guesses('Add the station North Gate please', { name: 'Old Mill' }, { 'a.txt': 'North Gate: new' }, { 'a.txt': '' })[0]).toEqual({ name: 'North Gate' });
    const many = Array.from({ length: 30 }, (_, i) => `N${10 + i}`).join(' ');
    expect(guesses(many, { id: 'N99' }, { 'a.txt': many }, {})).toEqual([]);
  });

  it('explain each number, path and quote of the request, or it is said which one they do not', () => {
    const values = { week: '2026-W17' };
    expect(unexplained('Make 2026-W17 from pickups/2026-W17.csv with 3 copies', values, [{ request: 'Make 2026-W12 with 3 copies', values: { week: '2026-W12' } }], [placeOf('pickups/2026-W17.csv', values)])).toEqual([]);
    expect(unexplained('Make 2026-W17 without "Ben"', values, [], [])).toEqual(['Ben']);
    expect(unexplained('Compare 2026-W17 with 2026-W16', values, [{ request: 'Compare 2026-W16 with 2026-W15', values: { week: '2026-W16' } }], [])).toEqual(['2026-W16']);
  });
});

describe('two requests', () => {
  const asked = (request: string, files: string[] = []) => ({ request, files });

  it('are alike when most of their words are the same, or when they name files of one kind', () => {
    const one = asked('Please write the weekly report about payments for week 2026-W12.', ['in/2026-W12.csv']);
    expect(isLike(one, asked('Write the weekly report about payments again, for week 2026-W13.'))).toBe(true);
    expect(isLike(one, asked('The payments report for 2026-W13, please.', ['in/2026-W13.csv']))).toBe(true);
    expect(isLike(one, asked('Why does the parser fail on empty lines in the settings file?', ['in/2026-W12.csv']))).toBe(false);
  });
});
