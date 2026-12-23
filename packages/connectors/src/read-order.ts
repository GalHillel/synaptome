import { CODE_FILE, LICENCE_FILE } from '@synaptome/core';

const ENTRY = /^(SKILL\.md|server\.json|(\.claude-plugin\/)?plugin\.json|(hooks\/)?hooks\.json|README\.md)$/i;
const DOCUMENTATION = /\.(md|mdx|markdown|txt|rst|adoc|csv|tsv|svg|html?|css)$/i;

const rank = (file: string) => (ENTRY.test(file) || LICENCE_FILE.test(file) ? 0 : CODE_FILE.test(file) || !DOCUMENTATION.test(file) ? 1 : 2);

export function inReadOrder<T>(files: T[], pathOf: (file: T) => string): T[] {
  return files.map((file, i) => ({ file, i, rank: rank(pathOf(file)) })).sort((a, b) => a.rank - b.rank || a.i - b.i).map((x) => x.file);
}
