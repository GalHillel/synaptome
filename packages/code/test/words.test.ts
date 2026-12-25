import { describe, expect, it } from 'vitest';
import { askedWords, isName, lastName, namesIn, wordsOf } from '../src/words';

describe('the words of code', () => {
  it.each([
    ['HandlerStack', ['handlerstack', 'handler', 'stack']],
    ['parse_HTTPRequest2', ['parse_httprequest2', 'parse', 'http', 'request', '2']],
    ['open files, classes and queries', ['open', 'file', 'class', 'and', 'query']],
    ['status bus this', ['status', 'bus', 'this']],
    ['בדיקת תשלום', ['בדיקת', 'תשלום']],
    ['読み込み', ['読み', 'み込', '込み']],
    ['  ', []],
  ])('split %s into names and parts', (text, words) => {
    expect(wordsOf(text)).toEqual(words);
  });

  it('leave out the small words of a question, unless there are no others', () => {
    expect(askedWords('Where is the login form, and why does it fail?')).toEqual(['login', 'form', 'fail']);
    expect(askedWords('what is it')).toEqual(['what', 'is', 'it']);
  });

  it('tell a name from a sentence', () => {
    for (const name of ['getUser', 'Client.send', 'std::vector', 'read_file()', '$store', 'A#b', 'p->next', 'Shop\\Order']) expect(isName(name), name).toBe(true);
    for (const text of ['login', 'where is getUser', 'a, b', '']) expect(isName(text), text).toBe(false);
    expect(['getUser', 'Client.send()', 'std::vector', 'p->next', 'Shop\\Order'].map(lastName)).toEqual(['getUser', 'send', 'vector', 'next', 'Order']);
    expect(namesIn('why does readHeads call sqlite_open twice, readHeads? Ask Dana')).toEqual(['readHeads', 'sqlite_open']);
  });
});
