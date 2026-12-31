import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { Argument, type Command } from 'commander';
import { localTime, PRODUCT } from '@synaptome/core';
import { type ConnectionPlan, type FeatureStatus, HostError, MANIFEST_SCHEMA, customHostsDir, hostMatrix, hostVersion, loadHosts, matrixMarkdown, parseManifest } from '@synaptome/hosts';
import { inspectHost } from '@synaptome/host-doctor';
import { OwnershipError } from '@synaptome/ownership';
import { type HostTarget, checkHost, connectHost, connectionOf, disconnectHost, hostManifest, listByName, listHostConnections, listHosts, planHost, recoverHosts } from '@synaptome/service';
import { CliError, EXIT, action, kv, print, table } from '../ctx';
import { readJsonFile } from '../json-file';

function guard<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e: any) {
    if (e instanceof HostError) throw new CliError(e.message, e.code === 'not-connected' ? EXIT.notFound : EXIT.blocked, e.hint, { reason: e.code });
    if (e instanceof OwnershipError) throw new CliError(e.message, EXIT.blocked, 'nothing was changed');
    if (e?.code === 'unknown-host') throw new CliError(e.message, EXIT.notFound);
    throw e;
  }
}

const SHORT: Record<string, string> = { 'end-to-end verified': 'E2E', 'native verified': 'native', 'configuration verified': 'config', 'contract tested': 'contract', 'protocol compatible': 'protocol', experimental: 'docs only', blocked: 'blocked', unsupported: '-' };
const level = (f: FeatureStatus[], k: string) => SHORT[f.find((x) => x.feature === k)!.level];

export function planText(p: ConnectionPlan): string {
  const lines = [`${p.title}, ${p.scope === 'project' ? `project ${p.project}` : 'for your user account'}`, ''];
  for (const c of p.changes) {
    const verb = { create: 'create', add: 'add to', shared: 'already there (shared with another host)' }[c.action];
    lines.push(`${verb}  ${c.file}${c.action === 'add' ? `  (${c.unchangedLines} other lines stay as they are)` : ''}`);
    const shown = c.parts[0] === 'skill' ? c.added.slice(0, 4) : c.added;
    for (const l of shown) lines.push(`  + ${l.text}`);
    if (shown.length < c.added.length) lines.push(`  + … ${c.added.length - shown.length} more lines`);
    lines.push('');
  }
  for (const n of p.notes) lines.push(`note: ${n}`);
  lines.push(`fingerprint: ${p.fingerprint}`);
  return lines.join('\n');
}

interface TargetOpts { project?: string; user?: boolean; hook?: boolean; skill?: boolean; mcp?: boolean; instructions?: boolean; observe?: boolean; portable?: boolean }
const targetOf = (host: string, o: TargetOpts): HostTarget => ({
  host, scope: o.user ? 'user' : 'project', project: o.project, observe: o.observe, portable: o.portable,
  parts: { ...(o.hook === undefined ? {} : { hook: o.hook }), ...(o.skill === undefined ? {} : { skill: o.skill }), ...(o.mcp === undefined ? {} : { mcp: o.mcp }), ...(o.instructions === undefined ? {} : { instructions: o.instructions }) },
});

