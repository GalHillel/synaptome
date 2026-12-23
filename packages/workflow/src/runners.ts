import { spawn } from 'node:child_process';
import path from 'node:path';
import { type ModelProvider, findProgram, killProcessTree, launchCommand, treeKillable } from '@synaptome/core';
import { meteredCall } from './budget';
import type { Permission } from './definition';
import { type Runners, type StepRunner, StepError } from './engine';

export const noopRunner: StepRunner = async ({ input, signal }) => {
  const ms = Number(input.sleepMs ?? 0);
  if (ms > 0)
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(resolve, ms);
      signal.addEventListener('abort', () => (clearTimeout(t), reject(new Error('aborted'))), { once: true });
    });
  if (input.fail) throw new StepError(String(input.fail).trim(), input.retryable !== false);
  return { output: input.value !== undefined ? input.value : input };
};

export const approvalRunner: StepRunner = async ({ approval, input }) => {
  if (!approval) return { waiting: String(input.question ?? 'waiting for a person to approve') };
  return { output: { approved: approval.approved, by: approval.by, note: approval.note, at: approval.at } };
};

export const ACTION_PERMISSIONS: Record<string, Permission[] | ((args: any) => Permission[])> = {
  'capabilities.install': (a) => (a?.real ? ['installation'] : ['write']),
  'installations.rollback': ['installation'],
  'installations.uninstall': ['installation', 'delete'],
  'capabilities.approve': ['configuration'],
  'capabilities.reject': ['configuration'],
  'hostReview.approve': ['configuration'],
  'hostReview.revoke': ['configuration'],
  'hostReview.verify': ['write'],
  'hosts.connect': ['configuration'],
  'hosts.disconnect': ['configuration'],
  'hosts.check': ['shell'],
  'policy.revoke': ['configuration'],
  'policy.undo': ['configuration'],
  'autonomy.run': ['configuration', 'installation'],
  'autonomy.task': ['configuration', 'installation'],
  'autonomy.stop': ['configuration'],
  'autonomy.resume': ['configuration'],
  'autonomy.setProfile': ['configuration'],
  'inventory.run': ['write'],
  'notifications.read': ['write'],
  'routing.route': (a) => (a?.discover ? ['write', 'network'] : ['write']),
  'providers.test': ['api'],
  'workflows.start': ['api', 'network', 'write'],
  'workflows.resume': ['api', 'network', 'write'],
  'workflows.approve': ['configuration'],
  'workflows.cancel': ['write'],
  'scan.run': ['network'],
  'candidates.evaluate': ['network'],
  'queue.evaluateNext': ['network'],
  'updates.check': ['network'],
  'updates.inspect': ['network'],
  'updates.apply': ['network', 'write'],
  'sources.check': ['network'],
  'sources.setEnabled': ['configuration'],
  'sources.setBudget': ['configuration'],
  'settings.set': ['configuration'],
  'forge.new': ['write'],
  'forge.author': ['api'],
  'forge.check': ['write'],
  'forge.decide': ['configuration'],
};
export function permissionsFor(command: string, kind: 'query' | 'action', args: unknown): Permission[] | null {
  if (kind === 'query') return [];
  const p = ACTION_PERMISSIONS[command];
  return typeof p === 'function' ? p(args) : (p ?? null);
}

export interface CallSource {
  runId: string;
  step: string;
  signal: AbortSignal;
}
export interface ApiLike {
  call(name: string, args?: unknown, from?: CallSource): Promise<any>;
  commands: Record<string, { kind: 'query' | 'action'; title: string }>;
}

export function apiCallRunner(api: ApiLike): StepRunner {
  return async ({ input, step, once, runId, signal }) => {
    const name = String(input.command ?? '');
    const cmd = api.commands[name];
    if (!cmd) throw new StepError(`unknown API command "${name}"`, false);
    const needed = permissionsFor(name, cmd.kind, input.args);
    if (!needed) throw new StepError(`"${name}" is not available to workflows: the permissions it needs are not listed`, false);
    const missing = needed.filter((p) => !step.permissions.includes(p));
    if (missing.length) throw new StepError(`"${name}" needs the step to declare: ${missing.join(', ')}`, false);
    const call = () => api.call(name, input.args ?? {}, { runId, step: step.id, signal });
    try {
      return { output: cmd.kind === 'action' ? await once(call) : await call() };
    } catch (e: any) {
      throw new StepError(e?.message ?? String(e), e?.status ? e.status >= 500 : true);
    }
  };
}

