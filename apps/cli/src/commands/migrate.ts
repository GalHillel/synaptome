import path from 'node:path';
import type { Command } from 'commander';
import { localTime, LEGACY, MigrationError, PRODUCT, defaultHome, exportPostMigrationDelta, migrateHome, postMigrationDelta, readMigrationMarker, resolveHome, rollbackMigration, terminalText } from '@synaptome/core';
import { EXIT, kv, print, printJson } from '../ctx';
import { stopRanker } from '../ranker-client';

export function registerMigrate(program: Command) {
  program
    .command('migrate')
    .description(`copy a ${LEGACY.name} home to a ${PRODUCT.name} home (the original is never modified)`)
    .option('--from <dir>', `source home (default: the ${LEGACY.name} home from the environment or its default location)`)
    .option('--to <dir>', `destination home (default: --home, the environment, or the ${PRODUCT.name} default location)`)
    .option('--dry-run', 'report what would be copied without writing anything')
    .option('--status', 'show whether the destination was migrated and what changed since')
    .option('--rollback', 'undo the migration; refuses if data was created afterwards')
    .option('--export-delta', 'write the rows and files created or changed since the migration to a JSON file')
    .option('--discard-new-data', 'with --rollback: set the migrated home aside even though it has new data')
    .option('--confirm <name>', 'with --discard-new-data: the destination directory name, typed out')
    .action(async (opts: { from?: string; to?: string; dryRun?: boolean; status?: boolean; rollback?: boolean; exportDelta?: boolean; discardNewData?: boolean; confirm?: string }, cmd: Command) => {
      const g = cmd.optsWithGlobals();
      const json = !!g.json;
      const out = (data: unknown, human: string): void => (json ? printJson(data) : print(human));
      const to = path.resolve(opts.to ?? resolveHome(g.home));
      const from = path.resolve(opts.from ?? process.env[`${LEGACY.envPrefix}_HOME`] ?? defaultHome(LEGACY.dataDir));
      try {
        if (opts.status) {
          const marker = readMigrationMarker(to);
          if (!marker) return out({ migrated: false, to }, `${to} was not created by a migration`);
          const delta = postMigrationDelta(to);
          const changes = Object.entries(delta.tables).map(([t, v]) => `${t} ${v.atMigration}→${v.now}`).join(', ') || (delta.recorded ? 'files' : 'not known, because an older version did the migration and did not record the contents');
          return out({ migrated: true, to, marker, delta }, kv([['home', to], ['migrated from', marker.migratedFrom], ['at', localTime(marker.at)], ['changed since', delta.changed ? `yes: ${changes}` : 'no']]));
        }
        if (opts.dryRun && opts.exportDelta) throw new Error('--dry-run cannot be combined with --export-delta, which only writes a file');
        if (opts.exportDelta) {
          const r = exportPostMigrationDelta(to);
          return out(r, `exported ${r.rows} row(s) and ${r.files} file(s) created or changed since the migration to ${r.file}`);
        }
        if (opts.rollback && opts.dryRun) {
          const marker = readMigrationMarker(to);
          if (!marker) throw new MigrationError(`${to} was not created by a migration`, 'not-migrated');
          const { changed } = postMigrationDelta(to);
          return out({ status: 'dry-run', to, source: marker.migratedFrom, changed }, `dry run: nothing was changed\n${changed ? `${to} has changed since the migration: a rollback stops, or sets it aside with --discard-new-data` : `a rollback would remove ${to}`}`);
        }
        if (opts.rollback) {
          await stopRanker(to);
          const r = rollbackMigration(to, { discardNewData: opts.discardNewData, confirm: opts.confirm });
          return out(r, r.status === 'rolled-back' ? `rolled back: removed ${r.to}; the original home ${r.source} is intact` : `set aside, not deleted: ${r.preservedAt}\nthe original home ${r.source} is intact`);
        }
        const r = await migrateHome({ from, to, dryRun: opts.dryRun });
        const headline = r.status === 'already-migrated' ? `already migrated on ${localTime(r.at)}; nothing to do` : r.status === 'dry-run' ? 'dry run: nothing was written' : 'migration complete';
        const body = kv([
          ['from', r.from],
          ['to', r.to],
          ['rows', `${r.rows} in ${Object.keys(r.tables).length} tables`],
          ['files', r.files],
          ['snapshots verified', r.snapshotsVerified],
          ['renamed files', r.renamedFiles],
          ['path values updated', r.rewrittenPathValues],
          ['integrity', r.integrity],
          ...(r.skippedLinks.length ? [['links not copied', r.skippedLinks.join(', ')] as [string, string]] : []),
          ['source', r.source.concurrentWrites ? 'another process wrote to it during the copy; the copy is one consistent snapshot' : 'database bytes identical before and after'],
        ]);
        const tail = r.status === 'migrated' ? `\nthe original home was not modified. Use the new one with: ${PRODUCT.bin} --home "${r.to}" status` : '';
        out(r, [headline, body, tail].filter(Boolean).join('\n'));
      } catch (e: any) {
        const blocked = ['post-migration-data', 'confirmation-required', 'destination-not-empty', 'in-use'];
        const missing = ['source-missing', 'not-migrated', 'source-not-a-home'];
        const code = e instanceof MigrationError ? (blocked.includes(e.code) ? EXIT.blocked : missing.includes(e.code) ? EXIT.notFound : EXIT.error) : EXIT.error;
        const hint =
          e instanceof MigrationError && e.code === 'post-migration-data'
            ? `keep it (do nothing), or export what is new: ${PRODUCT.bin} migrate --to "${to}" --export-delta, or set it aside: ${PRODUCT.bin} migrate --to "${to}" --rollback --discard-new-data --confirm "${path.basename(to)}"`
            : e instanceof MigrationError && e.code === 'in-use'
              ? 'close other Synaptome windows, servers and the agents connected to it, then run the same command again'
              : undefined;
        if (json) printJson({ ok: false, error: { code: e?.code ?? code, message: e?.message ?? String(e), hint, data: e?.details } });
        else process.stderr.write(terminalText(`error: ${e?.message ?? e}${hint ? `\n  hint: ${hint}` : ''}\n`));
        process.exitCode = code;
      }
    });
}
