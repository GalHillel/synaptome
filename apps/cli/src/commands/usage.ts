import type { Command } from 'commander';
import { type GroupName, GROUPS, KINDS, readUsage, sumBy } from '@synaptome/usage';
import { DAY_SECONDS, EXIT, oneOf, print, printJson, table, whole } from '../ctx';

const LONGEST_LIST = 20;
const COLUMNS = [
  { key: 'calls' }, { key: 'input' }, { key: 'cacheRead', title: 'cache read' }, { key: 'cacheWrite', title: 'cache write' }, { key: 'output' },
  { key: 'total' }, { key: 'byHelpers', title: 'by helpers' },
];
const shown = (tokens: number) => tokens.toLocaleString('en-US');

export function registerUsage(program: Command) {
  program.command('usage')
    .description('tokens that Claude Code and Codex used on this computer, read from their own logs; each call to a model is counted once')
    .option('--days <n>', 'only the last days', '7')
    .option('--by <group>', Object.keys(GROUPS).join(', '), 'day')
    .action(async ({ days, by }: { days: string; by: string }, cmd: Command) => {
      oneOf(by, '--by', Object.keys(GROUPS));
      const since = new Date(Date.now() - whole(days, '--days', { min: 1, max: 3650 }) * DAY_SECONDS * 1000).toISOString();
      const { calls, files, skippedLines, warnings } = await readUsage();
      const sums = sumBy(calls.filter((call) => call.at >= since), by as GroupName);
      const isUnknown = !files || (!calls.length && warnings.length > 0);
      if (isUnknown) process.exitCode = EXIT.unavailable;
      if (cmd.optsWithGlobals().json) return printJson({ known: !isUnknown, since, by, sums, files, skippedLines, warnings });
      const notes = [...(skippedLines ? [`${skippedLines} damaged line(s) were left out`] : []), ...warnings];
      if (isUnknown) return print(['How much was used is not known: no log of Claude Code or Codex could be read.', ...notes].join('\n'));
      const rows = sums.slice(0, LONGEST_LIST).map((sum) => ({ ...sum, ...Object.fromEntries([...KINDS, 'total' as const, 'byHelpers' as const].map((key) => [key, shown(sum[key])])) }));
      const more = sums.length > LONGEST_LIST ? [`and ${sums.length - LONGEST_LIST} more; --json shows all`] : [];
      print([rows.length ? table(rows, [{ key: 'name', title: by, max: 60 }, ...COLUMNS]) : `No call to a model in the last ${days} day(s).`, ...more, ...notes].join('\n'));
    });
}
