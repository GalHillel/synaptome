import { type Sys, nowIso } from '@synaptome/core';
import { candidates, eligibleWhere } from './candidates';

const MOST_SENTENCES = 10;
const MOST_PARTS = 24;
const PART_LENGTH = 700;
const SHORTEST_PART = 40;
const SHORTEST_SENTENCE = 15;
const WEIGHTS = { head: 9, sentence: 12.6, part: 9, parts: 8.1, words: 4.2, length: 1.2 };
const WORD_DECAY = 8;
const CLOSER_LOOK = 200;
const MOST_DETAILS = 2000;
const PARTS_GIVEN = 3;

export interface SkillText {
  name: string;
  description: string;
  body: string;
}

export interface MeaningMatch {
  capabilityId: string;
  score: number;
  sentence: number;
  part: number;
  parts: number[];
}

export interface SkillPart {
  text: string;
  title: string;
  from: number;
  to: number;
}

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

const linesOnly = (text: string) => text.replace(/[^\n]+/g, ' ');

export function partsOf(body: string): SkillPart[] {
  const lines = body
    .replace(/```[\s\S]*?(```|$)/g, linesOnly)
    .replace(/<!--[\s\S]*?-->/g, linesOnly)
    .replace(/\]\([^)]*\)/g, (link) => `]${link.replace(/[^\n]+/g, '')}`)
    .split('\n');
  const parts: SkillPart[] = [];
  let title = '';
  let now = '';
  let from = 0;
  const close = (to: number) => {
    const text = flat(now);
    if (text.length > SHORTEST_PART) parts.push({ text, title, from, to });
    from = to;
  };
  lines.forEach((line, i) => {
    const heading = /^#{1,6}\s+(.*)/.exec(line);
    if (heading) {
      close(i);
      title = heading[1].trim();
      now = `${title}. `;
      return;
    }
    const words = line.replace(/^[\s>*|-]+/, '').trim();
    if (!words) return;
    now += `${words} `;
    if (now.length <= PART_LENGTH) return;
    close(i + 1);
    now = `${title}. `;
  });
  close(lines.length);
  return parts.slice(0, MOST_PARTS);
}

export function textsOf(skill: SkillText): { head: string; sentences: string[]; parts: string[] } {
  const description = flat(skill.description);
  const sentences = description.split(/(?<=[.!?;。！？؟।])\s*/).map(flat).filter((s) => s.length > SHORTEST_SENTENCE).slice(0, MOST_SENTENCES);
  return { head: `${skill.name.replace(/[-_]/g, ' ')}: ${description}`, sentences, parts: partsOf(skill.body).map((part) => part.text) };
}

export function packVectors(vectors: Float32Array[]): Buffer {
  const size = vectors[0]?.length ?? 0;
  const out = Buffer.alloc(vectors.length * (size + 4));
  vectors.forEach((vector, k) => {
    const largest = vector.reduce((most, x) => Math.max(most, Math.abs(x)), 0) || 1;
    out.writeFloatLE(largest / 127, k * (size + 4));
    vector.forEach((x, i) => out.writeInt8(Math.round((x / largest) * 127), k * (size + 4) + 4 + i));
  });
  return out;
}

export function closeness(packed: Uint8Array, request: Float32Array): number[] {
  const size = request.length + 4;
  const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const values = new Int8Array(packed.buffer, packed.byteOffset, packed.byteLength);
  const out: number[] = [];
  for (let at = 0; at + size <= packed.byteLength; at += size) {
    let sum = 0;
    for (let i = 0; i < request.length; i++) sum += values[at + 4 + i] * request[i];
    out.push(sum * view.getFloat32(at, true));
  }
  return out;
}

const ABOUT = "c.name || char(10) || c.description || char(10) || COALESCE(c.content_hash, '')";

export interface Unread extends Omit<SkillText, 'body'> {
  id: string;
  about: string;
}

export function withoutMeaning(sys: Sys, model: string, limit: number): Unread[] {
  const { sql, params } = eligibleWhere(sys);
  return sys.db.all<Unread>(
    `SELECT c.id, c.name, c.description, ${ABOUT} about FROM capabilities c LEFT JOIN skill_meanings m ON m.capability_id = c.id AND m.model = ?
     WHERE ${sql} AND (m.about IS NULL OR m.about != ${ABOUT}) ORDER BY c.updated_at DESC, c.id LIMIT ?`,
    model, ...params, limit,
  );
}

export const meaningsKept = (sys: Sys, model: string) => sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM skill_meanings WHERE model = ?', model)!.n;

export async function learnMeaning(sys: Sys, model: string, skill: Unread, body: string, encode: (text: string) => Promise<Float32Array>): Promise<void> {
  const { head, sentences, parts } = textsOf({ ...skill, body });
  const vectors: Float32Array[] = [];
  for (const text of [head, ...sentences, ...parts]) vectors.push(await encode(text));
  sys.db.run(
    `INSERT INTO skill_meanings (capability_id, model, about, head, sentences, details, created_at) VALUES (?,?,?,?,?,?,?)
     ON CONFLICT(capability_id, model) DO UPDATE SET about = excluded.about, head = excluded.head, sentences = excluded.sentences, details = excluded.details, created_at = excluded.created_at`,
    skill.id, model, skill.about, packVectors(vectors.slice(0, 1)), sentences.length, packVectors(vectors.slice(1)), nowIso(),
  );
}

