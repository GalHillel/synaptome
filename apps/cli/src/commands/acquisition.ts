import os from 'node:os';
import path from 'node:path';
import type { Command } from 'commander';
import { type HostReview, adoptHostCapability, reviewHostCapability, revokeHostApproval, verifyHostApprovals } from '@synaptome/acquisition';
import { AcquisitionError, INSTALLATION_STATUS, assertMayRollBack, autonomyInstall, type Deps, PERMISSIONS_6, PRESETS, PolicyError, applySuspensions, computeStages, createGrant, listGrants, listLedger, revokeGrant, undoDecision, probeIsolation, promotionPolicy, validateRules, applyUpdate, approve, capabilityDossier, downgrade, evaluateCandidate, evaluateQueue, getInstallation, ingestInventory, inspectUpdate, install, listInstallations, mayInstall, readCapabilityEntry, reject, rollback, uninstall } from '@synaptome/acquisition';
import { buildAdapterRegistry, unsupportedHosts } from '@synaptome/adapters';
import { buildConnectorRegistry } from '@synaptome/connectors';
import { CAPABILITY_STATUS, KINDS, TIERS, TRUST, localTime, type Sys, assertOwner, cliOrigin, isOwnerChannel, emit, envPath, facets, getCapability, listCandidates, listCapabilities, setSetting } from '@synaptome/core';
import { checkUpdates, syncSources } from '@synaptome/discovery';
import { ENCODER } from '@synaptome/language';
import { CliError, type Ctx, EXIT, action, kv, oneOf, print, table, whole } from '../ctx';
import { readJsonFile } from '../json-file';

export function depsFor(sys: Sys, opts: { project?: string } = {}): Deps {
  const connectors = buildConnectorRegistry(sys, { claudeRoot: envPath('CLAUDE_ROOT') });
  syncSources(sys, connectors);
  const project = opts.project || sys.settings().hosts.claudeProject || undefined;
  return { connectors, adapters: buildAdapterRegistry({ claudeRoot: envPath('CLAUDE_ROOT'), projectRoot: project ? path.resolve(project) : undefined }) };
}

const CODE: Record<string, number> = { 'not-found': EXIT.notFound, blocked: EXIT.blocked, 'not-approved': EXIT.blocked, conflict: EXIT.blocked, budget: EXIT.blocked, 'not-staged': EXIT.blocked, 'needs-confirmation': EXIT.blocked, unsupported: EXIT.unavailable, invalid: EXIT.usage, failed: EXIT.error, modified: EXIT.blocked, busy: EXIT.unavailable };
export async function guard<T>(fn: () => T | Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof AcquisitionError) throw new CliError(e.message, CODE[e.code] ?? EXIT.error, e.hint, { reason: e.code });
    throw e;
  }
}

function reviewText(r: HostReview, id: string): string {
  const yes = (b: boolean) => (b ? 'YES' : 'no');
  return [
    kv([
      ['capability', `${r.name} [${r.capabilityId}] (${r.kind}), status ${r.status}`],
      ['installed at', r.source.path + (r.source.rootIsLink ? `  (a link; resolves to ${r.source.realPath})` : '')],
      ['local origin', r.source.plugin ? `plugin ${r.source.plugin}` : r.source.origin],
      ['code holder', r.codeHolder ?? 'not established (local files; no verified identity)'],
      ...(r.declared ? ([['plugin declares', `${r.declared.plugin ?? '?'} ${r.declared.version ?? ''}${r.declared.repository ? `, repository ${r.declared.repository}` : ''}${r.declared.licence ? `, licence ${r.declared.licence}` : ''}${r.declared.author ? `, author ${r.declared.author}` : ''} (its manifest's claim; not verified)`]] as [string, string][]) : []),
      ['provenance', r.provenance],
      ['security', `Tier ${r.security.tier}: ${r.security.critical} critical, ${r.security.high} high (audit #${r.security.auditId})`],
      ['licence', `${r.licence.spdx} (${r.licence.compatible}) — ${r.licence.evidence}${r.licence.accepted ? `; accepted: ${r.licence.accepted}` : ''}`],
      ['executable content', `${yes(r.risk.executable)}${r.risk.executables.length ? ` (${r.risk.executables.slice(0, 5).join(', ')})` : ''}${r.risk.frontmatterKeys.length ? `; asks for: ${r.risk.frontmatterKeys.join(', ')}` : ''}`],
      ['external access', `${yes(r.risk.externalAccess)}${r.risk.permissions.length ? ` (permissions: ${r.risk.permissions.join(', ')})` : ''}`],
      ['files', `${r.files} read${r.notSnapshotted.length ? `, ${r.notSnapshotted.length} not read (${r.notSnapshotted.slice(0, 3).map((s) => `${s.path}: ${s.reason}`).join('; ')})` : ''}${r.links.length ? `; ${r.links.length} symbolic link(s): ${r.links.slice(0, 3).map((l) => `${l.path} -> ${l.target}`).join(', ')}` : ''}`],
      ['fingerprint', r.fingerprint],
    ]),
    ...(r.security.findings.length ? ['', 'findings:', ...r.security.findings.map((f) => `  ${f.severity.padEnd(8)} ${f.category.padEnd(12)} ${f.file}${f.line ? `:${f.line}` : ''}  ${f.message}`)] : []),
    '', gateText(r.gate),
    '', 'approval permits:', ...r.permits.map((p) => `  + ${p}`),
    'approval does NOT permit:', ...r.doesNotPermit.map((p) => `  - ${p}`),
    '',
    r.approval.current ? `approved by ${r.approval.current.approvedBy} at ${localTime(r.approval.current.approvedAt)} (fingerprint ${r.approval.current.fingerprint.slice(0, 12)}); revoke: synaptome revoke ${id} --reason "<why>"`
      : r.approval.approvable ? `to approve (you, at an interactive terminal): synaptome approve ${id} --fingerprint ${r.fingerprint}${r.approval.requires.length ? `\n  also needs: ${r.approval.requires.join('\n             ')}` : ''}`
      : `cannot be approved: ${r.approval.blockers.join('; ')}`,
  ].join('\n');
}

