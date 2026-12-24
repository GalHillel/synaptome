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
}

const flat = (text: string) => text.replace(/\s+/g, ' ').trim();

function partsOf(body: string): string[] {
  const plain = body.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/<!--[\s\S]*?-->/g, ' ').replace(/\]\([^)]*\)/g, ']');
  const parts: string[] = [];
  let title = '';
  let now = '';
  for (const line of plain.split('\n')) {
    const heading = /^#{1,6}\s+(.*)/.exec(line);
    if (heading) {
      parts.push(now);
      title = heading[1];
      now = `${title}. `;
      continue;
    }
    now += `${line.replace(/^[\s>*|-]+/, '').trim()} `;
    if (now.length > PART_LENGTH) {
      parts.push(now);
      now = `${title}. `;
    }
  }
  return [...parts, now].map(flat).filter((part) => part.length > SHORTEST_PART).slice(0, MOST_PARTS);
}

export function textsOf(skill: SkillText): { head: string; sentences: string[]; parts: string[] } {
  const description = flat(skill.description);
  const sentences = description.split(/(?<=[.!?;。！？؟।])\s*/).map(flat).filter((s) => s.length > SHORTEST_SENTENCE).slice(0, MOST_SENTENCES);
  return { head: `${skill.name.replace(/[-_]/g, ' ')}: ${description}`, sentences, parts: partsOf(skill.body) };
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
  return Array.from({ length: Math.floor(packed.byteLength / size) }, (_, k) => {
    let sum = 0;
    for (let i = 0, at = k * size + 4; i < request.length; i++, at++) sum += view.getInt8(at) * request[i];
    return sum * view.getFloat32(k * size, true);
  });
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

const mean = (values: number[]) => values.reduce((sum, x) => sum + x, 0) / values.length;

export function rankByMeaning(sys: Sys, model: string, request: Float32Array, terms: string[], limit: number): MeaningMatch[] {
  const { sql, params } = eligibleWhere(sys);
  const words = new Map(candidates(sys).search(terms, CLOSER_LOOK).map((id, place) => [id, (WEIGHTS.words * WORD_DECAY) / (WORD_DECAY + place)]));
  const near = sys.db
    .all<{ id: string; head: Uint8Array }>(`SELECT c.id, m.head FROM capabilities c JOIN skill_meanings m ON m.capability_id = c.id AND m.model = ? WHERE ${sql} AND m.about = ${ABOUT}`, model, ...params)
    .map(({ id, head }) => {
      const [similar] = closeness(head, request);
      return { id, similar, score: WEIGHTS.head * similar + (words.get(id) ?? 0) };
    })
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1))
    .slice(0, CLOSER_LOOK);
  return near
    .map(({ id, similar, score }) => {
      const row = sys.db.get<{ sentences: number; details: Uint8Array }>('SELECT sentences, details FROM skill_meanings WHERE capability_id = ? AND model = ?', id, model)!;
      const all = closeness(row.details, request);
      const parts = all.slice(row.sentences).sort((a, b) => b - a);
      const sentence = Math.max(similar, ...all.slice(0, row.sentences));
      const part = parts[0] ?? similar;
      const total = score + WEIGHTS.sentence * sentence + WEIGHTS.part * part + WEIGHTS.parts * (parts.length ? mean(parts.slice(0, 3)) : similar) - WEIGHTS.length * Math.log(1 + parts.length);
      return { capabilityId: id, score: total, sentence, part };
    })
    .sort((a, b) => b.score - a.score || (a.capabilityId < b.capabilityId ? -1 : 1))
    .slice(0, limit);
}
