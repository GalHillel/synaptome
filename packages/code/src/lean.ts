import type { Named } from './parts';

const KEY = 'lean';
const FIRST_CHARACTERS = 400;
const RULE = `How to reach a complete result with little work. The words of the request go first.
- Before you write, read the code you will change, what calls it, its tests, and what the documents of the project say about it. Read several files with one command.
- Use the first of these that fits: something the project already has, the language or platform, an installed package, a few new lines. Look for a helper before you write one.
- Add nothing that nobody asked for: no extra options, layers, settings, files or packages.
- Never save on checks of input from outside, clear errors, keeping data when something fails, security, accessibility, anything that the request or the documents ask for, or a place that the change has to reach.
- New logic in a project with tests gets one small test.
- Stop when it works. End with at most three lines: what is done, what was left out, what was not checked.`;
const SENTENCE = 'Write the simplest code that solves the task completely.';

const LETTER = '[\\p{L}\\p{N}_-]';
const anyOf = (words: string[], start = `(?<!${LETTER})`) => new RegExp(`${start}(?:${words.join('|')})(?!${LETTER})`, 'giu');
const makes = () => anyOf([
  'add|adding|build|create|develop|implement|introduce|extend|give|make (?:me|us|an?)|write|set up|design|support|needs?(?! to )|wants?(?! to )|(?:would|i\'d|we\'d) like(?! to )|new feature|feature request|let (?:us|users|people|me|them)|there should be',
  'תוסיפו?|תוסיף|הוסיפו?|הוסף|להוסיף|תבנו|תבנה|בנו|בנה|לבנות|צרו|צור|תיצרו|תיצור|ליצור|תכתבו|תכתוב|כתבו|כתוב|לכתוב|תעש[וה] ל(?:י|נו)|תכינו|תכין|הכינו|הכן|להכין|תממשו?|ממשו?|לממש',
  '(?:צריך|צריכה|צריכים|רוצה|רוצים)(?! ל)|יכולת|תמיכה ב',
], `(?<!${LETTER}|\\bthe )`);
const changes = () => anyOf([
  'answer|bump|change|compare|correct|debug|delete|describe|explain|find|fix|look (?:at|into)|move|read|refactor|remove|rename|repair|replace|review|run|show me|summari[sz]e|tell me|translate|update|upgrade|work out',
  'fail(?:s|ed|ing|ure)?|errors?|bugs?|broken|wrong|crash(?:es|ed)?|complain(?:s|ts?)?|cannot|can\'t|doesn\'t|does not|never|not work(?:ing)?|should be(?:come| called)|stops?',
  'תקנו|תתקנו|תתקן|תקן|לתקן|שנו|שנה|תשנו|תשנה|לשנות|מחקו?|תמחקו?|למחוק|הסירו?|הסר|תסירו?|להסיר|הסבירו?|הסבר|תסבירו?|תסביר|להסביר|הריצו?|הרץ|תריצו?|תריץ|להריץ|בדקו|בדוק|תבדקו|תבדוק|לבדוק|סקרו|סקור|תסקרו|תסקור',
  'קראו|קרא|תקראו|תקרא|החליפו?|החלף|תחליפו?|תחליף|להחליף|עדכנו?|עדכן|תעדכנו?|תעדכן|לעדכן|להיקרא|נכשל(?:ת|ים|ות)?|נופל(?:ת|ים|ות)?|שגוי(?:ה|ים|ות)?|מתלוננ(?:ים|ות)|שגיאה|שגיאות|באג|באגים|תקלה|לא עובד(?:ת|ים|ות)?',
]);
const ASKED = 'what|where|which|who|why|how|when|does|do|is|are|did|should|למה|מה|איפה|איך|מי|מתי|האם|כמה|איזה|איזו';
const asks = () => new RegExp(`^(?:${ASKED})(?!${LETTER})|(?<=[.!?:\\n]\\s*)(?:${ASKED})(?!${LETTER})(?=[^.!?\\n]*\\?)`, 'giu');
const DATA = /^(?:(?! in | ב-)[^.\n]){0,90}?[\p{L}\p{N}_-]+\.(?:json|txt|csv|tsv|md|ya?ml|log)(?![\p{L}\p{N}])/iu;

export function isOpen(request: string): boolean {
  const text = request.trim().slice(0, FIRST_CHARACTERS);
  const make = text.matchAll(makes()).next().value;
  if (!make || DATA.test(text.slice(make.index))) return false;
  return ![changes, asks].some((words) => (text.matchAll(words()).next().value?.index ?? Infinity) < make.index);
}

export function leanRule(request: string, sent: Record<string, string>): Named | null {
  const measured = process.env.SYNAPTOME_LEAN;
  if (KEY in sent || !(measured || isOpen(request))) return null;
  return { text: measured === 'sentence' ? SENTENCE : RULE, sent: { [KEY]: '1' } };
}
