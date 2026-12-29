import path from 'node:path';
import { eachLine, filesIn } from './files';
import { costOf } from './prices';
import { type Call, KINDS, type Reading, type Tokens, count, totalOf } from './row';

interface Block {
  file: string;
  line: string;
  message: string;
  request: string | null;
  call: Call;
  advice: Call[];
}
type Links = Map<string, { parent: string | null; ends: boolean }>;

const NOT_A_MODEL = '<synthetic>';

function usedBy(model: string | null, usage: any): Tokens & Pick<Call, 'model' | 'longWrite' | 'cost'> {
  const split = usage.cache_creation;
  const short = count(split?.ephemeral_5m_input_tokens);
  const long = count(split?.ephemeral_1h_input_tokens);
  const cacheWrite = usage.cache_creation_input_tokens === undefined ? short + long : count(usage.cache_creation_input_tokens);
  const tokens = {
    input: count(usage.input_tokens), cacheRead: count(usage.cache_read_input_tokens), cacheWrite, output: count(usage.output_tokens),
    longWrite: split || cacheWrite === 0 ? Math.min(long, cacheWrite) : null,
  };
  return { model, ...tokens, cost: costOf(model, tokens, usage) };
}

const isCopyAfterCompaction = (usage: any) => KINDS.every((_, at) => !usage[['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens'][at]!]);

function sessionOf(file: string, folder: string): string {
  const parts = path.relative(folder, file).split(path.sep);
  return parts.length > 2 ? parts[1]! : path.basename(file, '.jsonl');
}

function blockIn(record: any, file: string, folder: string, warnings: string[]): Block | null {
  const { message } = record;
  if (record.type !== 'assistant' || !message?.usage || message.model === NOT_A_MODEL || isCopyAfterCompaction(message.usage)) return null;
  const from = {
    host: 'claude-code', session: record.sessionId ?? sessionOf(file, folder), project: record.cwd ?? null, at: record.timestamp ?? '',
    reasoning: null, helper: record.isSidechain === true,
  };
  const advice: Call[] = [];
  for (const part of message.usage.iterations ?? []) {
    if (part?.type !== 'advisor_message') continue;
    try {
      advice.push({ ...from, ...usedBy(part.model ?? null, part), helper: true });
    } catch (error) {
      warnings.push(`${file}: an advisor call was left out: ${(error as Error).message}`);
    }
  }
  return {
    file, line: record.uuid ?? '', message: message.id ?? record.uuid ?? '', request: record.requestId ?? null,
    call: { ...from, ...usedBy(message.model ?? null, message.usage) }, advice,
  };
}

const better = (a: Block, b: Block): Block => {
  const order = [
    Number(a.call.helper) - Number(b.call.helper),
    totalOf(b.call) - totalOf(a.call),
    Number(a.call.longWrite === null) - Number(b.call.longWrite === null),
    b.advice.length - a.advice.length,
    a.call.at < b.call.at ? -1 : Number(a.call.at > b.call.at),
    a.call.session < b.call.session ? -1 : Number(a.call.session > b.call.session),
  ].find(Boolean) ?? 0;
  return order > 0 ? b : a;
};

function grouped(blocks: Block[], key: (block: Block) => string): Block[][] {
  return [...Map.groupBy(blocks, key).values()];
}

function withoutSideCopies(blocks: Block[]): Block[] {
  return grouped(blocks, (b) => `${b.call.session}\n${b.message}`).flatMap((same) => {
    const main = same.filter((b) => !b.call.helper);
    return main.length && main.length < same.length ? main : same;
  });
}

async function linksOf(file: string): Promise<Links> {
  const links: Links = new Map();
  await eachLine(file, (line) => {
    try {
      const { uuid, parentUuid, type, message } = JSON.parse(line);
      const isResult = Array.isArray(message?.content) && message.content.length > 0 && message.content.every((part: any) => part?.type === 'tool_result');
      if (uuid) links.set(uuid, { parent: parentUuid ?? null, ends: type === 'user' && !isResult });
    } catch {
    }
  });
  return links;
}

function comesFrom(later: Block, earlier: Block, links: Links): boolean {
  const seen = new Set<string>();
  for (let at = links.get(later.line)?.parent; at && !seen.has(at); at = links.get(at)?.parent) {
    if (at === earlier.line) return true;
    if (links.get(at)?.ends) return false;
    seen.add(at);
  }
  return false;
}

async function withoutRequests(blocks: Block[]): Promise<Block[]> {
  const kept: Block[] = [];
  const linksIn = new Map<string, Links>();
  for (const same of grouped(blocks, (b) => `${b.call.session}\n${b.message}`)) {
    const calls: Block[][] = [];
    for (const block of same.toSorted((a, b) => (a.call.at < b.call.at ? -1 : 1))) {
      let mine: Block[] | undefined;
      for (const call of calls) {
        const last = call.at(-1)!;
        const equal = (['input', 'cacheRead', 'cacheWrite'] as const).every((kind) => last.call[kind] === block.call[kind]);
        if (last.call.at === block.call.at) mine = call;
        else if (equal && last.file === block.file) {
          if (!linksIn.has(block.file)) linksIn.set(block.file, await linksOf(block.file));
          if (comesFrom(block, last, linksIn.get(block.file)!)) mine = call;
        }
      }
      if (mine) mine.push(block);
      else calls.push([block]);
    }
    kept.push(...calls.map((call) => call.reduce(better)));
  }
  return kept;
}

export async function readClaude(folders: string[]): Promise<Reading> {
  const blocks: Block[] = [];
  const warnings: string[] = [];
  let skippedLines = 0;
  const files = new Map(folders.flatMap((folder) => filesIn(folder, /\.jsonl$/).map((file) => [path.resolve(file), folder] as const)));
  for (const [file, folder] of files) {
    try {
      await eachLine(file, (line) => {
        if (!line.includes('"usage"')) return;
        try {
          const block = blockIn(JSON.parse(line), file, folder, warnings);
          if (block) blocks.push(block);
        } catch {
          skippedLines++;
        }
      });
    } catch (error) {
      warnings.push(`${file} could not be read: ${(error as Error).message}`);
    }
  }
  const [named, unnamed] = [blocks.filter((b) => b.request), blocks.filter((b) => !b.request)];
  const once = grouped(named, (b) => `${b.message}\n${b.request}`).map((same) => same.reduce(better));
  const kept = [...withoutSideCopies(once), ...(await withoutRequests(unnamed))];
  return { calls: kept.flatMap((b) => [b.call, ...b.advice]), files: files.size, skippedLines, warnings };
}
