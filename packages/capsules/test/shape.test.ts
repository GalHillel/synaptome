import { describe, expect, it } from 'vitest';
import { comparable, difference, newShape } from '../src/shape';

describe('the shape of a file', () => {
  it.each([
    ['a table with other names and numbers', 'a.csv', 'name,amount\nAnna,5\nBen,7\n', 'name,amount\nCleo,12\n', null],
    ['a table with a new column', 'a.csv', 'name,amount\nAnna,5\n', 'name,amount,kind\nAnna,5,x\n', 'head name,amount,kind'],
    ['a table with a longer row', 'a.csv', 'name,amount\nAnna,5\n', 'name,amount\nAnna,5,x\n', 'a row of 3'],
    ['a table with a negative number', 'a.csv', 'name,amount\nAnna,5\n', 'name,amount\nAnna,-5\n', 'amount -0'],
    ['a table with a name twice', 'a.csv', 'name,amount\nAnna,5\n', 'name,amount\nAnna,5\nAnna,6\n', 'name repeats'],
    ['a table with quotes, when there were none', 'a.csv', 'name,amount\nAnna,5\n', 'name,amount\n"Anna",5\n', 'quotes'],
    ['a table with a comma in quotes', 'a.csv', 'name,amount\n"Berg, Anna",5\n', 'name,amount\n"Cohen, Ben",5\n', null],
    ['a table with spaces around a name', 'a.csv', 'name,amount\nAnna,5\n', 'name,amount\n Anna,5\n', 'name with spaces around it'],
    ['days written in another order', 'a.csv', 'id,day\n1,2026-04-03\n', 'id,day\n1,03-04-2026\n', 'day 0-0-year'],
    ['the month before the day', 'a.csv', 'id,day\n1,13/04/2026\n2,02/04/2026\n', 'id,day\n1,04/13/2026\n', 'day 0/day/year'],
    ['other days of the same form', 'a.csv', 'id,day\n1,13.4.2026\n2,2.4.2026\n', 'id,day\n1,28.12.2025\n2,1.1.2026\n', null],
    ['an amount of four digits', 'a.csv', 'id,n\n1,5.25\n', 'id,n\n1,1234.50\n', null],
    ['days that are not in order', 'a.csv', 'day,n\n2026-01-01,1\n2026-01-02,1\n', 'day,n\n2026-01-02,1\n2026-01-01,1\n', 'day not in order'],
    ['JSON with other entries', 'a.json', '{"a1":{"n":1},"a2":{"n":2}}', '{"b1":{"n":1},"b2":{"n":2},"b3":{"n":4}}', null],
    ['JSON with a new name', 'a.json', '{"id":1,"to":"x"}', '{"id":1,"to":"x","urgent":true}', '.urgent boolean'],
    ['JSON that is broken', 'a.json', '{"id":1}', '{"id":', 'not JSON'],
    ['a text with one more of the same', 'a.txt', 'open: a1, a2\n', 'open: a1, a2, a3, a4\n', null],
    ['a text with a new sentence', 'a.md', 'Weigh each parcel.\n', 'Weigh each parcel.\nAdd 250 g for glass.\n', 'a 0 a.'],
    ['an empty file', 'a.txt', 'x\n', '\n', 'empty'],
  ])('is compared: %s', (_, name, before, now, found) => expect(newShape(name, now, [before])).toBe(found));
});

describe('two results', () => {
  it('are the same without regard to line ends, space at the end and the order of names in JSON', () => {
    expect(comparable('a.txt', 'one  \r\ntwo\r\n\r\n')).toBe('one\ntwo');
    expect(difference({ 'a.json': '{"a":1,"b":[1,2]}' }, { 'a.json': '{\n "b": [1, 2],\n "a": 1 }\n' })).toBeNull();
    expect(difference({ 'a.json': '{"b":[1,2]}' }, { 'a.json': '{"b":[2,1]}' })).toMatchObject({ file: 'a.json' });
  });

  it('differ in a line, or in a file that only one has', () => {
    expect(difference({ a: 'x\ny' }, { a: 'x' })).toEqual({ file: 'a', line: 2, before: 'y', now: 'the end' });
    expect(difference({ a: 'x' }, {})).toEqual({ file: 'a', line: 0, before: 'written', now: 'not written' });
    expect(difference({}, { a: 'x' })).toEqual({ file: 'a', line: 0, before: 'not written', now: 'written' });
  });
});
