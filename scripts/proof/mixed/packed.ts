import fs from 'node:fs';
import type { MixedTask } from './kit.ts';

type Files = Record<string, string>;
interface Kept extends Omit<MixedTask, 'files'> { project: string; add: Files; wrong: Files }
export interface PackedTask extends MixedTask { wrong: Files }

export function packedTasks(address: URL): PackedTask[] {
  const { projects, tasks } = JSON.parse(fs.readFileSync(address, 'utf8')) as { projects: Record<string, Files>; tasks: Kept[] };
  return tasks.map(({ project, add, ...task }) => ({ ...task, files: { ...projects[project], ...add } }));
}
