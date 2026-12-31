import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { projectFiles } from '@synaptome/code';
import { checksIn } from '@synaptome/core/checks';
import { isRepeatable, knownCheck } from './command';
import { failureIn } from './failure';
import { doesNotLoad } from './loads';
import { runCheck } from './run';
import { notRunYet } from './tried';

const SHELL = /^(?:bash|shell|powershell)$/i;
const EDITS = /^(?:apply_patch|edit|multiedit|patch|write)$/i;
const FILE_IN_PATCH = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;
const ONLY_TEXT = /\.(?:md|mdx|txt|rst|adoc|log)$|(?:^|[\\/])(?:LICENSE|NOTICE|CHANGELOG)[^\\/]*$/i;
const OURS = /synaptome-job\.mjs$/;
const LONGEST_MS = 10_000;
const MOST_RUNS = 6;
const MOST_FILES = 2000;
const MOST_EDITED = 5;
const KEPT_AS = 'check of the project';
const ASKED_TO_RUN = 'asked to run the code';

export interface Call { tool: string; input: any; exit: unknown }
export interface Said { text: string | null; sent: Record<string, string> }
interface State { command?: string; folder?: string; runs: number; last?: string; stopped?: boolean; told?: boolean }

const stampsOf = (root: string) => projectFiles(root, MOST_FILES).files.map((name) => {
  const stat = fs.statSync(path.join(root, name), { throwIfNoEntry: false });
  return `${name} ${stat?.size} ${stat?.mtimeMs}`;
}).join('\n');

function filesOf({ tool, input }: Call): string[] {
  if (!EDITS.test(tool)) return [];
  const named = input?.filePath ?? input?.file_path;
  if (typeof named === 'string') return [named];
  return [...String(input?.patchText ?? input?.input ?? input?.patch ?? '').matchAll(FILE_IN_PATCH)].map((m) => m[1].trim());
}

function afterCommand(project: string, { input, exit }: Call, state: State): State | null {
  const { command, workdir } = input ?? {};
  if (typeof command !== 'string' || !Number.isInteger(exit) || !checksIn(command, exit as number).length) return null;
  const folder = path.resolve(project, typeof workdir === 'string' ? workdir : '.');
  const isInside = !path.relative(project, folder).startsWith('..') && !path.isAbsolute(path.relative(project, folder));
  return isInside && isRepeatable(command, folder) ? { ...state, command, folder, last: undefined } : null;
}

async function afterEdit(project: string, state: State, mayRun: boolean): Promise<{ text: string | null; state: State } | null> {
  const { command, folder = project, runs, last } = state;
  if (!command) {
    const known = state.told ? null : knownCheck(project);
    return known ? { text: `Check your changes with: ${known}`, state: { ...state, told: true } } : null;
  }
  if (!mayRun || state.stopped || runs >= MOST_RUNS) return null;
  const before = runs ? '' : stampsOf(project);
  const { exit, text } = await runCheck(command, folder, LONGEST_MS);
  const isChanged = !runs && stampsOf(project) !== before;
  if (exit === null || isChanged) return { text: null, state: { ...state, stopped: true } };
  const now = exit === 0 ? '' : failureIn(text) || `it ended with ${exit}`;
  const mark = createHash('sha256').update(now).digest('hex').slice(0, 16);
  const said = !now ? `\`${command}\` passes after this change, so it need not run again.` : mark === last ? `\`${command}\` still fails in the same way.` : `\`${command}\` fails after this change:\n${now}`;
  return { text: `[Synaptome ran the check] ${said}`, state: { ...state, runs: runs + 1, last: mark } };
}

export async function besideWork(project: string, call: Call, sent: Record<string, string>, mayRun: boolean): Promise<Said | null> {
  const state: State = { runs: 0, ...(sent[KEPT_AS] ? JSON.parse(sent[KEPT_AS]) : {}) };
  const kept = (next: State) => ({ ...sent, [KEPT_AS]: JSON.stringify(next) });
  if (SHELL.test(call.tool)) {
    const next = afterCommand(project, call, state);
    return next && { text: null, sent: kept(next) };
  }
  if (!filesOf(call).some((file) => !ONLY_TEXT.test(file) && !OURS.test(file))) return null;
  const found = await afterEdit(project, state, mayRun);
  return found && { text: found.text, sent: kept(found.state) };
}

export function besideNewCode(project: string, call: Call, sent: Record<string, string>): Said | null {
  if (sent[ASKED_TO_RUN]) return null;
  const text = notRunYet(project, filesOf(call).filter((file) => !OURS.test(file)));
  return text ? { text, sent: { [ASKED_TO_RUN]: 'yes' } } : null;
}

export async function besideEdit(project: string, call: Call, sent: Record<string, string>): Promise<Said | null> {
  const said: string[] = [];
  const state: Record<string, string> = {};
  for (const file of filesOf(call).slice(0, MOST_EDITED)) {
    const found = await doesNotLoad(project, file);
    if (!found) continue;
    const key = `loads ${found.place}`;
    if (found.text && sent[key] !== found.text) said.push(found.text);
    if (found.text || sent[key]) state[key] = found.text ?? '';
  }
  return Object.keys(state).length ? { text: said.join('\n') || null, sent: state } : null;
}