interface Details {
  sentences: number;
  details: Uint8Array;
}
interface Head {
  about: string;
  head: Uint8Array;
  rest?: Details;
}
interface Heads {
  version: string;
  known: Map<string, Head>;
  packed: Uint8Array;
}
const headsRead = new WeakMap<Sys, Map<string, Heads>>();

const STORED = 'FROM json_each(?) j CROSS JOIN skill_meanings m ON m.capability_id = j.value AND m.model = ?';

export const skillsVersion = (sys: Sys) => `${sys.db.get<{ n: number }>('SELECT n FROM skill_changes')!.n} ${eligibleWhere(sys).sql}`;

function headsOf(sys: Sys, model: string): Heads {
  const models = headsRead.get(sys) ?? new Map<string, Heads>();
  headsRead.set(sys, models);
  const version = skillsVersion(sys);
  const before = models.get(model);
  if (before?.version === version) return before;
  const { sql, params } = eligibleWhere(sys);
  const skills = sys.db.all<{ id: string; about: string }>(`SELECT c.id, ${ABOUT} about FROM capabilities c JOIN skill_meanings m ON m.capability_id = c.id AND m.model = ? WHERE ${sql}`, model, ...params);
  const known = new Map<string, Head>();
  const missing = new Map<string, string>();
  for (const { id, about } of skills) {
    const head = before?.known.get(id);
    if (head?.about === about) known.set(id, head);
    else missing.set(id, about);
  }
  if (missing.size)
    for (const { id, ...head } of sys.db.all<Head & { id: string }>(`SELECT m.capability_id id, m.about, m.head ${STORED}`, JSON.stringify([...missing.keys()]), model))
      if (missing.get(id) === head.about) known.set(id, head);
  const heads = { version, known, packed: Buffer.concat([...known.values()].map((h) => h.head)) };
  models.set(model, heads);
  return heads;
}

function readDetails(sys: Sys, model: string, known: Map<string, Head>, ids: string[]): void {
  const missing = () => ids.filter((id) => !known.get(id)!.rest);
  const kept = [...known.values()].filter((h) => h.rest);
  if (kept.length + missing().length > MOST_DETAILS) for (const h of kept) h.rest = undefined;
  const unread = missing();
  if (unread.length) for (const { id, ...rest } of sys.db.all<Details & { id: string }>(`SELECT m.capability_id id, m.sentences, m.details ${STORED}`, JSON.stringify(unread), model)) known.get(id)!.rest = rest;
}

export function notLearnedYet(sys: Sys, model: string, skills: { capabilityId: string }[]): Set<string> {
  if (!skills.length) return new Set();
  const { known } = headsOf(sys, model);
  return new Set(skills.map((s) => s.capabilityId).filter((id) => !known.has(id)));
}

export const readHeads = (sys: Sys, model: string): number => headsOf(sys, model).known.size;

const mean = (values: number[]) => values.reduce((sum, x) => sum + x, 0) / values.length;

export function knownByName(sys: Sys, names: string[]): Map<string, string> {
  const { sql, params } = eligibleWhere(sys);
  const rows = sys.db.all<{ id: string; name: string }>(`SELECT c.id, c.name FROM capabilities c WHERE c.name IN (SELECT value FROM json_each(?)) AND ${sql}`, JSON.stringify(names), ...params);
  return new Map(rows.map((c) => [c.id, c.name]));
}

export function learnedByName(sys: Sys, model: string, names: string[]): Map<string, string> {
  const { known } = headsOf(sys, model);
  return new Map([...knownByName(sys, names)].filter(([id]) => known.has(id)));
}

export function rankByMeaning(sys: Sys, model: string, request: Float32Array, terms: string[], limit: number, among?: { has(id: string): boolean }): MeaningMatch[] {
  const words = new Map(candidates(sys).search(terms, CLOSER_LOOK).map((id, place) => [id, (WEIGHTS.words * WORD_DECAY) / (WORD_DECAY + place)]));
  const { known, packed } = headsOf(sys, model);
  const heads = closeness(packed, request);
  const near = [...known.keys()]
    .map((id, k) => ({ id, similar: heads[k], score: WEIGHTS.head * heads[k] + (words.get(id) ?? 0) }))
    .filter(({ id }) => !among || among.has(id))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
    .slice(0, CLOSER_LOOK);
  readDetails(sys, model, known, near.map((n) => n.id));
  return near
    .flatMap(({ id, similar, score }) => {
      const row = known.get(id)!.rest;
      if (!row) return [];
      const all = closeness(row.details, request);
      const close = all.slice(row.sentences);
      const places = close.map((_, k) => k).sort((a, b) => close[b] - close[a]);
      const parts = places.map((k) => close[k]);
      const sentence = Math.max(similar, ...all.slice(0, row.sentences));
      const part = parts[0] ?? similar;
      const total = score + WEIGHTS.sentence * sentence + WEIGHTS.part * part + WEIGHTS.parts * (parts.length ? mean(parts.slice(0, 3)) : similar) - WEIGHTS.length * Math.log(1 + parts.length);
      return [{ capabilityId: id, score: total, sentence, part, parts: places.slice(0, PARTS_GIVEN) }];
    })
    .sort((a, b) => b.score - a.score || (a.capabilityId < b.capabilityId ? -1 : 1))
    .slice(0, limit);
}
