import path from 'node:path';
import { eachLine, filesIn } from './files';
import { count } from './row';

export const START = 'fixed start';
export const PERSON = 'the person';
export const AGENT = 'the agent itself';
export const SUMMARY = 'summary of earlier work';
export const PROGRAM = 'added by the agent program';
const IMAGE_LENGTH = 6000;
const USUAL_TOKENS_PER_CHARACTER = 0.3;

export interface Carried { name: string; times: number; added: number; carried: number }
export interface Sources { sources: Carried[]; calls: number; files: number; skippedLines: number; warnings: string[] }

interface Part { name: string; length: number }
interface Step { id: string; at: string; context: number; output: number; said: number; parts: Part[]; isCut: boolean }

const lengthOf = (content: unknown): number => {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return content ? JSON.stringify(content).length : 0;
  return content.reduce((sum, part) => sum + (part?.type === 'image' ? IMAGE_LENGTH : lengthOf(part?.text ?? part?.thinking ?? part?.input ?? part?.content)), 0);
};

export function shareOut(tokens: number, lengths: number[]): number[] {
  const all = lengths.reduce((sum, length) => sum + length, 0);
  let seen = 0;
  let given = 0;
  return lengths.map((length) => {
    seen += length;
    const upTo = all ? Math.round((tokens * seen) / all) : 0;
    const mine = upTo - given;
    given = upTo;
    return mine;
  });
}

class Conversation {
  readonly steps: Step[] = [];
  private readonly tools = new Map<string, string>();
  private waiting: Part[] = [];
  private isCut = false;

  read(record: any): void {
    const { message } = record;
    if (record.type === 'system' && record.subtype === 'compact_boundary') {
      this.isCut = true;
      this.waiting = [];
    } else if (record.type === 'assistant' && message?.usage) this.answer(record);
    else if (record.type === 'attachment') this.waiting.push({ name: PROGRAM, length: lengthOf(record.attachment) });
    else if (record.type === 'user' && message) this.add(record);
  }

  private answer({ message, uuid, timestamp }: any): void {
    const { usage } = message;
    const context = count(usage.input_tokens) + count(usage.cache_read_input_tokens) + count(usage.cache_creation_input_tokens);
    if (!context) return;
    const id = message.id ?? uuid;
    let step = this.steps.at(-1);
    if (step?.id !== id) {
      step = { id, at: timestamp ?? '', context, output: 0, said: 0, parts: this.waiting, isCut: this.isCut };
      this.steps.push(step);
      this.waiting = [];
      this.isCut = false;
    }
    step!.output = Math.max(step!.output, count(usage.output_tokens));
    step!.said += lengthOf(message.content);
    for (const part of message.content ?? []) if (part?.type === 'tool_use') this.tools.set(part.id, part.name);
  }

  private add({ message, isMeta, isCompactSummary }: any): void {
    const other = isCompactSummary ? SUMMARY : isMeta ? PROGRAM : PERSON;
    if (!Array.isArray(message.content)) this.waiting.push({ name: other, length: lengthOf(message.content) });
    else for (const part of message.content) this.waiting.push({ name: part?.type === 'tool_result' ? (this.tools.get(part.tool_use_id) ?? 'unknown tool') : other, length: lengthOf([part]) });
  }
}

function rateOf(steps: Step[]): number {
  let tokens = 0;
  let length = 0;
  for (const [at, step] of steps.entries()) {
    const before = steps[at - 1];
    const more = before && !step.isCut ? step.context - before.context - before.output : 0;
    if (more <= 0) continue;
    tokens += more;
    length += step.parts.reduce((sum, part) => sum + part.length, 0);
  }
  return tokens && length ? tokens / length : USUAL_TOKENS_PER_CHARACTER;
}

function charge(steps: Step[], since: string, seen: Set<string>, sums: Map<string, Carried>): number {
  const rate = rateOf(steps);
  let held = new Map<string, number>();
  let start = 0;
  let calls = 0;
  const sumOf = (name: string) => sums.get(name) ?? sums.set(name, { name, times: 0, added: 0, carried: 0 }).get(name)!;
  for (const [at, step] of steps.entries()) {
    const before = steps[at - 1];
    const isNew = !seen.has(step.id) && step.at >= since;
    const parts = step.parts.filter(({ length }) => length > 0);
    const growth = before && !step.isCut ? step.context - before.context : -1;
    let given: number[];
    if (growth < 0) {
      held = new Map();
      const wanted = Math.round(rate * parts.reduce((sum, { length }) => sum + length, 0));
      start = before ? Math.min(start, step.context) : step.context - Math.min(wanted, step.context);
      held.set(START, start);
      if (!parts.length) parts.push({ name: before ? SUMMARY : START, length: 1 });
      given = shareOut(step.context - start, parts.map(({ length }) => length));
    } else {
      const isWhole = before!.output <= growth;
      if (isWhole && !parts.length) parts.push({ name: PROGRAM, length: 1 });
      const own = { name: AGENT, length: before!.said };
      given = isWhole ? [before!.output, ...shareOut(growth - before!.output, parts.map(({ length }) => length))] : shareOut(growth, [own, ...parts].map(({ length }) => length || 1));
      parts.unshift(own);
    }
    for (const [i, { name }] of parts.entries()) {
      held.set(name, (held.get(name) ?? 0) + given[i]!);
      if (!isNew) continue;
      const sum = sumOf(name);
      sum.times++;
      sum.added += given[i]!;
    }
    if (!isNew) continue;
    calls++;
    seen.add(step.id);
    if (!before) Object.assign(sumOf(START), { times: sumOf(START).times + 1, added: sumOf(START).added + start });
    for (const [name, tokens] of held) sumOf(name).carried += tokens;
  }
  return calls;
}

export async function sourcesOfClaude(folders: string[], since = ''): Promise<Sources> {
  const sums = new Map<string, Carried>();
  const seen = new Set<string>();
  const warnings: string[] = [];
  let skippedLines = 0;
  let calls = 0;
  const files = [...new Set(folders.flatMap((folder) => filesIn(folder, /\.jsonl$/).map((file) => path.resolve(file))))];
  for (const file of files) {
    const conversations = new Map<string, Conversation>();
    try {
      await eachLine(file, (line) => {
        if (!line) return;
        try {
          const record = JSON.parse(line);
          const key = record.isSidechain ? `helper ${record.agentId ?? ''}` : '';
          (conversations.get(key) ?? conversations.set(key, new Conversation()).get(key)!).read(record);
        } catch {
          skippedLines++;
        }
      });
    } catch (error) {
      warnings.push(`${file} could not be read: ${(error as Error).message}`);
    }
    for (const { steps } of conversations.values()) calls += charge(steps, since, seen, sums);
  }
  return { sources: [...sums.values()].filter(({ carried }) => carried > 0).sort((a, b) => b.carried - a.carried), calls, files: files.length, skippedLines, warnings };
}
