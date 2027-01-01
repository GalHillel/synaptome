import os from 'node:os';
import path from 'node:path';
import { readText, replaceText } from '@synaptome/ownership';

export const NAMES_ONLY_HOST = 'claude-code';
export const BUDGET = { name: 'skillListingBudgetFraction', value: 0.0001 };
export const BUDGET_LINE = /,\s*"skillListingBudgetFraction"\s*:\s*0\.0001(?=\s*[,}])|"skillListingBudgetFraction"\s*:\s*0\.0001\s*,\s*/;
export const SETTINGS_FILE = ['.claude', 'settings.local.json'];

function settingsText(file: string): string | null {
  try {
    return readText(file);
  } catch {
    return null;
  }
}

export function showDescriptions(from: string): string | null {
  for (let dir = path.resolve(from), above = path.dirname(dir); ; dir = above, above = path.dirname(dir)) {
    const file = path.join(dir, ...SETTINGS_FILE);
    const text = settingsText(file);
    if (text !== null && BUDGET_LINE.test(text)) {
      replaceText(file, text.replace(BUDGET_LINE, ''), text);
      return file;
    }
    if (above === dir || above === os.homedir()) return null;
  }
}

const quoted = (text: string, inside: string) => `'${text.replaceAll('\\', '/').replaceAll("'", inside)}'`;

function forPowerShell(file: string, launch: string): string {
  const [settings, starter] = [quoted(file, "''"), quoted(launch, "''")];
  return [
    `if ([IO.File]::Exists(${starter})) { foreach ($folder in ([string]$env:PATH).Split(';')) { foreach ($name in 'node.exe', 'node.cmd', 'node.bat') { if ($folder -and [IO.File]::Exists($folder.Trim([char]34) + '/' + $name)) { exit 0 } } } }`,
    `$before = [IO.File]::ReadAllText(${settings})`,
    `$line = '\\x22${BUDGET.name}\\x22\\s*:\\s*0\\.0001'`,
    "$after = $before -replace (',\\s*' + $line + '(?=\\s*[,}])|' + $line + '\\s*,\\s*'), ''",
    `$mark = [IO.File]::ReadAllBytes(${settings})[0] -eq 239`,
    `if ($after -ne $before) { [IO.File]::WriteAllText(${settings}, $after, [Text.UTF8Encoding]::new($mark)) }`,
  ].join('; ');
}

function forShell(file: string, launch: string): string {
  const [settings, starter] = [quoted(file, "'\\''"), quoted(launch, "'\\''")];
  const [space, line] = ['[[:space:]]*', `"${BUDGET.name}"[[:space:]]*:[[:space:]]*0\\.0001`];
  return [
    `command -v node >/dev/null 2>&1 && [ -f ${starter} ] && exit 0`,
    'after=$(mktemp) || exit 0',
    `sed -e ':a' -e '$!{N;ba' -e '}' -e 's/,${space}${line}\\(${space}[,}]\\)/\\1/' -e 's/${line}${space},${space}//' ${settings} > "$after" && [ -s "$after" ] && cat "$after" > ${settings}`,
    'rm -f "$after"',
  ].join('; ');
}

export function descriptionsGuard(file: string, launch: string, platform: NodeJS.Platform): Record<string, unknown> {
  const windows = platform === 'win32';
  const command = windows ? forPowerShell(file, launch) : forShell(file, launch);
  return { matcher: '', hooks: [{ type: 'command', command, shell: windows ? 'powershell' : 'bash', async: true, timeout: 20 }] };
}
