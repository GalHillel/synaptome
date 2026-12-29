import type { Command } from 'commander';
import { type GroupName, GROUPS, KINDS, PRICE_LISTS, PRICES_AS_OF, readSources, readUsage, type Sum, sumBy } from '@synaptome/usage';
import { DAY_SECONDS, EXIT, oneOf, print, printJson, table, whole } from '../ctx';

const LONGEST_LIST = 20;
const COLUMNS = [
  { key: 'calls' }, { key: 'input' }, { key: 'cacheRead', title: 'cache read' }, { key: 'cacheWrite', title: 'cache write' }, { key: 'output' },
  { key: 'total' }, { key: 'byHelpers', title: 'by helpers' }, { key: 'cost' },
];
const BY_SOURCE = 'source';
const BY = [...Object.keys(GROUPS), BY_SOURCE];
const shown = (tokens: number) => tokens.toLocaleString('en-US');
const costShown = ({ calls, unpriced, cost }: Sum) => (unpriced === calls ? 'unknown' : `${unpriced ? 'at least ' : ''}$${cost < 0.01 ? cost.toFixed(4) : cost.toFixed(2)}`);

async function showSources(since: string, days: string, isJson: boolean): Promise<void> {
  const { sources, calls, files, skippedLines, warnings } = await readSources(since);
  const isUnknown = !files || (!calls && warnings.length > 0);
  if (isUnknown) process.exitCode = EXIT.unavailable;
  if (isJson) return printJson({ known: !isUnknown, since, by: BY_SOURCE, calls, sources, files, skippedLines, warnings });
  const notes = [...(skippedLines ? [`${skippedLines} damaged line(s) were left out`] : []), ...warnings];
  if (isUnknown) return print(['What the tokens were used for is not known: no log of Claude Code could be read.', ...notes].join('\n'));
  if (!calls) return print([`No call to a model of Claude Code in the last ${days} day(s).`, ...notes].join('\n'));
  const all = sources.reduce((sum, { carried }) => sum + carried, 0);
  const rows = sources.slice(0, LONGEST_LIST).map(({ name, times, added, carried }) => ({ name, times, added: shown(added), carried: shown(carried), share: `${((100 * carried) / all).toFixed(1)}%` }));
  const more = sources.length > LONGEST_LIST ? [`and ${sources.length - LONGEST_LIST} more; --json shows all`] : [];
  print([
    table(rows, [{ key: 'name', title: BY_SOURCE, max: 60 }, { key: 'times' }, { key: 'added' }, { key: 'carried', title: 'sent in all calls' }, { key: 'share' }]), ...more,
    `Only Claude Code, ${shown(calls)} call(s). The sum is counted; how a step is shared between its results is estimated from their length.`, ...notes,
  ].join('\n'));
}

export function registerUsage(program: Command) {
  program.command('usage')
    .description('tokens that Claude Code, Codex and OpenCode used on this computer and what they would cost, read from their own logs; each call to a model is counted once')
    .option('--days <n>', 'only the last days', '7')
    .option('--by <group>', BY.join(', '), 'day')
    .action(async ({ days, by }: { days: string; by: string }, cmd: Command) => {
      oneOf(by, '--by', BY);
      const since = new Date(Date.now() - whole(days, '--days', { min: 1, max: 3650 }) * DAY_SECONDS * 1000).toISOString();
      if (by === BY_SOURCE) return showSources(since, days, Boolean(cmd.optsWithGlobals().json));
      const { calls, files, skippedLines, warnings } = await readUsage();
      const recent = calls.filter((call) => call.at >= since);
      const sums = sumBy(recent, by as GroupName);
      const unknown = [...new Set(recent.filter((call) => call.cost === null).map((call) => call.model ?? 'a model without a name'))].sort();
      const isUnknown = !files || (!calls.length && warnings.length > 0);
      if (isUnknown) process.exitCode = EXIT.unavailable;
      if (cmd.optsWithGlobals().json) return printJson({ known: !isUnknown, since, by, sums, prices: { asOf: PRICES_AS_OF, lists: PRICE_LISTS, unknown }, files, skippedLines, warnings });
      const notes = [...(skippedLines ? [`${skippedLines} damaged line(s) were left out`] : []), ...warnings];
      if (isUnknown) return print(['How much was used is not known: no log of Claude Code, Codex or OpenCode could be read.', ...notes].join('\n'));
      const rows = sums.slice(0, LONGEST_LIST).map((sum) => ({ ...sum, ...Object.fromEntries([...KINDS, 'total' as const, 'byHelpers' as const].map((key) => [key, shown(sum[key])])), cost: costShown(sum) }));
      const more = sums.length > LONGEST_LIST ? [`and ${sums.length - LONGEST_LIST} more; --json shows all`] : [];
      const prices = rows.length ? [
        `Cost: Claude Code and Codex at the public prices of ${PRICES_AS_OF}, OpenCode as it recorded it. A subscription is not billed this way.`,
        ...(unknown.length ? [`no known price: ${unknown.slice(0, LONGEST_LIST).join(', ')}`] : []),
      ] : [];
      print([rows.length ? table(rows, [{ key: 'name', title: by, max: 60 }, ...COLUMNS]) : `No call to a model in the last ${days} day(s).`, ...more, ...prices, ...notes].join('\n'));
    });
}
