import { doesNotLoad } from './loads';
import { notRunYet } from './tried';

const EDITS = /^(?:apply_patch|edit|multiedit|patch|write)$/i;
const FILE_IN_PATCH = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm;
const OURS = /synaptome-job\.mjs$/;
const MOST_EDITED = 5;
const ASKED_TO_RUN = 'asked to run the code';

export interface Call { tool: string; input: any }
export interface Said { text: string | null; sent: Record<string, string> }

function filesOf({ tool, input }: Call): string[] {
  if (!EDITS.test(tool)) return [];
  const named = input?.filePath ?? input?.file_path;
  if (typeof named === 'string') return [named];
  return [...String(input?.patchText ?? input?.input ?? input?.patch ?? '').matchAll(FILE_IN_PATCH)].map((m) => m[1].trim());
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
