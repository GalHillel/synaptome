#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type Segments, segments } from './protocols.ts';
import type { Turn } from './recorder.ts';

export type Count = (text: string) => Promise<number>;
export type Layout = (body: unknown) => Promise<string>;
export interface Sources extends Record<keyof Segments, number> { format: number; output: number }
export interface MeteredTurn { n: number; session: string; agent: string; input: number; cacheRead: number; cacheWrite: number; sources: Sources; ms: number }
export interface MeteredSession { session: string; turns: number; agents: number; total: number; input: number; cacheRead: number; cacheWrite: number; sources: Sources; ms: number; unmetered: number }

const none = (): Sources => ({ fixed: 0, conversation: 0, toolOutput: 0, format: 0, output: 0 });
const short = (text: string) => crypto.createHash('sha256').update(text).digest('hex').slice(0, 8);

async function laidOut(body: any, size: (body: unknown) => Promise<number>): Promise<Record<keyof Segments, number>> {
  const messages: any[] = body.messages ?? [];
  const rules = messages.filter((m) => m.role === 'system' || m.role === 'developer');
  const [whole, quiet, fixed] = await Promise.all([
    size(body),
    size({ ...body, messages: messages.map((m) => (m.role === 'tool' ? { ...m, content: '' } : m)) }),
    size({ ...body, messages: [...rules, { role: 'user', content: '' }] }),
  ]);
  return { fixed, conversation: quiet - fixed, toolOutput: whole - quiet };
}

export async function meter(folder: string, count: Count, layout?: Layout): Promise<{ turns: MeteredTurn[]; sessions: MeteredSession[] }> {
  const records: Turn[] = fs.readFileSync(path.join(folder, 'turns.jsonl'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const counted = new Map<string, Promise<number>>();
  const tokens = (text: string) => {
    if (!text) return 0;
    const key = short(text) + text.length;
    if (!counted.has(key)) counted.set(key, count(text));
    return counted.get(key)!;
  };
  const turns: MeteredTurn[] = [];
  const sessions = new Map<string, MeteredSession>();
  const agents = new Map<string, Set<string>>();
  for (const r of records.filter((x) => x.protocol && !x.blocked).sort((a, b) => a.n - b.n)) {
    const s = sessions.get(r.session) ?? { session: r.session, turns: 0, agents: 0, total: 0, input: 0, cacheRead: 0, cacheWrite: 0, sources: none(), ms: 0, unmetered: 0 };
    sessions.set(r.session, s);
    s.ms += r.ms;
    if (!r.use) {
      s.unmetered++;
      continue;
    }
    const body = JSON.parse(fs.readFileSync(path.join(folder, `${String(r.n).padStart(6, '0')}.body`), 'utf8'));
    const parts = segments(r.protocol!, body);
    const { fixed, conversation, toolOutput } = layout && r.protocol === 'chat'
      ? await laidOut(body, async (b) => tokens(await layout(b)))
      : { fixed: await tokens(parts.fixed), conversation: await tokens(parts.conversation), toolOutput: await tokens(parts.toolOutput) };
    const sources: Sources = { fixed, conversation, toolOutput, format: r.use.input - fixed - conversation - toolOutput, output: r.use.output };
    const agent = short(parts.fixed);
    turns.push({ n: r.n, session: r.session, agent, input: r.use.input, cacheRead: r.use.cacheRead, cacheWrite: r.use.cacheWrite, sources, ms: r.ms });
    agents.set(r.session, (agents.get(r.session) ?? new Set()).add(agent));
    s.turns++;
    s.total += r.use.input + r.use.output;
    s.input += r.use.input;
    s.cacheRead += r.use.cacheRead;
    s.cacheWrite += r.use.cacheWrite;
    for (const k of Object.keys(sources) as (keyof Sources)[]) s.sources[k] += sources[k];
  }
  for (const s of sessions.values()) s.agents = agents.get(s.session)?.size ?? 0;
  return { turns, sessions: [...sessions.values()] };
}

export function modelServerCount(server: string): Count {
  return async (text) => {
    const r = await fetch(`${server.replace(/\/$/, '')}/tokenize`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: text }) });
    if (!r.ok) throw new Error(`the model server could not count tokens: ${r.status}`);
    return ((await r.json()) as { tokens: unknown[] }).tokens.length;
  };
}

export function modelServerLayout(server: string): Layout {
  return async (body) => {
    const r = await fetch(`${server.replace(/\/$/, '')}/apply-template`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`the model server could not lay out a request: ${r.status}`);
    return ((await r.json()) as { prompt: string }).prompt;
  };
}

export async function deviation(folder: string, server: string): Promise<{ checked: number; worst: number }> {
  const count = modelServerCount(server);
  const layout = modelServerLayout(server);
  let checked = 0;
  let worst = 0;
  for (const line of fs.readFileSync(path.join(folder, 'turns.jsonl'), 'utf8').split('\n').filter(Boolean)) {
    const r: Turn = JSON.parse(line);
    if (r.protocol !== 'chat' || !r.use?.input) continue;
    const expected = await count(await layout(JSON.parse(fs.readFileSync(path.join(folder, `${String(r.n).padStart(6, '0')}.body`), 'utf8'))));
    worst = Math.max(worst, Math.abs(expected - r.use.input) / r.use.input);
    checked++;
  }
  return { checked, worst };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const option = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1]; };
  const folder = option('folder');
  const server = option('server');
  if (!folder || !server) throw new Error('usage: node scripts/proof/meter.ts --folder <folder of the recorder> --server <address of the model server>');
  const result = await meter(path.resolve(folder), modelServerCount(server), modelServerLayout(server));
  fs.writeFileSync(path.join(folder, 'metered.json'), `${JSON.stringify(result, null, 1)}\n`);
  const check = await deviation(path.resolve(folder), server);
  console.table(result.sessions.map(({ sources, ...s }) => ({ ...s, ...sources })));
  process.stdout.write(`largest difference between the reported input and the model's own tokenizer: ${(check.worst * 100).toFixed(2)}% in ${check.checked} requests\n`);
  if (!check.checked) process.stderr.write('no request could be compared with the tokenizer of the model\n');
  if (!check.checked || check.worst > 0.02) process.exitCode = 1;
}
