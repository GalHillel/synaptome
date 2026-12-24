import { expect, it } from 'vitest';
import { DEFAULT_SETTINGS, type FetchedFile } from '@synaptome/core';
import { auditPackage } from '../src/index';

const file = (path: string, content: string): FetchedFile => ({ path, content, size: Buffer.byteLength(content) });
const entry = file('SKILL.md', '---\nname: notes\ndescription: Write clear release notes from a list of merged changes.\n---\n# Notes\n\nPlain.\n');

it('audits 256 KB of hostile input in well under a second', () => {
  const size = 256 * 1024;
  const fill = (unit: string) => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
  for (const text of ['\n', '?', '[a](https://x/?', 'rm -r', 'r', 'dd if=', 'curl ', 'a ', '\\u0049', '<important>', 'ignore ', 'שלח ', '"', '" "', '```!', '\u200d', 'e\u0301'].map(fill)) {
    const hostile = file('notes.md', `[a](https://x/${text}`);
    let fastest = Infinity;
    for (let attempt = 0; attempt < 3 && fastest >= 1000; attempt++) {
      const start = performance.now();
      auditPackage({ kind: 'skill', files: [entry, hostile], settings: structuredClone(DEFAULT_SETTINGS) as any });
      fastest = Math.min(fastest, performance.now() - start);
    }
    expect(fastest, JSON.stringify(text.slice(0, 12))).toBeLessThan(1000);
  }
});
