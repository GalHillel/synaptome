import type { Command } from 'commander';
import { autonomyInstall, autonomyOverview, autonomyVerifyInstalls, emergencyStop, listAutonomyLog, reanchorAutonomyLog, resumeAutonomy, runAutonomy, setAutonomyProfile, verifyAutonomyLog, verifyHostApprovals } from '@synaptome/acquisition';
import { localTime, cliOrigin, defaultClaudeRoot } from '@synaptome/core';
import { autonomyForTask } from '@synaptome/router';
import { EXIT, action, kv, oneOf, whole } from '../ctx';
import { depsFor } from './acquisition';

const list = (s?: string) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : undefined);

export function registerAutonomy(program: Command) {
  const au = program.command('autonomy').description('the autonomous policy engine: status, profile, run, task, install, stop, verify, log');
  au.command('status', { isDefault: true }).description('what the engine may do and what it decided (DISCOVERED / EVALUATED / AUTO-AUTHORIZED / INSTALLED / LOADED / APPLIED / REJECTED / ROLLED BACK)').action(
    action((ctx) => {
      const o = autonomyOverview(ctx.sys);
      ctx.out(o, () => [
        kv([['mode', `${o.state.mode} (effective: ${o.state.effective}${o.state.tripped ? ', circuit breaker tripped' : ''}${o.state.emergencyStop ? ', EMERGENCY STOP' : ''})`], ['scope', `host installs ${o.state.localInventory ? 'yes' : 'no'}; publishers ${o.state.publishers.join(', ') || 'none'}; install roots ${o.state.installRoots.join(', ') || 'none'}`], ['budgets', `${o.state.allowedToday}/${o.state.dailyBudget} today, ${o.state.perTaskBudget} per task; breaker at ${o.state.failuresToTrip} failures in 24 h (${o.state.failures24h} now)`], ['decision log', o.log.ok ? `${o.log.entries} entries, chain intact` : `NOT TRUSTED: ${o.log.reason}${o.log.brokenAt ? ` (entry ${o.log.brokenAt})` : ''}; nothing is authorized until you accept it: synaptome autonomy reanchor --reason "<why>"`]]),
        '',
        `discovered ${o.discovered}  evaluated ${o.evaluated}  auto-authorized ${o.autoAuthorized}  installed ${o.installed}  loaded ${o.loaded}  applied ${o.applied}  rejected ${o.rejected}  quarantined ${o.quarantined}  rolled back ${o.rolledBack}`,
      ].join('\n'));
    }),
  );
  au.command('set')
    .description('change the autonomy profile (loosening only at an interactive terminal; tightening from anywhere)')
    .option('--mode <mode>', 'off | observe | autonomous | extended')
    .option('--local-inventory <yes|no>', 'host installs may be authorized by policy')
    .option('--publishers <list>', 'code holders whose discovered capabilities may be authorized by policy')
    .option('--install-roots <list>', 'folders a policy-authorized capability may be installed into')
    .option('--daily-budget <n>')
    .option('--per-task-budget <n>')
    .action(
      action((ctx, o: any) => {
        const patch: Record<string, unknown> = {};
        if (o.mode) patch.mode = o.mode;
        if (o.localInventory !== undefined) {
          const answer = o.localInventory.trim().toLowerCase();
          oneOf(answer, '--local-inventory', ['yes', 'no']);
          patch.localInventory = answer === 'yes';
        }
        if (o.publishers !== undefined) patch.publishers = list(o.publishers) ?? [];
        if (o.installRoots !== undefined) patch.installRoots = list(o.installRoots) ?? [];
        if (o.dailyBudget) patch.dailyBudget = whole(o.dailyBudget, '--daily-budget', { min: 0 });
        if (o.perTaskBudget) patch.perTaskBudget = whole(o.perTaskBudget, '--per-task-budget', { min: 0 });
        const st = setAutonomyProfile(ctx.sys, patch as any, { origin: cliOrigin(ctx.json), claudeRoot: defaultClaudeRoot() });
        ctx.out(st, () => `autonomy: ${st.mode} (effective ${st.effective})`);
      }),
    );
  au.command('stop').description('emergency stop: nothing is authorized or installed automatically until the owner resumes').option('-r, --reason <text>').action(action((ctx, o: any) => { const st = emergencyStop(ctx.sys, { origin: cliOrigin(ctx.json), reason: o.reason }); ctx.out(st, () => 'autonomy stopped'); }));
  au.command('resume').description('resume after an emergency stop (owner, at an interactive terminal)').action(action((ctx) => { const st = resumeAutonomy(ctx.sys, { origin: cliOrigin(ctx.json) }); ctx.out(st, () => `autonomy resumed (effective ${st.effective})`); }));
  au.command('reanchor').description('after the decision log failed its check and you looked at it: accept it as it is and start a new signed chain (owner, at an interactive terminal)').requiredOption('-r, --reason <text>', 'what you found').action(action((ctx, o: any) => { const c = reanchorAutonomyLog(ctx.sys, { origin: cliOrigin(ctx.json), reason: o.reason }); ctx.out(c, () => `log re-anchored (${c.entries} entries)`); }));
  au.command('run').description('evaluate every registered capability in scope and act on what policy allows').option('--dry-run', 'decide and report; change nothing').option('--limit <n>', '', '5000').action(
    action((ctx, o: any) => {
      const r = runAutonomy(ctx.sys, depsFor(ctx.sys), { origin: cliOrigin(ctx.json), dryRun: !!o.dryRun, limit: whole(o.limit, '--limit') });
      ctx.out(r, () => `${o.dryRun ? 'simulation: ' : ''}evaluated ${r.evaluated}: allow ${r.allow} (authorized ${r.authorized}), deny ${r.deny}, quarantine ${r.quarantine}, retry ${r.retry}; effective ${r.effective}`);
    }),
  );
  au.command('task <task>').description('one task end to end: propose, decide, route (serves only approved capabilities in autonomous mode)').option('--dry-run').action(
    action((ctx, task: string, o: any) => {
      const r = autonomyForTask(ctx.sys, depsFor(ctx.sys), task, { origin: cliOrigin(ctx.json), dryRun: !!o.dryRun });
      ctx.out(r, () => [`task ${r.taskId} (effective ${r.effective})`, `proposed: ${r.proposed.join(', ') || 'nothing'}`, ...r.decisions.map((d) => `  ${d.decision.padEnd(10)} ${d.capabilityId}${d.acted ? ' (authorized)' : ''}  ${d.reasons.join('; ')}`), `served: ${r.served.map((s) => s.capabilityId).join(', ') || 'nothing'}${r.decisionId ? ` (decision #${r.decisionId})` : ''}`].join('\n'));
    }),
  );
  au.command('install <capabilityId>').description('install a policy-approved capability into an owner-authorized root (staged, verified, rolled back on failure)').option('--dry-run').action(
    action((ctx, id: string, o: any) => {
      const r = autonomyInstall(ctx.sys, depsFor(ctx.sys), id, { origin: cliOrigin(ctx.json), dryRun: !!o.dryRun });
      ctx.out(r, () => `${r.decision}  ${id}  ${r.reasons.join('; ')}`);
      if (r.decision !== 'ALLOW') process.exitCode = EXIT.blocked;
    }),
  );
  au.command('verify').description('re-check approvals, installs and the decision log; suspend or roll back what drifted').action(
    action((ctx) => {
      const r = { approvals: verifyHostApprovals(ctx.sys), installs: autonomyVerifyInstalls(ctx.sys, depsFor(ctx.sys), { origin: cliOrigin(ctx.json) }), log: verifyAutonomyLog(ctx.sys) };
      ctx.out(r, () => [`approvals: ${r.approvals.filter((a) => !a.ok).length} suspended of ${r.approvals.length}`, `installs: ${r.installs.filter((i) => i.rolledBack).length} rolled back of ${r.installs.length}`, ...r.installs.filter((i) => i.needsPerson).map((i) => `  needs a person: ${i.installationId} (${i.state}): ${i.needsPerson}`), `log: ${r.log.ok ? `intact (${r.log.entries})` : `NOT TRUSTED: ${r.log.reason}`}`].join('\n'));
      if (!r.log.ok) process.exitCode = EXIT.error;
    }),
  );
  au.command('log').description('the signed decision log').option('--limit <n>', '', '30').action(
    action((ctx, o: any) => {
      const rows = listAutonomyLog(ctx.sys, { limit: whole(o.limit, '--limit') });
      ctx.out(rows, () => rows.map((r) => `#${r.id} ${localTime(r.at)} ${r.action.padEnd(9)} ${r.decision.padEnd(10)} ${(r.capabilityId ?? '-').padEnd(40)} ${r.actor} via ${r.origin}  ${r.reasons.join('; ').slice(0, 120)}`).join('\n') || 'no decisions yet');
    }),
  );
}
