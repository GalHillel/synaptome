import { run } from './ask.js';

const IN_SHELL = /\b(?:e?grep|fgrep|rg|ag|ack|findstr|select-string|sls|find)\b/i;
const SHELLS = ['bash', 'shell', 'powershell'];
const CHECKS = /\b(?:tests?|t|spec|check|lint|clippy|vet|tsc|pytest|unittest|jest|vitest|mocha|ruff|flake8|mypy|pyright|eslint|biome)\b/i;
const LONG = 600;
const LONG_READ = 8000;
const LONGEST_MS = 2000;
const LONGEST_COMPARING_MS = 10_000;
const LONGEST_CHECKING_MS = 15_000;
const EDITS = ['apply_patch', 'edit', 'multiedit', 'patch', 'write'];
const CHANGING = [...EDITS, ...SHELLS];
const off = new Set();
let isEndOff = false;
const changed = new Set();

const known = new Map();

function filesOf(session, tool, input) {
  const files = known.get(session) ?? new Set();
  if (input?.filePath && (tool === 'read' || EDITS.includes(tool))) files.add(input.filePath);
  known.set(session, files);
  return [...files];
}

export const forgetFiles = (session) => known.delete(session);

const isSearch = (tool, input) => tool === 'grep' || tool === 'glob' || (SHELLS.includes(tool) && IN_SHELL.test(input?.command ?? ''));

export async function resultFor(tool, input, output, exit, session, folder, wasCompacted = () => false) {
  const edited = EDITS.includes(tool);
  const files = filesOf(session, tool, input);
  const isWanted = edited || isSearch(tool, input) || (tool === 'read' && output?.length > LONG_READ) || (SHELLS.includes(tool) && (output?.length > LONG || CHECKS.test(input?.command ?? '')));
  if (off.has(edited) || typeof output !== 'string' || !isWanted) return output;
  try {
    const call = { hook_event_name: 'PostToolUse', from_plugin: true, session_id: session, cwd: folder, tool_name: tool, tool_input: input, tool_response: output, exit, edited, known: files, ...(wasCompacted() ? { compacted: true } : {}) };
    const said = await run('after-tool', call, edited ? LONGEST_CHECKING_MS : LONGEST_MS);
    if (said.off === true) off.add(edited);
    const { additionalContext, updatedToolOutput = output } = said.hookSpecificOutput ?? {};
    return additionalContext ? `${updatedToolOutput}\n\n${additionalContext}` : updatedToolOutput;
  } catch {
    off.add(edited);
    return output;
  }
}

export const toolChanged = (session, tool) => CHANGING.includes(tool) && changed.add(session);

export async function modelAsked(session, folder) {
  if (!changed.delete(session) || isEndOff) return;
  try {
    const said = await run('after-tool', { hook_event_name: 'PostToolUse', from_plugin: true, ended: true, session_id: session, cwd: folder }, LONGEST_COMPARING_MS);
    isEndOff = said.off === true;
  } catch {
    isEndOff = true;
  }
}