export function modelRunner(model: ModelProvider | (() => Promise<ModelProvider>)): StepRunner {
  return async ({ sys, runId, input, step, signal }) => {
    if (!step.permissions.includes('api')) throw new StepError('a model step must declare the "api" permission', false);
    const prompt = String(input.prompt ?? '');
    if (!prompt) throw new StepError('a model step needs a prompt', false);
    const maxTokens = input.maxTokens == null ? 4096 : Number(input.maxTokens);
    if (!Number.isInteger(maxTokens) || maxTokens < 1) throw new StepError(`maxTokens must be a whole number of tokens, got ${JSON.stringify(input.maxTokens)}`, false);
    const provider = typeof model === 'function' ? await model() : model;
    const r = await meteredCall(sys, { runId, stepId: step.id, agent: 'model', providerId: provider.id, model: null }, provider, {
      prompt, system: input.system ? String(input.system) : undefined, timeoutMs: input.timeoutMs ? Number(input.timeoutMs) : undefined, maxTokens, signal,
    });
    return { output: { text: r.text, ms: r.ms, provider: provider.id, ...(r.truncated ? { truncated: true } : {}) } };
  };
}

export const shellRunner: StepRunner = async ({ sys, input, signal }) => {
  const cfg = sys.settings().workflow.shell;
  if (!cfg.enabled) throw new StepError('shell steps are turned off (setting workflow.shell.enabled)', false);
  const program = String(input.program ?? '');
  const args = Array.isArray(input.args) ? input.args.map(String) : [];
  const base = path.basename(program).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
  if (!program || !cfg.allow.map((a) => a.toLowerCase()).includes(base)) throw new StepError(`program "${program}" is not in workflow.shell.allow`, false);
  const file = path.isAbsolute(program) ? program : /[\\/]/.test(program) ? null : findProgram(program);
  if (!file) throw new StepError(`program "${program}" was not found on PATH; name a program on PATH or give its absolute path`, false);
  let command: ReturnType<typeof launchCommand>;
  try {
    command = launchCommand(file, args);
  } catch (e: any) {
    throw new StepError(e.message, false);
  }
  const passed = ['PATH', 'SYSTEMROOT', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR'].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []));
  const env: Record<string, string> = { ...Object.fromEntries(passed), HOME: sys.home, USERPROFILE: sys.home };
  return new Promise((resolve, reject) => {
    const child = spawn(command.file, command.args, { cwd: sys.home, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...command.options, ...treeKillable });
    let stdout = '';
    let stderr = '';
    const cap = (s: string, d: string) => (s.length < 65_536 ? s + d : s);
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout = cap(stdout, d)));
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr = cap(stderr, d)));
    signal.addEventListener('abort', () => killProcessTree(child), { once: true });
    child.on('error', (e) => reject(new StepError(`could not start ${program}: ${e.message}`, false)));
    child.on('close', (code) => (code === 0 ? resolve({ output: { code, stdout: stdout.slice(0, 65_536), stderr: stderr.slice(0, 65_536) } }) : reject(new StepError(`${program} exited with code ${code}: ${stderr.slice(0, 400)}`))));
  });
};

export function defaultRunners(opts: { api?: ApiLike; model?: Parameters<typeof modelRunner>[0]; agent?: StepRunner } = {}): Runners {
  return {
    noop: noopRunner,
    approval: approvalRunner,
    shell: shellRunner,
    ...(opts.agent ? { agent: opts.agent } : {}),
    ...(opts.api ? { 'api-call': apiCallRunner(opts.api) } : {}),
    ...(opts.model ? { model: modelRunner(opts.model) } : {}),
  };
}
