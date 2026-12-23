import { parseFrontmatter } from '@synaptome/core';

export interface PackageFrontmatter {
  data: Record<string, any>;
  unread: string[];
  tools: string;
}

const TOOL_KEYS = ['allowed-tools', 'allowedTools', 'tools'];
const RISKY_KEYS = [...TOOL_KEYS, 'hooks', 'mcpServers', 'mcp', 'model', 'context', 'permissionMode', 'permissions'];
const READ_ONLY = /^(?:[\s,[\]"']|(?:Read|Grep|Glob|LS|NotebookRead|TodoWrite)\b)*$/;
const flat = (value: unknown): string => (Array.isArray(value) ? value.join(', ') : String(value ?? ''));

export function packageFrontmatter(content: string): PackageFrontmatter {
  const { data, hasFrontmatter, unread } = parseFrontmatter(content);
  const tools = TOOL_KEYS.map((key) => flat(data[key])).filter(Boolean).join(', ');
  const problems: string[] = [];
  if (!hasFrontmatter && /^\uFEFF?\s*---[ \t]*\r?\n[\w"'-]+[ \t]*:/.test(content.slice(0, 5000))) problems.push('a front-matter block that does not start on the first line or is not closed');
  if (unread.length) problems.push(`${unread.length} front-matter line(s) that are repeated or could not be read`);
  if (/(^|[\s,[])[&*!]\w/.test(tools)) problems.push('a tool list that refers to a value elsewhere');
  return { data, unread: problems, tools };
}

export const SHELL_TOOL = /\b(Bash|PowerShell|Shell)\b/;
export const asksForShell = (fm: PackageFrontmatter) => /\b(Bash|PowerShell|Shell)\b(?!\()|\b(Bash|PowerShell|Shell)\([\s:*]*\)|(^|[\s,["'])\*($|[\s,\]"'])/.test(fm.tools);

export const riskyKeys = (frontmatter: Record<string, any>): string[] => RISKY_KEYS.filter((key) => frontmatter[key] != null && !(key === 'tools' && READ_ONLY.test(flat(frontmatter[key]))));
