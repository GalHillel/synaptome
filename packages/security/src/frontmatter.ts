import { parseFrontmatter } from '@synaptome/core';

export interface PackageFrontmatter {
  data: Record<string, any>;
  unread: string[];
  tools: string;
}

const TOOL_KEYS = ['allowed-tools', 'allowedTools', 'tools'];
const RISKY_KEYS = [...TOOL_KEYS, 'hooks', 'mcpServers', 'mcp', 'model', 'context', 'permissionMode', 'permissions'];
const READ_ONLY = /^(?:[\s,[\]"']|(?:Read|Grep|Glob|LS|NotebookRead|TodoWrite)\b)*$/;
const REFUSED_LINE = /^[ \t]*[\w.*"'-]+[ \t]*:[ \t]*["']?(?:false|no|off|deny)["']?[ \t]*$/gim;
const isRefused = (value: unknown) => value === false || value === null || /^(false|no|off|deny)$/i.test(String(value));
const flat = (value: unknown): string => {
  if (Array.isArray(value)) return value.map(flat).join(', ');
  if (value && typeof value === 'object') return Object.entries(value).filter(([, allowed]) => !isRefused(allowed)).map(([name]) => name).join(', ');
  return String(value ?? '');
};

export function packageFrontmatter(content: string): PackageFrontmatter {
  const { data, hasFrontmatter, unread } = parseFrontmatter(content);
  const tools = TOOL_KEYS.map((key) => flat(data[key]).replace(REFUSED_LINE, '')).filter(Boolean).join(', ');
  const problems: string[] = [];
  if (!hasFrontmatter && /^\uFEFF?\s*---[ \t]*\r?\n[\w"'-]+[ \t]*:/.test(content.slice(0, 5000))) problems.push('a front-matter block that does not start on the first line or is not closed');
  if (unread.length) problems.push(`${unread.length} front-matter line(s) that are repeated or could not be read`);
  if (/(^|[\s,[])[&*!]\w/.test(tools)) problems.push('a tool list that refers to a value elsewhere');
  return { data, unread: problems, tools };
}

export const SHELL_TOOL = /\b(Bash|PowerShell|Shell)\b/;
const ANY_SHELL = /^(bash|powershell|pwsh|shell|sh|zsh|cmd|terminal|exec|execute|(run|execute)[_-]?(\w+_)?(shell|command|terminal|bash)(_command|_cmd)?)$/i;
const RUNS_ANYTHING = /^(ba|z|da|k|fi)?sh$|^(pwsh|powershell|cmd|python[\d.]*|py|node|deno|bun|perl|ruby|php|osascript|npx|bunx|uvx|pipx|curl|wget|nc|ncat|ssh|scp|eval|exec|source|xargs)(\.exe)?$/i;
const PASSED_ON = /^(sudo|env|command|nohup|time|nice|\w+=\S*|-\S+)$/;
const isOpenEnded = (command: string) => {
  const words = command.trim().split(/[\s:]+/).filter(Boolean);
  const first = words.findIndex((word) => !PASSED_ON.test(word.split('/').pop()!));
  if (first < 0 || words[first] === '*') return true;
  return RUNS_ANYTHING.test(words[first].split('/').pop()!) && (words.length === first + 1 || command.includes('*'));
};
const isOpenGrant = (grant: string) => {
  const [, name, command] = /^([^(:]+):?(?:\((.*)\))?/.exec(grant) ?? [];
  if (!name) return false;
  return ANY_SHELL.test(name) ? isOpenEnded(command ?? '') : RUNS_ANYTHING.test(name);
};
export const asksForShell = (fm: PackageFrontmatter) =>
  /\b(Bash|PowerShell|Shell)\b(?!\()|\b(Bash|PowerShell|Shell)\([\s:*]*\)|(^|[\s,["'])\*($|[\s,\]"'])/.test(fm.tools) || (fm.tools.match(/[^\s,[\]"'()]+(?:\([^)]*\))?/g) ?? []).some(isOpenGrant);

export const riskyKeys = (frontmatter: Record<string, any>): string[] => RISKY_KEYS.filter((key) => frontmatter[key] != null && !(key === 'tools' && READ_ONLY.test(flat(frontmatter[key]))));
