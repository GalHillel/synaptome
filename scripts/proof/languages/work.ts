import { sha256 } from './set.ts';

export interface WorkRequest { id: string; language: string; style: string; text: string; expect: string[] }

export const LIBRARIES = [200, 600, 1000];

export const libraryHash = (skills: { id: string; description: string }[]) => sha256(skills.map((s) => `${s.id}\t${s.description}`).sort().join('\n'));

export function workGroups(asked: { language: string; id: string; expect: string[] }[]): Record<string, { requests: number; ids: string }> {
  const groups = Map.groupBy(asked, (a) => `${a.expect.length ? 'work' : 'none'} ${a.language}`);
  return Object.fromEntries([...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, of]) => [name, { requests: of.length, ids: sha256(of.map((a) => `${a.id} ${[...a.expect].sort().join(' ')}`).sort().join('\n')) }]));
}