const mark = (r: string) => ({ pass: '[pass]', fail: '[FAIL]', unknown: '[ ?? ]' })[r] ?? r;
const gateText = (g: { decision: string; checks: { label: string; result: string; evidence: string }[] }) => [`gate decision: ${g.decision}`, ...g.checks.map((c) => `  ${mark(c.result)} ${c.label} — ${c.evidence}`)].join('\n');

export function registerPolicy(program: Command) {
  const policy = program.command('policy').description('promotion policy rules, grants, decisions and stages');
  policy
    .command('show')
    .description('rules in order, the default, and which isolation programs this machine has')
    .option('--probe', 'probe isolation again instead of using the cached result')
    .action(
      action((ctx, opts: { probe?: boolean }) => {
        const p = ctx.sys.settings().policy;
        const iso = probeIsolation({ fresh: !!opts.probe });
        ctx.out({ rules: p.rules, defaultEffect: p.defaultEffect, isolation: iso }, () =>
          [
            p.rules.length ? table(p.rules.map((r, i) => ({ n: i + 1, id: r.id, effect: r.effect, when: Object.entries(r.when).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('|') : v}`).join(' '), reason: r.reason ?? '' })), [{ key: 'n' }, { key: 'id' }, { key: 'effect' }, { key: 'when', max: 50 }, { key: 'reason', max: 40 }]) : 'no rules',
            `default when no rule matches and every check passes: ${p.defaultEffect}`,
            '',
            `isolation found here: ${iso.present.length ? iso.present.map((a) => a.detail).join('; ') : 'none found (Windows Sandbox, Docker, Podman)'}`,
            'Synaptome runs no package in it: a package with programs always needs a person to approve it',
          ].join('\n'),
        );
      }),
    );
  policy
    .command('presets')
    .description('what can and cannot be granted, and the preset templates (conservative, balanced) with every rule')
    .action(
      action((ctx) => {
        ctx.out({ permissions: PERMISSIONS_6, presets: PRESETS }, () =>
          [
            'permissions (never implied by one another):',
            ...PERMISSIONS_6.map((p) => `  ${p.label}${p.grantable ? '' : '  [not grantable]'}${p.note ? ` - ${p.note}` : ''}`),
            '',
            ...Object.entries(PRESETS).flatMap(([name, p]) => [`${name}: ${p.permissions.length ? p.permissions.join(', ') : 'nothing automatic'}`, ...p.rules.map((r) => `  - ${r}`), '']),
            'without a grant the default is to ask. Create one with: synaptome policy grant --preset balanced --publishers <a,b> --days 30 --budget 10 --yes',
          ].join('\n'),
        );
      }),
    );
  policy
    .command('grant')
    .description('create a standing grant from a preset: shows every rule, and needs --yes to create it')
    .requiredOption('--preset <name>', 'conservative or balanced')
    .option('--publishers <list>', 'comma-separated publishers it covers (required for presets that approve anything)', '')
    .option('--days <n>', 'days until it expires (1 to 365)', '30')
    .option('--budget <n>', 'automatic decisions per day (1 to 100)', '10')
    .option('--yes', 'confirm after reading the rules')
    .action(
      action((ctx, opts: { preset: string; publishers: string; days: string; budget: string; yes?: boolean }) => {
        const p = (PRESETS as any)[opts.preset];
        if (!p) throw new CliError(`unknown preset "${opts.preset}"`, EXIT.usage, 'synaptome policy presets');
        const list = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);
        const summary = [`preset ${opts.preset}: ${p.permissions.join(', ') || 'nothing automatic'}`, ...p.rules.map((r: string) => `  - ${r}`), `publishers: ${list(opts.publishers).join(', ') || '(none)'}`, `expires in ${opts.days} day(s); at most ${opts.budget} automatic decision(s) per day`];
        if (!opts.yes) throw new CliError('read the rules, then run again with --yes to create the grant', EXIT.blocked, summary.join('\n'));
        let g;
        try {
          assertOwner(cliOrigin(ctx.json), 'Creating a standing grant');
          g = createGrant(ctx.sys, { preset: opts.preset as any, publishers: list(opts.publishers), days: whole(opts.days, '--days'), dailyBudget: whole(opts.budget, '--budget'), by: 'cli' });
        } catch (e) {
          if (e instanceof PolicyError) throw new CliError(e.message, EXIT.usage);
          throw e;
        }
        ctx.out(g, () => [`created ${g.id}`, ...summary, `revoke with: synaptome policy revoke ${g.id} --reason "..."`].join('\n'));
      }),
    );
  policy
    .command('grants')
    .description("standing grants: what each covers, until when, and how much of today's budget it used")
    .option('--all', 'include revoked grants')
    .action(
      action((ctx, opts: { all?: boolean }) => {
        const rows = listGrants(ctx.sys, { all: opts.all });
        const today = new Date().toISOString().slice(0, 10);
        const used = (id: string) => ctx.sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM decision_ledger WHERE rule=? AND substr(at,1,10)=? AND undone_at IS NULL', id, today)!.n;
        ctx.out(rows, () => (rows.length ? table(rows.map((g) => ({ id: g.id, preset: g.preset, publishers: g.publishers.join(','), permissions: g.permissions.join(','), expires: localTime(g.expiresAt).slice(0, 10), today: `${used(g.id)}/${g.dailyBudget}`, state: g.revokedAt ? `revoked: ${g.revokeReason}` : Date.parse(g.expiresAt) < Date.now() ? 'expired' : 'active' })), [{ key: 'id' }, { key: 'preset' }, { key: 'publishers', max: 30 }, { key: 'permissions', max: 40 }, { key: 'expires' }, { key: 'today' }, { key: 'state', max: 30 }]) : 'no standing grants: nothing is approved automatically (synaptome policy presets)'));
      }),
    );
  policy
    .command('revoke <grantId>')
    .description('revoke a standing grant (decisions already taken stay in the ledger; undo them one by one)')
    .requiredOption('--reason <text>', 'why')
    .action(
      action((ctx, id: string, opts: { reason: string }) => {
        try {
          revokeGrant(ctx.sys, id, 'cli', opts.reason);
        } catch (e) {
          if (e instanceof PolicyError) throw new CliError(e.message, EXIT.notFound);
          throw e;
        }
        ctx.out({ ok: true, id }, () => `${id} revoked`);
      }),
    );
  policy
    .command('ledger')
    .description('every automatic decision: what, why it qualified, which rule, evidence, what changed, and how to undo it')
    .option('-n, --limit <n>', 'entries', '20')
    .option('--capability <id>', 'only this capability')
    .action(
      action((ctx, opts: { limit: string; capability?: string }) => {
        const rows = listLedger(ctx.sys, { limit: whole(opts.limit, '--limit'), capabilityId: opts.capability });
        ctx.out(rows, () => (rows.length ? rows.map((e) => [`#${e.id} ${localTime(e.at)}  ${e.action}  ${e.capabilityId}${e.undoneAt ? '  (undone)' : ''}`, `   rule: ${e.rule}`, `   why: ${e.why}`, `   changes: ${e.changes}`, `   undo: ${e.undo}`].join('\n')).join('\n') : 'no automatic decisions recorded'));
      }),
    );
  policy
    .command('undo <ledgerId>')
    .description('undo an automatic approval: the capability goes back to registered; the entry stays, marked undone')
    .action(
      action((ctx, id: string) => {
        let e;
        try {
          e = undoDecision(ctx.sys, whole(id, 'the decision id'), 'cli');
        } catch (err) {
          if (err instanceof PolicyError) throw new CliError(err.message, EXIT.notFound);
          throw err;
        }
        ctx.out(e, () => `decision #${e.id} undone: ${e.capabilityId} is registered again (not recommended or routed)`);
      }),
    );
  policy
    .command('stages <capabilityId>')
    .description('the fifteen stages of a capability version: facts (1-10) and permissions (11-15), each with its evidence')
    .action(
      action((ctx, id: string) => {
        const st = computeStages(ctx.sys, id);
        if (!st.length) throw new CliError(`No capability "${id}"`, EXIT.notFound);
        ctx.out(st, () => table(st.map((s) => ({ n: s.n, stage: s.label, status: s.status, evidence: s.evidence })), [{ key: 'n' }, { key: 'stage', max: 44 }, { key: 'status' }, { key: 'evidence', max: 80 }]));
      }),
    );
  policy
    .command('suspend-check')
    .description('suspend approved capabilities whose upstream was withdrawn, whose publisher changed, or whose latest audit is critical')
    .action(
      action((ctx) => {
        const r = applySuspensions(ctx.sys);
        ctx.out(r, () => (r.length ? r.map((x) => `suspended ${x.capabilityId}: ${x.reason}`).join('\n') : 'nothing to suspend'));
      }),
    );
  policy
    .command('test <capabilityId>')
    .description('evaluate the promotion gate for one capability without recording anything')
    .option('--host <host>', 'target host', 'claude-code')
    .action(
      action((ctx, id: string, opts: { host: string }) =>
        guard(() => {
          const g = promotionPolicy(ctx.sys, depsFor(ctx.sys)).evaluate(id, opts.host) as any;
          ctx.out(g, () => `${gateText(g)}\ndecided by: ${g.rule?.explanation ?? 'built-in checks'}`);
        }),
      ),
    );
  policy
    .command('set-rules <file>')
    .description('replace the rules with the JSON list in <file>; refused if any rule is invalid')
    .action(
      action(async (ctx, file: string) => {
        const rules: unknown = readJsonFile(file, 'list');
        const errors = validateRules(rules);
        if (errors.length) throw new CliError(`Rules not saved:\n  ${errors.join('\n  ')}`, EXIT.usage);
        assertOwner(cliOrigin(ctx.json), 'Replacing the policy rules');
        setSetting(ctx.sys.db, 'policy.rules', rules);
        emit(ctx.sys.db, 'policy.rules', null, { count: (rules as unknown[]).length });
        ctx.out({ ok: true, rules }, () => `${(rules as unknown[]).length} rule(s) saved`);
      }),
    );
}

export function registerAcquisition(program: Command) {
  program
    .command('evaluate [candidateId]')
    .description('acquire a candidate: quarantine, audit, score, test, register, gate')
    .option('--next <n>', 'process the next N candidates from the evaluation queue')
    .action(
      action(async (ctx, candidateId: string | undefined, opts: { next?: string }) => {
        const deps = depsFor(ctx.sys);
        if (!candidateId && !opts.next) throw new CliError('Give a candidate id or --next <n>', EXIT.usage, 'see the queue with: synaptome candidates --queue');
        const reports = candidateId ? [await guard(() => evaluateCandidate(ctx.sys, deps, candidateId))] : await evaluateQueue(ctx.sys, deps, whole(opts.next, '--next') ?? 1);
        const failed = reports.some((r) => 'error' in r);
        if (failed) process.exitCode = EXIT.error;
        ctx.out({ ok: !failed, reports }, () =>
          reports
            .map((r) => ('error' in r ? `${r.candidateId}: FAILED ${r.error}` : [`${r.candidateId} -> ${r.capabilityId ?? '(not registered)'}  state=${r.state} tier=${r.tier} trust=${r.trust} score=${r.score ?? 'n/a'}`, `  ${r.summary}`, r.unknowns.length ? `  unknown evidence: ${r.unknowns.join(', ')}` : '', r.gate ? gateText(r.gate).replace(/^/gm, '  ') : '', r.autoInstalled.length ? `  auto-installed to sandbox: ${r.autoInstalled.join(', ')}` : ''].filter(Boolean).join('\n')))
            .join('\n\n'),
        );
      }),
    );

  const skills = program.command('skills').alias('capabilities').description('browse the canonical capability registry');
  const listOpts = (c: Command) =>
    c.option('-k, --kind <kind>').option('-d, --domain <domain>').option('--status <status>').option('--trust <trust>').option('--tier <tier>').option('--origin <origin>', 'discovered | host-inventory | forge').option('--installed', 'only installed').option('--min-quality <n>').option('--sort <key>', 'relevance | quality | name | updated').option('-n, --limit <n>', 'rows', '25');
  const runList = (ctx: Ctx, q: string | undefined, o: any) => {
    for (const [name, allowed] of Object.entries({ kind: KINDS, status: CAPABILITY_STATUS, trust: TRUST, tier: TIERS, origin: ['discovered', 'host-inventory', 'forge'], sort: ['relevance', 'quality', 'name', 'updated'] })) oneOf(o[name], `--${name}`, allowed);
    const r = listCapabilities(ctx.sys, { q, kind: o.kind, domain: o.domain, status: o.status, trust: o.trust, tier: o.tier, origin: o.origin, installed: o.installed ? true : undefined, minQuality: whole(o.minQuality, '--min-quality', { min: 0, max: 100 }), sort: o.sort, limit: whole(o.limit, '--limit') });
    ctx.out(r, () => `${r.total} capability(ies)${q ? ` matching "${q}"` : ''}\n` + table(r.items.map((c) => ({ id: c.id, kind: c.kind, domain: c.domain, status: c.status, tier: c.tier, q: c.quality == null ? '' : c.quality.toFixed(0), installed: c.installedHosts.join(' '), description: c.description })), [{ key: 'id', max: 44 }, { key: 'kind' }, { key: 'domain' }, { key: 'status' }, { key: 'tier' }, { key: 'q' }, { key: 'installed', max: 22 }, { key: 'description', max: 60 }]));
  };
  listOpts(skills.command('search <query>').description('full-text search')).action(action((ctx, query: string, o: any) => runList(ctx, query, o)));
  listOpts(skills.command('list', { isDefault: true }).description('list with filters')).action(action((ctx, o: any) => runList(ctx, undefined, o)));
  skills.command('facets').description('counts per kind, domain, status, trust, tier').action(action((ctx) => { const fct = facets(ctx.sys); ctx.out(fct, () => Object.entries(fct).map(([k, v]) => `${k}: ${v.map((x) => `${x.v}=${x.n}`).join('  ')}`).join('\n')); }));

  program
    .command('inspect <capabilityId>')
    .description('full dossier: metadata, provenance, audit findings, score evidence, gate, installs')
    .option('--content', 'print the entry file')
    .action(
      action((ctx, id: string, opts: { content?: boolean }) => {
        const d = capabilityDossier(ctx.sys, id);
        if (!d) throw new CliError(`No capability "${id}"`, EXIT.notFound, 'find ids with: synaptome skills search <text>');
        const c = d.capability;
        const entry = opts.content ? readCapabilityEntry(ctx.sys, id) : null;
        ctx.out({ ...d, entry }, () =>
          [
            kv([['id', c.id], ['name', c.name], ['kind / domain', `${c.kind} / ${c.domain}`], ['status', `${c.status}   (approved ≠ installed ≠ activated)`], ['trust / tier', `${c.trust} / ${c.tier}`], ['publisher', c.publisher], ['source', `${c.record.provenance.sourceId}  ${c.record.provenance.url}`], ['pinned commit', c.record.commit], ['content', c.contentHash ?? 'none stored'], ['provenance', `${c.record.provenance.verified ? 'verified' : 'NOT verified'} — ${c.record.provenance.method}`], ['licence', `${c.record.license.spdx || 'unknown'} (${c.record.license.compatible}) — ${c.record.license.evidence}`], ['context cost', `≈ ${c.contextCost} tokens (estimate)`], ['installed', c.installedHosts.join(', ') || 'no'], ['description', c.description]]),
            '', d.score ? `quality score ${d.score.total}` : 'quality score: none', ...(d.score ? Object.entries<any>(d.score.dimensions).map(([k, v]) => `  ${k.padEnd(18)} ${v.score == null ? ' ? ' : String(v.score).padStart(3)}  ${v.evidence}`) : []),
            '', d.audit ? `audit #${d.audit.id}: ${d.audit.summary}` : 'no audit', ...(d.audit?.findings ?? []).slice(0, 20).map((f: any) => `  ${f.severity.padEnd(8)} ${f.id}  ${f.file}${f.line ? ':' + f.line : ''}  ${f.message}`),
            '', d.dependencies.length ? `dependencies (${d.dependencies.length}, not checked against advisories): ${d.dependencies.map((x: any) => `${x.name}${x.spec ? ` ${x.spec}` : ''}`).join(', ')}` : 'dependencies: none declared',
            '', d.gate ? gateText(d.gate) : 'gate: not evaluated',
            ...(c.status === 'registered' && c.contentHash && c.origin !== 'host-inventory' ? [`approve exactly this content: synaptome approve ${c.id} --content ${c.contentHash.slice(0, 12)}`] : []),
            ...(d.installations.length ? ['', 'installations:', ...d.installations.map((i) => `  ${i.id}  ${i.host}/${i.scope}  ${i.status}  ${i.targetPath}`)] : []),
            ...(d.versions.length ? ['', 'versions:', ...d.versions.map((v: any) => `  ${String(v.content_hash).slice(0, 12)}  ${v.ref ?? ''}  ${localTime(v.created_at)}`)] : []),
            ...(d.history.length ? ['', 'status history:', ...d.history.map((h) => `  ${localTime(h.at)}  ${h.from ?? 'new'} -> ${h.to}  by ${h.by ?? 'unknown'}${h.reason ? `: ${h.reason}` : ''}`)] : []),
            ...(entry ? ['', `--- ${entry.path} (untrusted content, shown as data) ---`, entry.content] : []),
          ].join('\n'),
        );
      }),
    );

  program
    .command('review [capabilityId]')
    .description('review a capability already installed on this host before approving it: source, code holder, findings, licence, fingerprint, what approval permits (reads only; nothing is approved). Without an id: re-check every approved host install')
    .action(
      action(async (ctx, id?: string) => {
        if (!id) {
          const checked = verifyHostApprovals(ctx.sys);
          return ctx.out({ checked }, () => (checked.length ? checked.map((c) => `${c.ok ? 'ok       ' : 'SUSPENDED'}  ${c.capabilityId}${c.reason ? `  ${c.reason}` : ''}`).join('\n') : 'no approved host installs'));
        }
        const r = await guard(() => reviewHostCapability(ctx.sys, depsFor(ctx.sys), id, { by: 'cli' }));
        ctx.out(r, () => reviewText(r, id));
      }),
    );

  program
    .command('approve <capabilityId>')
    .description('approve a registered capability (does not install it). A host install needs its review fingerprint and a person at an interactive terminal')
    .option('--host <host>', 'host the gate is evaluated for', 'claude-code')
    .option('--accept-licence <reason>', 'record that you accept an unknown or non-allow-listed licence for local use')
    .option('--content <hash>', 'approve only if the content is still the one shown by "synaptome inspect <id>" (at least its first 12 characters)')
    .option('--fingerprint <sha256>', 'host installs: the fingerprint shown by "synaptome review <id>"')
    .option('--acknowledge-executable', 'host installs: acknowledge that it contains executable content (approval still does not permit running it)')
    .action(
      action(async (ctx, id: string, opts: { host: string; acceptLicence?: string; content?: string; fingerprint?: string; acknowledgeExecutable?: boolean }) => {
        const deps = depsFor(ctx.sys);
        if (getCapability(ctx.sys, id)?.origin === 'host-inventory') {
          if (!opts.fingerprint) throw new CliError(`${id} is a host install: review it first`, EXIT.usage, `synaptome review ${id}, then: synaptome approve ${id} --fingerprint <the fingerprint it shows>`);
          if (!process.stdin.isTTY || !process.stdout.isTTY || ctx.json) throw new CliError(`Approving a host install needs a person at an interactive terminal; nothing was approved`, EXIT.blocked, `run it yourself in a terminal: synaptome approve ${id} --fingerprint ${opts.fingerprint}`, { reason: 'owner-only' });
          const r = await guard(() => reviewHostCapability(ctx.sys, deps, id, { by: 'cli' }));
          print(`${reviewText(r, id)}\n`);
          if (r.fingerprint !== opts.fingerprint) throw new CliError(`${id} changed since you reviewed it (reviewed ${opts.fingerprint.slice(0, 12)}, now ${r.fingerprint.slice(0, 12)}); nothing was approved`, EXIT.blocked, `review it again: synaptome review ${id}`);
          if (!r.approval.approvable) throw new CliError(`Cannot approve ${id}: ${r.approval.blockers.join('; ')}`, EXIT.blocked);
          const rl = (await import('node:readline/promises')).createInterface({ input: process.stdin, output: process.stdout });
          const typed = (await rl.question(`To approve ${id} for its scope above, type the first 12 characters of its fingerprint (anything else cancels): `)).trim();
          rl.close();
          if (typed !== r.fingerprint.slice(0, 12)) throw new CliError('Not confirmed; nothing was approved', EXIT.blocked);
          const by = `${os.userInfo().username}@terminal`;
          const out = await guard(() => adoptHostCapability(ctx.sys, deps, id, { fingerprint: opts.fingerprint!, by, acceptLicence: opts.acceptLicence, acknowledgeExecutable: opts.acknowledgeExecutable }));
          return ctx.out({ ok: true, capabilityId: id, status: 'approved', adoption: out.adoption, ledgerId: out.ledgerId }, () => `approved ${id} by ${by} (fingerprint ${out.adoption.fingerprint.slice(0, 12)}; scope: serve guidance only; decision #${out.ledgerId})\nundo: synaptome revoke ${id} --reason "<why>"`);
        }
        assertOwner(cliOrigin(ctx.json), 'A manual approval');
        const g = await guard(() => approve(ctx.sys, deps, id, { host: opts.host, acceptLicence: opts.acceptLicence, contentHash: opts.content }));
        ctx.out({ ok: true, capabilityId: id, status: 'approved', contentHash: g.contentHash, gate: g }, () => `approved ${id} (content ${g.contentHash?.slice(0, 12) ?? 'none'})\n${gateText(g)}`);
      }),
    );

  program
    .command('revoke <capabilityId>')
    .description("withdraw the owner's approval of a host install (it is again offered only as not approved; host files are untouched)")
    .requiredOption('-r, --reason <text>', 'why')
    .action(action(async (ctx, id: string, opts: { reason: string }) => { const ledgerId = await guard(() => revokeHostApproval(ctx.sys, id, { by: `${os.userInfo().username}@cli`, reason: opts.reason })); ctx.out({ ok: true, capabilityId: id, status: 'registered', ledgerId }, () => `approval of ${id} revoked (decision #${ledgerId})`); }));

  program
    .command('reject <capabilityId>')
    .description('reject a capability')
    .option('-r, --reason <text>', 'why', 'rejected by user')
    .action(action(async (ctx, id: string, opts: { reason: string }) => { await guard(() => reject(ctx.sys, id, opts.reason)); ctx.out({ ok: true, capabilityId: id, status: 'rejected' }, () => `rejected ${id}`); }));

  program
    .command('install <capabilityId>')
    .description('install an approved capability for a host (staged sandbox by default)')
    .option('--host <host>', 'target host', 'claude-code')
    .option('--real', 'install into the real host directory (needs --yes, a prior staged install, and budget)')
    .option('--yes', 'confirm a real install')
    .option('--project <dir>', "project whose .mcp.json receives an MCP server (default: setting hosts.claudeProject); user-scope config is never written")
    .option('--force', 'replace an installed copy that was edited; the edited files are kept as a backup')
    .option('--dry-run', 'show what would happen without writing')
    .action(
      action(async (ctx, id: string, opts: { host: string; real?: boolean; yes?: boolean; dryRun?: boolean; force?: boolean; project?: string }) => {
        const deps = depsFor(ctx.sys, { project: opts.project });
        const scope = opts.real ? 'real' : 'sandbox';
        if (opts.dryRun) {
          const d = capabilityDossier(ctx.sys, id);
          if (!d) throw new CliError(`No capability "${id}"`, EXIT.notFound);
          const adapter = await guard(() => deps.adapters.get(opts.host));
          let target = '';
          try { target = adapter.targetFor(d.capability as any, scope, ctx.sys.paths.sandboxHosts); } catch (e: any) { target = `(unavailable: ${e.message})`; }
          let blockedBy: string | null = null;
          try {
            mayInstall(ctx.sys, deps, id, { host: opts.host, scope, confirmReal: true });
          } catch (e) {
            blockedBy = (e as Error).message;
          }
          const plan = { capabilityId: id, host: opts.host, scope, target, status: d.capability.status, wouldProceed: !blockedBy, ...(blockedBy ? { blockedBy } : {}), files: d.capability.record.fileCount, adapter: adapter.status };
          ctx.out({ dryRun: true, ...plan }, () => `dry run — nothing written\n${kv(Object.entries(plan))}`);
          return;
        }
        if (scope === 'real' && opts.yes && !isOwnerChannel(cliOrigin(ctx.json))) {
          const r = autonomyInstall(ctx.sys, deps, id, { origin: cliOrigin(ctx.json), host: opts.host });
          if (!r.installed) throw new CliError(`${id} was not installed into the real host: ${r.reasons.join('; ')}`, EXIT.blocked, `a real install outside policy is the owner's: run it yourself in a terminal: synaptome install ${id} --real --yes`, { reason: 'policy-denied', decision: r.decision, reasons: r.reasons });
          ctx.out({ ok: true, installation: getInstallation(ctx.sys, r.installationId!) }, () => `installed ${id} by policy: ${r.reasons.join('; ')}`);
          return;
        }
        const inst = await guard(() => install(ctx.sys, deps, id, { host: opts.host, scope, confirmReal: !!opts.yes, force: !!opts.force }));
        ctx.out({ ok: true, installation: inst }, () => `installed ${id}\n${kv([['installation', inst.id], ['host / scope', `${inst.host} / ${inst.scope}`], ['target', inst.targetPath], ['verified', inst.verifyDetail], ...(inst.backupPath ? [['replaced files', inst.backupPath] as [string, string]] : []), ['rollback', `synaptome rollback ${inst.id}`]])}`);
      }),
    );

  program
    .command('downgrade <capabilityId>')
    .description('install an earlier version that was installed and verified before (see versions with: synaptome inspect <id>)')
    .requiredOption('--to <contentHash>', 'the version to return to: its content hash, or at least its first 8 characters')
    .option('--host <host>', 'target host', 'claude-code')
    .option('--real', 'downgrade the real host directory (needs --yes and a staged install of that version)')
    .option('--yes', 'confirm a real downgrade')
    .action(
      action(async (ctx, id: string, opts: { to: string; host: string; real?: boolean; yes?: boolean }) => {
        if (opts.real) assertOwner(cliOrigin(ctx.json), 'Putting an earlier version into a real host');
        const inst = await guard(() => downgrade(ctx.sys, depsFor(ctx.sys), id, { host: opts.host, scope: opts.real ? 'real' : 'sandbox', contentHash: opts.to, confirmReal: !!opts.yes }));
        ctx.out({ ok: true, installation: inst }, () => `installed earlier version ${inst.contentHash.slice(0, 12)} of ${id}\n${kv([['installation', inst.id], ['target', inst.targetPath], ['verified', inst.verifyDetail], ['undo', `synaptome rollback ${inst.id}`]])}`);
      }),
    );

  for (const [name, fn, desc] of [['rollback', rollback, 'undo an installation (puts back exactly what it replaced, if anything)'], ['uninstall', uninstall, 'remove an installation; or, with --everything, undo everything Synaptome created on this machine']] as const) {
    const cmd = program
      .command(`${name} ${name === 'uninstall' ? '[installationId]' : '<installationId>'}`)
      .description(desc)
      .option('--force', 'proceed even though the installed files were edited afterwards (a copy of the edited files is kept first)');
    if (name === 'uninstall')
      cmd
        .option('--everything', 'roll back every installation and disconnect every project this home made (lists only, without --yes)')
        .option('--yes', 'with --everything: do it')
        .option('--delete-data', 'with --everything --yes: also delete the home folder (registry, history, backups)');
    cmd.action(
        action(async (ctx, id: string | undefined, opts: { force?: boolean; everything?: boolean; yes?: boolean; deleteData?: boolean }) => {
          if (name === 'uninstall' && opts.everything) {
            if (id) throw new CliError('Give an installation id or --everything, not both', EXIT.usage);
            const { uninstallEverything } = await import('./setup');
            return uninstallEverything(ctx, opts);
          }
          if (!id) throw new CliError(`Missing installation id`, EXIT.usage, `list them with: synaptome installs${name === 'uninstall' ? '   (or remove everything: synaptome uninstall --everything)' : ''}`);
          if (opts.yes || opts.deleteData) throw new CliError('--yes and --delete-data only apply with --everything', EXIT.usage);
          if (name === 'rollback') assertMayRollBack(ctx.sys, id, cliOrigin(ctx.json));
          const r = await guard(() => fn(ctx.sys, depsFor(ctx.sys), id, { force: !!opts.force }));
          ctx.out({ ok: true, installation: r }, () =>
            [`${r.status.replace('_', ' ')}: ${id}`, `  target ${r.targetPath} ${r.restored ? `restored to installation ${r.restored} (from ${r.restoredFrom})` : r.restoredFrom ? `restored to what was there before (from ${r.restoredFrom})` : 'removed'}`, ...(r.preserved ? [`  your edited files were copied to ${r.preserved}`] : []), ...r.leftBehind.map((f) => `  could not delete ${f}: close the program that holds it and delete it, the host may still read it`)].join('\n'),
          );
        }),
      );
  }

  program
    .command('installs')
    .description('installation queue and history')
    .option('--all', 'include skills that were already on the host before Synaptome')
    .option('--status <status>', INSTALLATION_STATUS.join(' | '))
    .action(
      action((ctx, opts: { all?: boolean; status?: string }) => {
        oneOf(opts.status, '--status', INSTALLATION_STATUS);
        const rows = listInstallations(ctx.sys, { managedOnly: !opts.all, status: opts.status });
        const pending = listCapabilities(ctx.sys, { status: 'registered', origin: 'discovered', limit: 100 }).items;
        const ready = listCapabilities(ctx.sys, { status: 'approved', installed: false, limit: 100 }).items;
        ctx.out({ pendingApproval: pending, approvedNotInstalled: ready, installations: rows }, () =>
          [`pending approval (${pending.length}):`, table(pending.map((c) => ({ id: c.id, tier: c.tier, q: c.quality ?? '', name: c.name })), [{ key: 'id', max: 44 }, { key: 'tier' }, { key: 'q' }, { key: 'name', max: 40 }]), '', `approved, not installed (${ready.length}):`, table(ready.map((c) => ({ id: c.id, tier: c.tier })), [{ key: 'id', max: 44 }, { key: 'tier' }]), '', `installations (${rows.length}):`, table(rows.map((r) => ({ ...r, when: localTime(r.createdAt) })), [{ key: 'id' }, { key: 'capabilityId', title: 'capability', max: 36 }, { key: 'host' }, { key: 'scope' }, { key: 'status' }, { key: 'when' }])].join('\n'),
        );
      }),
    );

  program
    .command('installation <id>')
    .description('one installation record')
    .action(action((ctx, id: string) => { const i = getInstallation(ctx.sys, id); if (!i) throw new CliError(`No installation "${id}"`, EXIT.notFound); ctx.out(i, () => kv(Object.entries(i))); }));

  program
    .command('inventory')
    .description('index the skills already installed for the agents on this computer (read-only) and audit them')
    .option('--learn', 'also read the meaning of every skill now, not in the background with the first request')
    .action(
      action(async (ctx, opts: { learn?: boolean }) => {
        if (!ctx.json) process.stderr.write('indexing the skills of the agents on this computer (read-only)...\n');
        const { learnAll, openEncoder } = await import('../ranker');
        const found = await ingestInventory(ctx.sys, depsFor(ctx.sys));
        const r = opts.learn ? { ...found, learned: await learnAll(ctx.sys, ENCODER, openEncoder) } : found;
        ctx.out(r, () => [`scanned ${r.scanned}, indexed ${r.indexed}, unchanged ${r.unchanged}, failed ${r.failed}`, `tiers: A=${r.tiers.A} B=${r.tiers.B} C=${r.tiers.C}`, ...(r.flagged.length ? ['', 'flagged for review (critical findings; nothing was changed on disk):', ...r.flagged.slice(0, 30).map((x) => `  ${x.id}\n    ${x.reasons.join('\n    ')}`)] : [])].join('\n'));
      }),
    );

  program
    .command('audit')
    .description('security overview: blocked items, quarantine, critical findings, trust levels')
    .action(
      action((ctx) => {
        const blockedCands = listCandidates(ctx.sys, { state: 'blocked', limit: 100 }).items;
        const blockedCaps = listCapabilities(ctx.sys, { status: 'blocked', limit: 200 }).items;
        const recent = ctx.sys.db.all<any>('SELECT id, subject_type, subject_id, tier, trust, critical, summary, created_at FROM audits ORDER BY id DESC LIMIT 15');
        const fct = facets(ctx.sys);
        ctx.out({ blockedCandidates: blockedCands, blockedCapabilities: blockedCaps, trust: fct.trust, tiers: fct.tier, recentAudits: recent, adapters: [...depsFor(ctx.sys).adapters.list().map((a) => ({ id: a.id, status: a.status, evidence: a.statusEvidence })), ...unsupportedHosts().map((h) => ({ id: h.id, status: h.status, evidence: h.reason }))] }, () =>
          [`trust: ${fct.trust.map((x) => `${x.v}=${x.n}`).join('  ') || '-'}`, `tiers: ${fct.tier.map((x) => `${x.v}=${x.n}`).join('  ') || '-'}`, '', `quarantined and blocked candidates (${blockedCands.length}):`, table(blockedCands.map((c) => ({ id: c.id, name: c.name, source: c.sourceId })), [{ key: 'id' }, { key: 'name', max: 40 }, { key: 'source' }]), '', `blocked capabilities (${blockedCaps.length}):`, table(blockedCaps.slice(0, 20).map((c) => ({ id: c.id, origin: c.origin })), [{ key: 'id', max: 50 }, { key: 'origin' }]), '', 'recent audits:', table(recent, [{ key: 'id' }, { key: 'subject_type', title: 'type' }, { key: 'subject_id', title: 'subject', max: 20 }, { key: 'tier' }, { key: 'critical', title: 'crit' }, { key: 'summary', max: 70 }])].join('\n'),
        );
      }),
    );

  const update = program.command('update').description('update management (nothing is applied without an explicit command)');
  update.command('check', { isDefault: true }).description('ask sources whether acquired capabilities changed upstream').action(
    action(async (ctx) => {
      const r = await checkUpdates(ctx.sys, depsFor(ctx.sys).connectors);
      const failed = r.filter((x) => !x.ok).length;
      if (failed) process.exitCode = failed === r.length ? EXIT.unavailable : EXIT.error;
      ctx.out({ ok: !failed, checked: r.length - failed, changed: r.filter((x) => x.changed).length, failed, results: r }, () => (r.length ? table(r.map((x) => ({ ...x, changed: x.changed ? 'UPDATE' : x.ok ? '' : 'FAILED' })), [{ key: 'id' }, { key: 'name', max: 30 }, { key: 'changed' }, { key: 'detail', max: 70 }]) : 'no acquired capabilities to check yet'));
    }),
  );
  update.command('inspect <candidateId>').description('stage and audit the new upstream version; show the diff and risk changes').action(
    action(async (ctx, id: string) => {
      const r = await guard(() => inspectUpdate(ctx.sys, depsFor(ctx.sys), id));
      ctx.out(r, () => kv([['verdict', r.verdict], ['reasons', r.reasons.join('; ') || 'none'], ['ref', `${r.fromRef?.slice(0, 10)} -> ${r.toRef?.slice(0, 10)}`], ['tier', `${r.tier.from} -> ${r.tier.to}`], ['licence', `${r.licence.from || '?'} -> ${r.licence.to || '?'}`], ['added', r.files.added.join(', ') || '-'], ['removed', r.files.removed.join(', ') || '-'], ['changed', r.files.changed.join(', ') || '-'], ['new permissions', r.permissionsAdded.join(', ') || 'none']]));
    }),
  );
  update.command('apply <candidateId>').description('re-run acquisition at the new upstream version (previous version is kept for rollback)').action(
    action(async (ctx, id: string) => {
      const r = await guard(() => applyUpdate(ctx.sys, depsFor(ctx.sys), id));
      ctx.out(r, () => `${r.candidateId} -> ${r.capabilityId}: ${r.summary}`);
    }),
  );
}
