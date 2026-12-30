import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isProjectFolder, projectFiles, readable, wholeProject } from '@synaptome/code';
import type { Files } from './sandbox';

const MOST_FILES = 200;
const MOST_NEW = 100;
const MOST_TEXT = 2 * 1024 * 1024;
const MOST_SAMPLES = 40;
const DAYS_KEPT = 30;
const DAY_MS = 864e5;
export const HOUR_MS = 36e5;
export const JOB_FILE = 'synaptome-job.mjs';

export interface Project { files: Files; closed: string[] }
export interface Sample {
  id: string; at: string; session: string; request: string;
  before: Project; refs: Record<string, string>; after?: Files | null;
  earlier?: string; widens?: string; written?: Files; differed?: boolean; doneBy?: string; untold?: boolean;
}

const realPlace = (project: string) => (fs.existsSync(project) ? fs.realpathSync.native(project) : path.resolve(project));
export const folderOf = (home: string, project: string) => path.join(home, 'capsules', createHash('sha256').update(realPlace(project)).digest('hex').slice(0, 16));
const samplesIn = (folder: string) => path.join(folder, 'samples');

export function save(file: string, value: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const part = `${file}.${process.pid}.part`;
  fs.writeFileSync(part, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(part, file);
}

const readBefore = new Map<string, string>();
const namesIn = (folder: string) => (fs.existsSync(folder) ? fs.readdirSync(folder).filter((name) => name.endsWith('.json')).sort() : []);

export async function readSamples(home: string, project: string): Promise<void> {
  const folder = samplesIn(folderOf(home, project));
  await Promise.all(namesIn(folder).map((name) => path.join(folder, name)).map(async (file) => {
    const text = await fs.promises.readFile(file, 'utf8').catch(() => null);
    if (text !== null) readBefore.set(file, text);
  }));
}

function textOnce(file: string): string {
  const text = readBefore.get(file) ?? fs.readFileSync(file, 'utf8');
  readBefore.delete(file);
  return text;
}

export function load<T>(folder: string): T[] {
  return namesIn(folder).flatMap((name) => {
    try {
      return [JSON.parse(textOnce(path.join(folder, name))) as T];
    } catch {
      return [];
    }
  });
}

interface InProject { name: string; size: number; stamp: string }

function filesIn(root: string, tooLarge?: () => void): InProject[] | null {
  if (!isProjectFolder(root)) return null;
  const { files, all } = projectFiles(root, MOST_FILES, wholeProject());
  if (!all) {
    tooLarge?.();
    return null;
  }
  const found = files.filter((name) => name !== JOB_FILE).map((name) => {
    const { size, mtimeMs, ctimeMs } = fs.statSync(path.join(root, name));
    return { name, size, stamp: `${size} ${mtimeMs} ${ctimeMs}` };
  });
  return found.reduce((sum, { size }) => sum + size, 0) <= MOST_TEXT ? found : null;
}

const textOf = (root: string, { name, size }: InProject) => readable(root, { place: name, size });
const closedOf = (files: InProject[], isClosed: (file: InProject) => boolean) => files.filter(isClosed).map(({ name, size }) => `${name} ${size}`);

export function readProject(root: string): Project | null {
  const files = filesIn(root);
  if (!files) return null;
  const texts = new Map(files.map((file) => [file.name, textOf(root, file)]));
  return { files: Object.fromEntries([...texts].filter((one): one is [string, string] => one[1] !== null)), closed: closedOf(files, ({ name }) => texts.get(name) === null) };
}

export function changesBetween(before: Project, after: Project): Files | null {
  const isSame = before.closed.join('\n') === after.closed.join('\n') && Object.keys(before.files).every((file) => file in after.files);
  return isSame ? Object.fromEntries(Object.entries(after.files).filter(([file, text]) => before.files[file] !== text)) : null;
}

type Stored = Omit<Sample, 'before'> & { closed: string[] };
type Seen = Record<string, { stamp: string; text: string | null }>;
const textsRead = new Map<string, Files>();
const seenIn = (folder: string) => path.join(folder, 'seen.json');

function textsKept(folder: string): (id: string) => boolean {
  const dir = path.join(folder, 'texts');
  const names = new Set(fs.existsSync(dir) ? fs.readdirSync(dir) : []);
  return (id) => names.has(`${id}.json`);
}

function seenOf(folder: string): Seen {
  try {
    const seen: Seen = JSON.parse(fs.readFileSync(seenIn(folder), 'utf8'));
    const isKept = textsKept(folder);
    return Object.fromEntries(Object.entries(seen).filter(([, { text }]) => text === null || isKept(text)));
  } catch {
    return {};
  }
}

function textAt(folder: string, id: string, name: string): string {
  const file = path.join(folder, 'texts', `${id}.json`);
  const texts: Files = textsRead.get(file) ?? JSON.parse(fs.readFileSync(file, 'utf8'));
  textsRead.set(file, texts);
  return texts[name];
}

const readWhenAsked = (folder: string, refs: Record<string, string>): Files =>
  Object.defineProperties({}, Object.fromEntries(Object.entries(refs).map(([name, id]) => [name, { enumerable: true, get: () => textAt(folder, id, name) }])));

const newId = (at: string) => `${at.replace(/\D/g, '')}-${randomBytes(3).toString('hex')}`;

export function lookAt(root: string, folder: string, tooLarge?: () => void): Pick<Sample, 'before' | 'refs'> | null {
  const files = filesIn(root, tooLarge);
  if (!files) return null;
  const seen = seenOf(folder);
  const isKnown = ({ name, stamp }: InProject) => seen[name]?.stamp === stamp;
  const fresh = files.filter((file) => !isKnown(file));
  const texts = fresh.slice(0, MOST_NEW).map((file) => ({ file, text: textOf(root, file) }));
  if (texts.length) {
    const id = newId(new Date().toISOString());
    save(path.join(folder, 'texts', `${id}.json`), Object.fromEntries(texts.flatMap(({ file, text }) => (text === null ? [] : [[file.name, text]]))));
    for (const { file: { name, stamp }, text } of texts) seen[name] = { stamp, text: text === null ? null : id };
    save(seenIn(folder), Object.fromEntries(files.filter(isKnown).map(({ name }) => [name, seen[name]])));
  }
  if (fresh.length > MOST_NEW) return null;
  const refs = Object.fromEntries(files.flatMap(({ name }) => (seen[name].text ? [[name, seen[name].text]] : [])));
  return { refs, before: { files: readWhenAsked(folder, refs), closed: closedOf(files, ({ name }) => seen[name].text === null) } };
}

export function samplesOf(folder: string): Sample[] {
  const isKept = textsKept(folder);
  const whole = load<Stored>(samplesIn(folder)).filter(({ refs }) => Object.values(refs).every(isKept));
  return whole.map(({ closed, ...stored }) => ({ ...stored, before: { files: readWhenAsked(folder, stored.refs), closed } }));
}

export function saveSample(folder: string, { before, ...sample }: Sample): void {
  save(path.join(samplesIn(folder), `${sample.id}.json`), { ...sample, closed: before.closed } satisfies Stored);
}

export const knowsSample = (home: string, project: string, id: string) => fs.existsSync(path.join(samplesIn(folderOf(home, project)), `${path.basename(id)}.json`));

export function startSample(folder: string, sample: Omit<Sample, 'id' | 'at'>): Sample {
  const at = new Date().toISOString();
  const kept = { ...sample, at, id: newId(at) };
  saveSample(folder, kept);
  return kept;
}

function forgetFiles(dir: string, isOld: (id: string, at: number, i: number) => boolean): void {
  if (!fs.existsSync(dir)) return;
  for (const [i, name] of fs.readdirSync(dir).sort().reverse().entries()) {
    const file = path.join(dir, name);
    if (isOld(path.parse(name).name, fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Infinity, i)) fs.rmSync(file, { force: true });
  }
}

export const hasOld = (samples: Sample[], needed: Set<string>): boolean =>
  samples.some(({ id, at }, i) => !needed.has(id) && (samples.length - i > MOST_SAMPLES || Date.parse(at) < Date.now() - DAYS_KEPT * DAY_MS));

export function forgetOldFiles(folder: string, needed: Set<string>): Sample[] {
  const isOld = (id: string, at: number, i: number) => !needed.has(id) && (i >= MOST_SAMPLES || at < Date.now() - DAYS_KEPT * DAY_MS);
  forgetFiles(samplesIn(folder), isOld);
  forgetFiles(path.join(folder, 'undo'), isOld);
  const kept = samplesOf(folder);
  const texts = new Set<string | null>([...kept.flatMap(({ refs }) => Object.values(refs)), ...Object.values(seenOf(folder)).map(({ text }) => text)]);
  forgetFiles(path.join(folder, 'texts'), (id, at) => !texts.has(id) && at < Date.now() - HOUR_MS);
  return kept;
}