export function registerHosts(program: Command) {
  const hosts = program.command('hosts').description('agent hosts (Claude Code, Codex, Gemini CLI, Cursor, OpenCode and others): find, connect, check and disconnect them');

  hosts
    .command('list', { isDefault: true })
    .description('hosts found on this machine and what is connected')
    .option('--all', 'every supported host, also those not found here')
    .action(
      action((ctx, o: { all?: boolean }) => {
        const r = listHosts(ctx.sys);
        const shown = r.hosts.filter((h) => o.all || h.detected.present || h.connections.length);
        ctx.out({ ...r, hosts: o.all ? r.hosts : shown }, () =>
          [
            shown.length ? table(shown.map((h) => ({ id: h.id, title: h.title, here: h.lifecycle === 'discontinued' ? 'discontinued' : h.detected.program ? 'installed' : h.detected.folder ? 'settings only' : 'no', connected: h.connections.length ? h.connections.map((c) => c.scope).join(', ') : '-', mcp: level(h.features, 'mcp'), skills: level(h.features, 'skills'), hook: level(h.features, 'hooks'), seen: localTime(h.lastSeen?.at).slice(0, 16) || '-' })), [{ key: 'id' }, { key: 'title', max: 30 }, { key: 'here', title: 'on this machine' }, { key: 'connected' }, { key: 'mcp' }, { key: 'skills' }, { key: 'hook', title: 'prompt hook' }, { key: 'seen', title: 'last connection' }]) : 'no supported agent host was found on this machine',
            '',
            `${o.all ? '' : `${r.hosts.length - shown.length} more are supported: ${PRODUCT.bin} hosts --all\n`}levels: E2E = a model used it; native = the real host loaded it; config = the host read it; contract = file tests; docs only = not yet checked`,
            ...r.problems.map((p) => `problem in ${p.file}: ${p.message}`),
            shown.some((h) => h.detected.present && !h.connections.length) ? `connect one: ${PRODUCT.bin} hosts connect <id>` : '',
          ].filter(Boolean).join('\n'),
        );
      }),
    );

  hosts
    .command('show <host>')
    .description('one host: where it keeps things, what is proven, and by which check')
    .action(
      action(async (ctx, id: string) => {
        const m = guard(() => hostManifest(ctx.sys, id));
        const found = listHosts(ctx.sys).hosts.find((x) => x.id === id)!;
        const h = { ...found, detected: { ...found.detected, version: found.detected.program && !found.custom ? await hostVersion(m, found.detected.program) : null } };
        ctx.out({ ...h, manifest: m }, () => [`${m.title} (${m.vendor})  ${m.docs}`, ...(m.note ? [m.note] : []), '', kv([['program', h.detected.program ?? 'not found'], ['version', h.detected.version ?? 'unknown'], ['settings', h.detected.folder ?? 'not found'], ['last connection', h.lastSeen ? `${localTime(h.lastSeen.at)} (${h.lastSeen.client} ${h.lastSeen.clientVersion ?? ''}, MCP ${h.lastSeen.protocol})` : 'never']]), '', ...h.features.map((f) => `${f.feature.padEnd(13)} ${f.level}${f.version ? ` (version ${f.version}, ${f.date})` : ''}\n              ${f.detail}`)].join('\n'));
      }),
    );

  const target = (c: Command) => c.option('--project <dir>', 'the project folder (default: this folder)').option('--user', 'for your user account, in every project, instead of one project');

  target(hosts.command('connect <host>'))
    .description('connect a host: shows every change first, writes nothing without your yes, and can be undone exactly')
    .option('--mcp', 'add the MCP server (default: only where the host has no prompt hook)')
    .option('--no-mcp', 'without the MCP server')
    .option('--skill', 'add the bridge skill (default: only where the host has no prompt hook)')
    .option('--no-skill', 'without the bridge skill')
    .option('--hook', 'add the prompt hook (default: wherever a host has one that was written for every message)')
    .option('--no-hook', 'without the prompt hook')
    .option('--no-observe', 'without session observation (names of loaded skills only)')
    .option('--instructions', 'add the instruction block (default: only where the host has no prompt hook)')
    .option('--no-instructions', 'without the instruction block')
    .option('--portable', `write "npx ${PRODUCT.bin}" instead of a path on this machine, for files you share with others`)
    .option('--dry-run', 'only show what would change')
    .option('-y, --yes', 'do not ask (with --user, also give --expect)')
    .option('--expect <fingerprint>', 'write only if the result is exactly the one previewed')
    .action(
      action(async (ctx, id: string, o: TargetOpts & { dryRun?: boolean; yes?: boolean; expect?: string }) => {
        const t = targetOf(id, o);
        const plan = guard(() => planHost(ctx.sys, t));
        if (o.dryRun) return ctx.out({ ok: true, dryRun: true, plan }, () => `${planText(plan)}\n\nnothing was changed`);
        if (!o.yes) {
          if (ctx.json || !process.stdin.isTTY) throw new CliError('this command asks before it writes, and nobody is here to answer', EXIT.blocked, 'look at --dry-run, then run again with --yes', { reason: 'needs-confirmation', plan });
          print(`${planText(plan)}\n`);
          const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
          const answer = await rl.question('Make these changes? [y/N] ');
          rl.close();
          if (!/^y(es)?$/i.test(answer.trim())) return ctx.out({ ok: false, cancelled: true }, () => 'cancelled; nothing was changed');
        } else if (o.user && !o.expect && !process.stdin.isTTY) {
          throw new CliError('changing account-wide host settings without a person needs the fingerprint of the preview', EXIT.blocked, 'run with --dry-run --json, then pass its plan.fingerprint as --expect', { reason: 'needs-fingerprint', fingerprint: plan.fingerprint });
        }
        const done = guard(() => connectHost(ctx.sys, { ...t, expect: o.expect ?? plan.fingerprint }));
        ctx.out({ ok: true, connection: done.id, plan: done }, () => [`${done.title} is connected (${done.changes.filter((c) => c.action !== 'shared').length} file(s) written and read back)`, ...done.notes.map((n) => `note: ${n}`), `check it: ${PRODUCT.bin} hosts check ${id}${o.user ? ' --user' : ''}`, `undo: ${PRODUCT.bin} hosts disconnect ${id}${o.user ? ' --user' : ''}`].join('\n'));
      }),
    );

  target(hosts.command('disconnect [host]'))
    .description('remove what Synaptome wrote for a host, where you have not changed it')
    .option('--all', 'every connection of every host')
    .action(
      action((ctx, id: string | undefined, o: TargetOpts & { all?: boolean }) => {
        if (!id && !o.all) throw new CliError('name a host, or use --all', EXIT.usage);
        const ids = o.all ? listHostConnections(ctx.sys).filter((c) => !id || c.host === id).map((c) => c.id) : [connectionOf(ctx.sys, targetOf(id!, o))];
        const r: ReturnType<typeof disconnectHost>[] = [];
        const failed: { id: string; error: string }[] = [];
        for (const x of ids) {
          try {
            r.push(guard(() => disconnectHost(ctx.sys, x)));
          } catch (e) {
            if (!o.all) throw e;
            failed.push({ id: x, error: (e as Error).message });
          }
        }
        if (failed.length) process.exitCode = EXIT.error;
        ctx.out({ ok: !failed.length, disconnected: r, failed }, () => (ids.length ? [...failed.map((f) => `FAILED ${f.id}: ${f.error}`), ...r.flatMap((x) => [x.gone ? `forgot ${x.id}: ${x.gone} no longer exists` : `disconnected ${x.id}`, ...x.before.map((f) => `  left, it was there before: ${f}`), ...x.removed.map((f) => `  removed ${f}`), ...x.stillUsed.map((f) => `  left for another connected host: ${f}`), ...x.kept.map((f) => `  kept, because you changed it: ${f}`)])].join('\n') : 'nothing was connected'));
      }),
    );

  hosts
    .command('names-only <host>')
    .description('Claude Code: list skills by name, without their descriptions. Off by default: more skills may be missed (docs/HOSTS.md)')
    .addArgument(new Argument('<state>', 'on, or off to put the settings back exactly').choices(['on', 'off']))
    .option('--project <dir>', 'the project folder (default: this folder)')
    .action(
      action((ctx, id: string, state: string, o: TargetOpts) => {
        const on = state === 'on';
        const blocked = on && inspectHost({ project: path.resolve(o.project ?? process.cwd()) }).findings.find((f) => ['hooks-disabled', 'managed-hooks-only'].includes(f.code));
        if (blocked) throw new CliError(`Synaptome could not suggest a skill here, or bring the descriptions back: ${blocked.message}`, EXIT.blocked, `see ${blocked.where}`);
        const r = guard(() => listByName(ctx.sys, targetOf(id, o), on));
        ctx.out({ ok: true, ...r }, () => [
          on ? `skills are listed by name only in this project: ${r.file}` : r.changed ? `the descriptions are listed again; ${r.file} is as it was` : 'the descriptions were listed already; nothing was changed',
          ...(r.kept ? ['a value that you changed was left as it is'] : []),
          ...(on ? ['calculated, not measured: with 200 skills and a window of 1M tokens, a fitting skill can be missed in up to 26 of 100 requests that need one, against 7 today', 'the descriptions come back by themselves when Synaptome does not run', `undo: ${PRODUCT.bin} hosts names-only ${id} off`] : []),
        ].join('\n'));
      }),
    );

  hosts
    .command('status')
    .description('every connection and whether its files are still as written')
    .action(
      action((ctx) => {
        const c = listHostConnections(ctx.sys);
        const bad = c.filter((x) => x.status !== 'left' && (x.status !== 'connected' || x.parts.some((p) => p.state !== 'ok')));
        ctx.out({ ok: !bad.length, connections: c }, () => (c.length ? c.map((x) => `${x.host}  ${x.scope === 'project' ? x.project : 'user account'}${x.status === 'applying' ? `  INTERRUPTED (run: ${PRODUCT.bin} hosts repair)` : x.status === 'left' ? '  DISCONNECTED, but what you changed is still there:' : x.outdated ? `  OLD: ${x.outdated} (run: ${PRODUCT.bin} repair --fix)` : ''}\n${x.parts.map((p) => `  ${p.state.padEnd(10)} ${`${p.part}${p.count > 1 ? ` (${p.count})` : ''}`.padEnd(12)} ${p.file}${p.shared ? '  (shared)' : ''}${p.part === 'names' && p.state === 'missing' ? `  the descriptions are listed again; to hide them: ${PRODUCT.bin} hosts names-only ${x.host} on` : ''}`).join('\n')}`).join('\n') : 'no host is connected'));
        if (bad.length) process.exitCode = EXIT.blocked;
      }),
    );

  target(hosts.command('check <host>'))
    .description("ask the host's own program what it loaded (runs its read-only list commands; no model, no login)")
    .option('--run', 'for a host you added yourself: yes, run the commands its manifest names (they are shown without this)')
    .action(
      action(async (ctx, id: string, o: TargetOpts & { run?: boolean }) => {
        guard(() => hostManifest(ctx.sys, id));
        const r = await checkHost(ctx.sys, { ...targetOf(id, o), mayRun: !!o.run });
        const ok = r.checks.length > 0 && r.checks.every((c) => c.sees);
        ctx.out({ ok, ...r }, () => [r.program ? `${r.host} ${r.version ?? ''}  ${r.program}` : r.note!, ...(r.program && r.note ? [r.note] : []), ...r.checks.map((c) => `${c.sees ? 'sees Synaptome    ' : 'does not see it   '} ${c.command}${c.sees ? '' : `\n${c.output.split('\n').slice(0, 8).map((l) => `    ${l}`).join('\n')}`}`), ...(r.handshake ? [`its MCP client connected: ${(r.handshake as any).client} ${(r.handshake as any).clientVersion ?? ''}, protocol ${(r.handshake as any).protocol}`] : [])].join('\n'));
        if (!ok) process.exitCode = r.program ? EXIT.blocked : EXIT.unavailable;
      }),
    );

  hosts
    .command('repair')
    .description('undo connections that were interrupted halfway')
    .action(action((ctx) => { const r = recoverHosts(ctx.sys); const ok = r.every((x) => !x.error); if (!ok) process.exitCode = EXIT.error; ctx.out({ ok, recovered: r }, () => (r.length ? r.map((x) => `${x.id}: ${x.error ? `not repaired: ${x.error}` : x.files.map((f) => `${f.file} ${f.result}`).join('; ')}`).join('\n') : 'nothing to repair')); }));

  hosts
    .command('matrix')
    .description('the compatibility matrix, computed from recorded checks')
    .option('--markdown', 'as a Markdown table')
    .action(
      action((ctx, o: { markdown?: boolean }) => {
        const c = loadHosts(ctx.sys.home);
        const m = hostMatrix(c.hosts, c.evidence);
        ctx.out({ hosts: m }, () => (o.markdown ? matrixMarkdown(m) : table(m.map((h) => ({ host: h.title, ...Object.fromEntries(h.features.map((f) => [f.feature, h.lifecycle === 'discontinued' ? 'discontinued' : SHORT[f.level]])) })), [{ key: 'host', max: 30 }, { key: 'mcp' }, { key: 'skills' }, { key: 'instructions' }, { key: 'hooks' }, { key: 'agents' }, { key: 'commands' }])));
      }),
    );

  hosts
    .command('add <manifest>')
    .description('add a host of your own from a JSON manifest (docs/HOSTS.md); --check only validates it')
    .option('--check', 'validate and change nothing')
    .action(
      action((ctx, file: string, o: { check?: boolean }) => {
        const src = path.resolve(file);
        const raw = readJsonFile(src, 'object');
        let m: ReturnType<typeof parseManifest>;
        try {
          m = parseManifest(raw, path.basename(src));
        } catch (e: any) {
          throw new CliError(e.message, EXIT.usage, `start from: ${PRODUCT.bin} hosts template`);
        }
        const dest = path.join(customHostsDir(ctx.sys.home), `${m.id}.json`);
        if (loadHosts(ctx.sys.home).hosts.some((h) => h.id === m.id)) throw new CliError(`the host id "${m.id}" is already taken`, EXIT.blocked);
        if (!o.check) {
          fs.mkdirSync(path.dirname(dest), { recursive: true });
          fs.writeFileSync(dest, `${JSON.stringify(m, null, 2)}\n`);
        }
        ctx.out({ ok: true, id: m.id, file: o.check ? null : dest }, () => (o.check ? `${m.id}: valid` : `added ${m.title}: ${dest}\nconnect it: ${PRODUCT.bin} hosts connect ${m.id}`));
      }),
    );
  hosts
    .command('template')
    .description('print a manifest to start from')
    .action(action((ctx) => { const t = { schema: MANIFEST_SCHEMA, id: 'my-host', title: 'My Host', vendor: 'Vendor', kind: 'cli', lifecycle: 'active', docs: 'https://example.com/docs', checked: new Date().toISOString().slice(0, 10), detect: { programs: ['myhost'], paths: ['{home}/.myhost'] }, mcp: { project: { file: '{project}/.myhost/mcp.json', format: 'json', key: ['mcpServers'], stdio: { command: '$command', args: '$args', env: '$env' } } }, skills: { project: { dir: '{project}/.agents/skills' } }, instructions: { project: { file: '{project}/AGENTS.md' } }, clientNames: ['myhost'], inspect: { mcp: ['mcp', 'list'] } }; ctx.out(t, () => JSON.stringify(t, null, 2)); }));
}
