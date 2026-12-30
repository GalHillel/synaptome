const BAD = 'fail\\w*|errors?|errored|fatals?|crash\\w*|timed out|timeouts?';
const COUNTED = new RegExp(`(?<![\\w.:-])(\\d+)\\s+(?:\\w+\\s+){0,2}?(${BAD})\\b|\\b(${BAD})\\s*[:=]\\s*(\\d+)\\b`, 'gi');
const GRAVE = /\b(?:fatal|panic(?:ked)?|killed|segmentation fault|core dumped|out of memory|abort(?:ed|ing)?|traceback|unhandled|uncaught)\b/i;
const PASSED = /^\s*(?:[✓✔√]|ok\s+(?:\d+\b|\S+\s+[\d.(])|PASS\b)|\bPASSED\b|\.\.\. ok$/;

const counted = (line: string, some: string, none: string) => line.replace(COUNTED, (_, before, word, name, after) => `${Number(before ?? after) ? some : none} ${word ?? name}`);
const hasBad = (line: string) => counted(line, '\0', '').includes('\0');
const withoutZeros = (line: string) => line.replace(COUNTED, (all, before, _word, _name, after) => (Number(before ?? after) ? all : ''));

export const isGrave = (line: string): boolean => hasBad(line) || (!PASSED.test(line) && GRAVE.test(withoutZeros(line)));

export function shapeOf(line: string): string {
  if (PASSED.test(line) && !hasBad(line)) return 'passed';
  return counted(line.trim(), 'some', 'no').replace(/\bhttps?:\/\/\S+/g, '#').replace(/(?:^|(?<=[\s'"(=\[]))[\w.@~-]*(?:[\\/:][\w.@~-]+)+/g, '#').replace(/[0-9a-f]{7,}\b|\d+/gi, '#').replace(/(?:#[.,:/-]?)+/g, '#');
}
