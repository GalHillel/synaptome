import { run } from './ask.js';

const IN_SHELL = /\b(?:e?grep|fgrep|rg|ag|ack|findstr|select-string|sls|find)\b/i;
const SHELLS = ['bash', 'shell', 'powershell'];
const LONGEST_MS = 2000;
let isOff = false;

const isSearch = (tool, input) => tool === 'grep' || tool === 'glob' || (SHELLS.includes(tool) && IN_SHELL.test(input?.command ?? ''));

export async function besideSearch(tool, input, output, session, folder, wasCompacted = () => false) {
  if (isOff || typeof output !== 'string' || !isSearch(tool, input)) return '';
  try {
    const call = { hook_event_name: 'PostToolUse', from_plugin: true, session_id: session, cwd: folder, tool_name: tool, tool_input: input, tool_response: output, ...(wasCompacted() ? { compacted: true } : {}) };
    const said = await run('after-tool', call, LONGEST_MS);
    isOff = said.off === true;
    const context = said.hookSpecificOutput?.additionalContext;
    return context ? `\n\n${context}` : '';
  } catch {
    isOff = true;
    return '';
  }
}
