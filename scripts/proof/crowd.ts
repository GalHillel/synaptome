#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export interface CrowdSkill { source: string; commit: string; folder: string; name: string; files: Record<string, string> }

const AT_ONCE = 4;
const TRIES = 4;

export async function placeCrowd(skills: CrowdSkill[], read: (address: string) => Promise<Buffer>, target: string): Promise<number> {
  const files = skills.flatMap(({ source, commit, folder, name, files }) => Object.entries(files).map(([file, sha256]) => {
    const place = path.resolve(target, name, file);
    if (!/^[a-z0-9-]+$/.test(name) || !place.startsWith(path.resolve(target, name) + path.sep)) throw new Error(`"${name}/${file}" is not a place inside a skill`);
    return { address: `${source}/${commit}/${folder}/${file}`, sha256, place };
  }));
  const left = files.values();
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (const { address, sha256, place } of left) {
      const content = await read(address);
      const found = crypto.createHash('sha256').update(content).digest('hex');
      if (found !== sha256) throw new Error(`${address} is not the file that was chosen: ${found}`);
      fs.mkdirSync(path.dirname(place), { recursive: true });
      fs.writeFileSync(place, content);
    }
  }));
  return files.length;
}

export async function download(address: string, waitMs = 5_000): Promise<Buffer> {
  for (let left = TRIES - 1; ; left--) {
    const r = await fetch(`https://raw.githubusercontent.com/${address.split('/').map(encodeURIComponent).join('/')}`, { signal: AbortSignal.timeout(60_000) });
    if (r.ok) return Buffer.from(await r.arrayBuffer());
    if (r.status < 500 || !left) throw new Error(`${address} could not be read: ${r.status}`);
    await setTimeout(waitMs * (TRIES - left));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [list, target] = process.argv.slice(2);
  if (!list || !target) throw new Error('usage: node scripts/proof/crowd.ts <list.json> <new folder>');
  const { skills } = JSON.parse(fs.readFileSync(list, 'utf8')) as { skills: CrowdSkill[] };
  process.stdout.write(`${skills.length} skills with ${await placeCrowd(skills, (address) => download(address), target)} files\n`);
}
