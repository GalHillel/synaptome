import path from 'node:path';
import { eachLine, filesIn } from './files';
import { costOf } from './prices';
import { type Call, type Reading, count } from './row';

interface Total { input: number; cached: number; written: number; output: number; reasoning: number }
interface Step { at: string; total: Total; model: string | null }
interface Session { id: string; file: string; project: string | null; parent: string | null; forkedAt: string; helper: boolean; steps: Step[] }

const NOTHING: Total = { input: 0, cached: 0, written: 0, output: 0, reasoning: 0 };
const PARTS = Object.keys(NOTHING) as (keyof Total)[];
const equal = (a: Total, b: Total) => PARTS.every((part) => a[part] === b[part]);

const totalIn = (usage: any): Total => ({
  input: count(usage.input_tokens), cached: count(usage.cached_input_tokens), written: count(usage.cache_write_input_tokens),
  output: count(usage.output_tokens), reasoning: count(usage.reasoning_output_tokens),
});

async function sessionIn(file: string, skipped: () => void): Promise<Session | null> {
  let session: Session | null = null;
  let model: string | null = null;
  await eachLine(file, (line) => {
    if (!/"(?:session_meta|turn_context|token_count)"/.test(line)) return;
    try {
      const { timestamp, type, payload } = JSON.parse(line);
      if (type === 'session_meta' && !session) {
        session = {
          id: payload.id, file, project: payload.cwd ?? null, parent: payload.forked_from_id ?? null, forkedAt: payload.timestamp ?? timestamp,
          helper: typeof payload.source === 'object' && payload.source !== null, steps: [],
        };
      } else if (type === 'turn_context') model = payload.model ?? model;
      else if (type === 'event_msg' && payload.type === 'token_count' && payload.info?.total_token_usage) session?.steps.push({ at: timestamp, total: totalIn(payload.info.total_token_usage), model });
    } catch {
      skipped();
    }
  });
  return session;
}

function copiedSteps(session: Session, parent: Session): number {
  const before = parent.steps.filter((step) => step.at <= session.forkedAt);
  let same = 0;
  while (same < before.length && same < session.steps.length && equal(before[same]!.total, session.steps[same]!.total)) same++;
  return same;
}

function callsOf(session: Session, copied: number): Call[] {
  let last = copied ? session.steps[copied - 1]!.total : NOTHING;
  return session.steps.slice(copied).flatMap(({ at, total, model }) => {
    if (equal(total, last)) return [];
    const isRestart = PARTS.some((part) => total[part] < last[part]);
    const from = isRestart ? NOTHING : last;
    last = total;
    const used = Object.fromEntries(PARTS.map((part) => [part, total[part] - from[part]])) as unknown as Total;
    const tokens = { input: Math.max(0, used.input - used.cached - used.written), cacheRead: used.cached, cacheWrite: used.written, longWrite: null, output: used.output };
    return [{ host: 'codex', session: session.id, project: session.project, at, model, ...tokens, reasoning: used.reasoning, helper: session.helper, cost: costOf(model, tokens) }];
  });
}

export async function readCodex(homes: string[]): Promise<Reading> {
  const warnings: string[] = [];
  let skippedLines = 0;
  const files = homes.flatMap((home) => ['sessions', 'archived_sessions'].flatMap((folder) => {
    const found = filesIn(path.join(home, folder), /^rollout-.*\.jsonl(?:\.zst)?$/);
    return found.filter((file) => !(file.endsWith('.zst') && found.includes(file.slice(0, -4))));
  }));
  const sessions = new Map<string, Session>();
  for (const file of files) {
    try {
      const session = await sessionIn(file, () => skippedLines++);
      if (session && !sessions.has(session.id)) sessions.set(session.id, session);
    } catch (error) {
      warnings.push(`${file} could not be read: ${(error as Error).message}`);
    }
  }
  const calls = [...sessions.values()].flatMap((session) => {
    const parent = session.parent ? sessions.get(session.parent) : undefined;
    if (session.parent && !parent && session.steps.length) warnings.push(`${session.file}: the session it was forked from is missing, so some calls may be counted twice`);
    return callsOf(session, parent ? copiedSteps(session, parent) : 0);
  });
  return { calls, files: files.length, skippedLines, warnings };
}
