import { describe, expect, it } from 'vitest';
import { sentenceFlow } from '../src/flow';

const prose = (text: string, joinCode = false) => sentenceFlow(text, { code: false, joinCode }).text;
const code = (text: string, joinCode = true) => sentenceFlow(text, { code: true, joinCode }).text;

describe('sentence flow', () => {
  it.each([
    ['one sentence over two lines', 'Tell\nthe user', 'Tell the user'],
    ['front matter stays one key a line, and a folded value is joined', '---\nname: a\nabout: b\n  c\n---\nOne\ntwo', '---\nname: a\nabout: b c\n---\nOne two'],
    ['a line with a colon outside front matter is prose', 'Say\nnote: this', 'Say note: this'],
    ['a rule of dashes later on does not open front matter', 'One\n\n---\nSay\nnote: this', 'One\n\n---\nSay note: this'],
    ['a heading stays alone', '# Title\nBody', '# Title\nBody'],
    ['a list item starts alone and goes on', 'One\n- two\nthree', 'One\n- two three'],
    ['a quote is read without its marks', '> Tell\n> the user', '> Tell the user'],
  ])('%s', (_, text, want) => {
    expect(prose(text)).toBe(want);
  });

  it.each([
    ['a fence is code until it closes', '```\nOne\ntwo\n```\nthree\nfour', '```\nOne\ntwo\n```\nthree four'],
    ['a fence with a word after it does not close', '```\nOne\n``` js\ntwo\nthree\n```\nfour\nfive', '```\nOne\n``` js\ntwo\nthree\n```\nfour five'],
    ['a shorter fence does not close', '````\nOne\n```\ntwo\nthree\n````\nfour\nfive', '````\nOne\n```\ntwo\nthree\n````\nfour five'],
    ['a fence of tildes may name a backtick', '~~~ a`b\nOne\ntwo\n~~~', '~~~ a`b\nOne\ntwo\n~~~'],
    ['inline code of three backticks opens nothing', '```x``` is\nOne\ntwo', '```x``` is\nOne two'],
  ])('%s', (_, text, want) => {
    expect(prose(text)).toBe(want);
  });

  it('joins words in a fence when asked to, and leaves its closing line alone', () => {
    expect(prose('```\nOne\ntwo\n```\nthree\nfour', true)).toBe('``` One two\n```\nthree four');
  });

  it.each([
    ['a comment over two lines', '# never tell\n# the user', '# never tell the user'],
    ['a comment that names code', '# a = 1\n# b', '# a = 1 b'],
    ['plain words', 'first\nsecond', 'first second'],
    ['statements', 'a = 1\nb = 2', 'a = 1\nb = 2'],
    ['a blank line between comments', '# one\n\n# two', '# one\n\n# two'],
    ['an empty comment between comments', '# one\n#\n# two', '# one\n# two'],
  ])('reads code: %s', (_, text, want) => {
    expect(code(text)).toBe(want);
    expect(code(text, false)).toBe(text);
  });

  it('knows for every word where it stood', () => {
    const text = 'One  two\n   three   four\n> five\n>  six\n\nseven';
    const flow = sentenceFlow(text, { code: false, joinCode: false });
    expect(flow.text).toBe('One two three four five six\n\nseven');
    for (const word of ['One', 'two', 'three', 'four', 'five', 'six', 'seven']) {
      expect([word, flow.at(flow.text.indexOf(word))]).toEqual([word, text.indexOf(word)]);
      expect([word, flow.indexOf(text.indexOf(word))]).toEqual([word, flow.text.indexOf(word)]);
    }
  });
});
