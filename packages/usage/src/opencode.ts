import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { type Call, KINDS, type Reading, count } from './row';

interface Row { session: string; project: string | null; parent: string | null; started: number; message: string; about: string; used: string }

const HAS_TABLE = "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?";
const SESSION = 's.id session, s.directory project, s.parent_id parent, s.time_created started';
const STEPS = `SELECT ${SESSION}, m.id message, m.data about, p.data used FROM part p JOIN message m ON m.id = p.message_id JOIN session s ON s.id = m.session_id
  WHERE octet_length(p.data) < 5000 AND p.data LIKE '%"step-finish"%' ORDER BY p.id`;
const MESSAGES = `SELECT ${SESSION}, m.id message, m.data about, m.data used FROM session_message m JOIN session s ON s.id = m.session_id WHERE m.type = 'assistant' ORDER BY m.seq`;

function callIn(row: Row): Call | null {
  const used = JSON.parse(row.used);
  if (used.type && used.type !== 'step-finish') return null;
  if (!used.tokens) return null;
  const about = JSON.parse(row.about);
  const { input, output, reasoning, cache } = used.tokens;
  const thought = count(reasoning);
  const call: Call = {
    host: 'opencode', session: row.session, project: row.project, at: new Date(about.time.created).toISOString(), model: about.modelID ?? about.model?.id ?? null,
    input: count(input), cacheRead: count(cache?.read), cacheWrite: count(cache?.write), longWrite: null, output: count(output) + thought, reasoning: thought,
    helper: row.parent !== null, cost: used.cost > 0 ? used.cost : null,
  };
  return KINDS.some((kind) => call[kind]) ? call : null;
}

function callsIn(db: DatabaseSync, skipped: () => void): Call[] {
  const has = (table: string) => Boolean(db.prepare(HAS_TABLE).get(table));
  const forms = [...(has('part') && has('message') ? [STEPS] : []), ...(has('session_message') ? [MESSAGES] : [])];
  if (!forms.length || !has('session')) throw new Error('it has another form than the versions that are known');
  const once = new Map<string, { call: Call; started: number }>();
  for (const form of forms) {
    const steps = new Map<string, number>();
    for (const row of db.prepare(form).iterate() as Iterable<any>) {
      try {
        const call = callIn(row);
        if (!call) continue;
        const step = steps.get(row.message) ?? 0;
        steps.set(row.message, step + 1);
        const same = JSON.stringify([call.at, call.model, step, ...KINDS.map((kind) => call[kind])]);
        const known = once.get(same);
        if (!known || row.started < known.started) once.set(same, { call, started: row.started });
      } catch {
        skipped();
      }
    }
  }
  return [...once.values()].map(({ call }) => call);
}

export function openCodeFiles(env: NodeJS.ProcessEnv, personHome: string): string[] {
  const folder = path.join(env.XDG_DATA_HOME || path.join(personHome, '.local', 'share'), 'opencode');
  if (env.OPENCODE_DB) return [path.resolve(folder, env.OPENCODE_DB)].filter((file) => fs.existsSync(file));
  if (!fs.statSync(folder, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs.readdirSync(folder).filter((name) => /^opencode(?:-[\w.-]+)?\.db$/.test(name)).sort().map((name) => path.join(folder, name));
}

export function readOpenCode(files: string[]): Reading {
  const calls: Call[] = [];
  const warnings: string[] = [];
  let skippedLines = 0;
  for (const file of files) {
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(file, { readOnly: true, timeout: 2000 });
      calls.push(...callsIn(db, () => skippedLines++));
    } catch (error) {
      warnings.push(`${file} could not be read: ${(error as Error).message}`);
    } finally {
      db?.close();
    }
  }
  return { calls, files: files.length, skippedLines, warnings };
}
