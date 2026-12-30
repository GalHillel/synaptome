import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

type Step = 'whole' | 'capsules' | 'definitions';

const KNOWN_FOR_MS = 36e5;
const folderOf = (home: string) => path.join(home, 'cache', 'large');
const fileOf = (home: string, project: string, step: Step) => path.join(folderOf(home), `${createHash('sha256').update(path.resolve(project)).digest('hex').slice(0, 24)}.${step}`);
const isRecent = (file: string) => (fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0) > Date.now() - KNOWN_FOR_MS;

export const isKnownLarge = (home: string, project: string, step: Step): boolean => isRecent(fileOf(home, project, step));

export function noteLarge(home: string, project: string, step: Step): void {
  const folder = folderOf(home);
  fs.mkdirSync(folder, { recursive: true });
  for (const name of fs.readdirSync(folder)) if (!isRecent(path.join(folder, name))) fs.rmSync(path.join(folder, name), { force: true });
  fs.writeFileSync(fileOf(home, project, step), '');
}
