import { afterEach, describe, expect, it, vi } from 'vitest';
import { estimateTokens } from '@synaptome/core';
import { isOpen, leanRule } from '../src/lean';

afterEach(() => vi.unstubAllEnvs());

const OPEN = [
  'build me a small web page that shows the opening hours', 'I need a CLI that converts csv to json', 'can you make a dark mode toggle?',
  'we want users to be able to export their data', 'write a script that cleans old logs', "I'd like a dashboard with three charts",
  'let me filter orders by status', 'there should be a way to undo a delete', 'new feature: remember the last opened file',
  'The converter only knows flat lists. Please add numbered lists.', 'Add a check that stops when the input is wrong',
  'תבנה לי דף נחיתה', 'תוסיף אפשרות לייצא לאקסל', 'אני צריך סקריפט שמגבה את התיקייה', 'צור טופס הרשמה עם בדיקה של אימייל',
];
const NARROW = [
  'fix the failing test in cart.test.ts', 'rename getUser to loadUser', 'why does build fail on windows?', 'explain how the router works',
  'review my last commit', 'change the timeout to 30 seconds', 'what does createStore do', 'is there a way to add plugins?',
  'the add function returns a string, it should be a number', 'how do I create a new migration', 'TypeError: cannot read properties of undefined in build.js',
  'Read src and change nothing. Write answer.json with the sums.', 'Write answer.json with the number of errors', 'I need to understand how the export works', '',
  'תתקן את הבאג בחישוב המע"מ', 'למה הבנייה נכשלת?', 'הסבר לי את הקוד של create', 'הפונקציה `holdFee` צריכה להיקרא מעכשיו `storageCharge`',
];

describe('a request for something new', () => {
  it('is told from a change, a question and a job to run, in English and in Hebrew', () => {
    expect(OPEN.filter((text) => !isOpen(text))).toEqual([]);
    expect(NARROW.filter((text) => isOpen(text))).toEqual([]);
  });

  it('is judged by its beginning, however long it is', () => {
    expect(isOpen(`Fix the total. ${'It is off by one. '.repeat(3000)} Add a page.`)).toBe(false);
    expect(isOpen(`${'word '.repeat(100_000)} add a page`)).toBe(false);
  });

  it('gets the same short rule once in a session', () => {
    const rule = leanRule(OPEN[0], {})!;
    expect(estimateTokens(rule.text)).toBeLessThanOrEqual(400);
    expect(leanRule(OPEN[1], {})).toEqual(rule);
    expect(leanRule(OPEN[1], rule.sent)).toBeNull();
    expect(leanRule(NARROW[0], {})).toBeNull();
  });

  it('gets the rule or one sentence with every first request where that is measured', () => {
    const rule = leanRule(OPEN[0], {})!;
    vi.stubEnv('SYNAPTOME_LEAN', 'always');
    expect(leanRule(NARROW[0], {})).toEqual(rule);
    expect(leanRule(NARROW[0], rule.sent)).toBeNull();
    vi.stubEnv('SYNAPTOME_LEAN', 'sentence');
    for (const text of [OPEN[0], NARROW[0]]) expect(leanRule(text, {})!.text).toMatch(/^Write the simplest code[^.]*\.$/);
  });
});
