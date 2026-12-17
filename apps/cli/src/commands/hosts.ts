import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import type { Command } from 'commander';
import { PRODUCT } from '@synaptome/core';
import { type ConnectionPlan, type FeatureStatus, HostError, MANIFEST_SCHEMA, customHostsDir, hostMatrix, loadHosts, parseManifest } from '@synaptome/hosts';
import { OwnershipError } from '@synaptome/ownership';
import { type HostTarget, checkHost, connectHost, connectionOf, disconnectHost, hostManifest, listHostConnections, listHosts, planHost, recoverHosts } from '@synaptome/service';
import { CliError, EXIT, action, kv, table } from '../ctx';

/** Agent hosts from the command line: what is here, what would change, connect, check, disconnect. */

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
  parts: { ...(o.hook === false ? { hook: false } : {}), ...(o.skill === false ? { skill: false } : {}), ...(o.mcp === false ? { mcp: false } : {}), ...(o.instructions !== undefined ? { instructions: o.instructions } : {}) },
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
            shown.length ? table(shown.map((h) => ({ id: h.id, title: h.title, here: h.lifecycle === 'discontinued' ? 'discontinued' : h.detected.program ? 'installed' : h.detected.folder ? 'settings only' : 'no', connected: h.connections.length ? h.connections.map((c) => c.scope).join(', ') : '-', mcp: level(h.features, 'mcp'), skills: level(h.features, 'skills'), hook: level(h.features, 'hooks'), seen: h.lastSeen?.at.slice(0, 16).replace('T', ' ') ?? '-' })), [{ key: 'id' }, { key: 'title', max: 30 }, { key: 'here', title: 'on this machine' }, { key: 'connected' }, { key: 'mcp' }, { key: 'skills' }, { key: 'hook', title: 'prompt hook' }, { key: 'seen', title: 'last connection' }]) : 'no supported agent host was found on this machine',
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
      action((ctx, id: string) => {
        const m = guard(() => hostManifest(ctx.sys, id));
        const h = listHosts(ctx.sys, { version: true }).hosts.find((x) => x.id === id)!;
        ctx.out({ ...h, manifest: m }, () => [`${m.title} (${m.vendor})  ${m.docs}`, ...(m.note ? [m.note] : []), '', kv([['program', h.detected.program ?? 'not found'], ['version', h.detected.version ?? 'unknown'], ['settings', h.detected.folder ?? 'not found'], ['last connection', h.lastSeen ? `${h.lastSeen.at} (${h.lastSeen.client} ${h.lastSeen.clientVersion ?? ''}, MCP ${h.lastSeen.protocol})` : 'never']]), '', ...h.features.map((f) => `${f.feature.padEnd(13)} ${f.level}${f.version ? ` (version ${f.version}, ${f.date})` : ''}\n              ${f.detail}`)].join('\n'));
      }),
    );

  const target = (c: Command) => c.option('--project <dir>', 'the project folder (default: this folder)').option('--user', 'for your user account, in every project, instead of one project');

  target(hosts.command('connect <host>'))
    .description('connect a host: shows every change first, writes nothing without your yes, and can be undone exactly')
    .option('--no-mcp', 'without the MCP server')
    .option('--no-skill', 'without the bridge skill')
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
          process.stdout.write(`${planText(plan)}\n\n`);
          const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
          const answer = await rl.question('Make these changes? [y/N] ');
          rl.close();
          if (!/^y(es)?$/i.test(answer.trim())) return ctx.out({ ok: false, cancelled: true }, () => 'cancelled; nothing was changed');
        } else if (o.user && !o.expect && !process.stdin.isTTY) {
          // Settings for the whole account: a script has to show that it looked at what it is about to write.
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
        const ids = o.all ? listHostConnections(ctx.sys).filter((c) => !id || c.host === id).map((c) => c.id) : [connectionOf(targetOf(id!, o))];
        const r = ids.map((x) => guard(() => disconnectHost(ctx.sys, x)));
        ctx.out({ ok: true, disconnected: r }, () => (r.length ? r.flatMap((x) => [`disconnected ${x.id}`, ...x.removed.map((f) => `  removed ${f}`), ...x.stillUsed.map((f) => `  left for another connected host: ${f}`), ...x.kept.map((f) => `  kept, because you changed it: ${f}`)]).join('\n') : 'nothing was connected'));
      }),
    );

  hosts
    .command('status')
    .description('every connection and whether its files are still as written')
    .action(
      action((ctx) => {
        const c = listHostConnections(ctx.sys);
        const bad = c.filter((x) => x.status !== 'connected' || x.parts.some((p) => p.state !== 'ok'));
        ctx.out({ ok: !bad.length, connections: c }, () => (c.length ? c.map((x) => `${x.host}  ${x.scope === 'project' ? x.project : 'user account'}${x.status === 'applying' ? `  INTERRUPTED (run: ${PRODUCT.bin} hosts repair)` : ''}\n${x.parts.map((p) => `  ${p.state.padEnd(10)} ${`${p.part}${p.count > 1 ? ` (${p.count})` : ''}`.padEnd(12)} ${p.file}${p.shared ? '  (shared)' : ''}`).join('\n')}`).join('\n') : 'no host is connected'));
        if (bad.length) process.exitCode = EXIT.blocked;
      }),
    );

  target(hosts.command('check <host>'))
    .description("ask the host's own program what it loaded (runs its read-only list commands; no model, no login)")
    .action(
      action((ctx, id: string, o: TargetOpts) => {
        const r = guard(() => checkHost(ctx.sys, targetOf(id, o)));
        const ok = r.checks.length > 0 && r.checks.every((c) => c.sees);
        ctx.out({ ok, ...r }, () => [r.program ? `${r.host} ${r.version ?? ''}  ${r.program}` : r.note!, ...(r.program && r.note ? [r.note] : []), ...r.checks.map((c) => `${c.sees ? 'sees Synaptome    ' : 'does not see it   '} ${c.command}${c.sees ? '' : `\n${c.output.split('\n').slice(0, 8).map((l) => `    ${l}`).join('\n')}`}`), ...(r.handshake ? [`its MCP client connected: ${(r.handshake as any).client} ${(r.handshake as any).clientVersion ?? ''}, protocol ${(r.handshake as any).protocol}`] : [])].join('\n'));
        if (!ok) process.exitCode = r.program ? EXIT.blocked : EXIT.unavailable;
      }),
    );

  hosts
    .command('repair')
    .description('undo connections that were interrupted halfway')
    .action(action((ctx) => { const r = recoverHosts(ctx.sys); ctx.out({ ok: true, recovered: r }, () => (r.length ? r.map((x) => `${x.id}: ${x.files.map((f) => `${f.file} ${f.result}`).join('; ')}`).join('\n') : 'nothing to repair')); }));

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
        if (!fs.existsSync(src)) throw new CliError(`${src} does not exist`, EXIT.notFound);
        let m: ReturnType<typeof parseManifest>;
        try {
          m = parseManifest(JSON.parse(fs.readFileSync(src, 'utf8')), path.basename(src));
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

export function matrixMarkdown(m: ReturnType<typeof hostMatrix>): string {
  const cell = (h: (typeof m)[number], k: string) => { const f = h.features.find((x) => x.feature === k)!; return f.level === 'unsupported' ? '–' : f.level; };
  return ['| Host | MCP | Skills | Instructions | Prompt hook | Checked version |', '|---|---|---|---|---|---|', ...m.filter((h) => h.lifecycle !== 'discontinued').map((h) => `| [${h.title}](${h.docs}) | ${cell(h, 'mcp')} | ${cell(h, 'skills')} | ${cell(h, 'instructions')} | ${cell(h, 'hooks')} | ${[...new Set(h.features.map((f) => f.version).filter(Boolean))].join(', ') || '–'} |`)].join('\n');
}
