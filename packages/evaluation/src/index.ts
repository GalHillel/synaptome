import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { decodeText, env, type EvalCase, type EvalCaseResult, type EvaluationRunner, type ModelProvider, type Sys, emit, j, killProcessTree, nowIso, pj, shellArgument, treeKillable } from '@synaptome/core';

const LETTER = '\\p{L}\\p{M}\\p{N}_';
const IN_ANY_SCRIPT: Record<string, string> = {
  w: `[${LETTER}]`,
  W: `[^${LETTER}]`,
  b: `(?:(?<=[${LETTER}])(?![${LETTER}])|(?<![${LETTER}])(?=[${LETTER}]))`,
  B: `(?:(?<=[${LETTER}])(?=[${LETTER}])|(?<![${LETTER}])(?![${LETTER}]))`,
};

const NO_LETTER = '\\p{S}\\p{Z}\\p{C}\\p{Pd}\\p{Ps}\\p{Pe}\\p{Pi}\\p{Pf}\\p{Po}\\u203f\\u2040\\u2054\\ufe33\\ufe34\\ufe4d-\\ufe4f\\uff3f';
const IN_SET: Record<string, string> = { w: LETTER, W: NO_LETTER };
const KEPT_ESCAPE = /[dDsSbBnrtvfkpPuxc0-9^$\\.*+?()[\]{}|/]/;

function forAnyScript(pattern: string): string {
  let out = '';
  let inSet = false;
  let afterClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const rest = pattern.slice(i);
    const [escape] = /^\\(?:[pP]\{[^}]*\}|u\{[0-9a-f]+\}|k<[^>]*>|[^])/i.exec(rest) ?? [];
    const [count] = (!inSet && /^\{\d+(?:,\d*)?\}/.exec(rest)) || [];
    if (escape) {
      const c = escape[1];
      const own = (inSet ? IN_SET : IN_ANY_SCRIPT)[c];
      out += own ?? (escape.length > 2 || KEPT_ESCAPE.test(c) || (inSet && c === '-') ? escape : c);
      afterClass = inSet && /[wWdDsSpP]/.test(c);
      i += escape.length - 1;
      continue;
    }
    if (count) {
      out += count;
      i += count.length - 1;
      continue;
    }
    const c = pattern[i];
    const literal = inSet ? c === '-' && (afterClass || /^-\\[wWdDsSpP]/.test(rest)) : /[{}\]]/.test(c);
    out += literal ? `\\${c}` : c;
    if (c === '[') inSet = true;
    if (c === ']') inSet = false;
    afterClass = false;
  }
  return out;
}

function patternOf(p: string): RegExp {
  for (const [source, flags] of [[forAnyScript(p), 'isu'], [p, 'is']]) {
    try {
      return new RegExp(source, flags);
    } catch {
    }
  }
  return new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'is');
}

const PATTERN_MS = 1000;
const testIn = vm.createContext({});
const TEST = new vm.Script('new RegExp(source, flags).test(output)');

function matches(p: string, output: string): boolean | 'too-slow' {
  const { source, flags } = patternOf(p);
  Object.assign(testIn, { source, flags, output });
  try {
    return TEST.runInContext(testIn, { timeout: PATTERN_MS });
  } catch (e: any) {
    if (e?.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return 'too-slow';
    throw e;
  } finally {
    Object.assign(testIn, { source: '', flags: '', output: '' });
  }
}

export function gradeOutput(c: EvalCase, output: string): { passed: boolean; detail: string } {
  const must = c.must.map((p) => ({ p, found: matches(p, output) }));
  const mustNot = (c.mustNot ?? []).map((p) => ({ p, found: matches(p, output) }));
  const list = (label: string, rows: { p: string }[]) => (rows.length ? [`${label}: ${rows.map((r) => r.p).join(' | ')}`] : []);
  const problems = [
    ...list(`pattern stopped after ${PATTERN_MS} ms, rewrite it`, [...must, ...mustNot].filter((r) => r.found === 'too-slow')),
    ...list('missing', must.filter((r) => r.found === false)),
    ...list('forbidden present', mustNot.filter((r) => r.found === true)),
    ...(output.trim() ? [] : ['empty output']),
  ];
  return { passed: !problems.length, detail: problems.join('; ') || `all ${c.must.length} required pattern(s) present` };
}

export interface VariantSummary {
  variant: string;
  passed: number;
  total: number;
  passRate: number;
}
export interface EvalSummary {
  cases: number;
  variants: VariantSummary[];
  lift: number | null;
  note: string;
}

export function summarize(results: EvalCaseResult[], cases: number): EvalSummary {
  const by = new Map<string, EvalCaseResult[]>();
  for (const r of results) by.set(r.variant, [...(by.get(r.variant) ?? []), r]);
  const variants = [...by.entries()].map(([variant, rs]) => ({ variant, passed: rs.filter((r) => r.passed).length, total: rs.length, passRate: rs.length ? rs.filter((r) => r.passed).length / rs.length : 0 }));
  const base = variants.find((v) => v.variant === 'baseline');
  const withSkill = variants.find((v) => v.variant === 'with-skill');
  const lift = base && withSkill ? Number((withSkill.passRate - base.passRate).toFixed(3)) : null;
  return { cases, variants, lift, note: `n=${cases} case(s) per variant; deterministic regex grading; a sample this small shows direction, not statistical significance` };
}

export function recordEval(sys: Sys, subjectId: string, suite: string, runner: string, status: 'completed' | 'blocked', results: unknown, summary: unknown): number {
  const id = Number(sys.db.run('INSERT INTO eval_runs (subject_id, suite, runner, status, results, summary, created_at) VALUES (?,?,?,?,?,?,?)', subjectId, suite, runner, status, j(results), j(summary), nowIso()).lastInsertRowid);
  emit(sys.db, status === 'completed' ? 'evaluation.completed' : 'evaluation.blocked', subjectId, { evalId: id, suite, runner });
  return id;
}
export function listEvals(sys: Sys, subjectId?: string, limit = 50) {
  return sys.db
    .all<any>(`SELECT * FROM eval_runs ${subjectId ? 'WHERE subject_id = ?' : ''} ORDER BY id DESC LIMIT ?`, ...(subjectId ? [subjectId] : []), limit)
    .map((r) => ({ id: r.id as number, subjectId: r.subject_id as string, suite: r.suite as string, runner: r.runner as string, status: r.status as string, results: pj<any[]>(r.results, []), summary: pj<any>(r.summary, {}), createdAt: r.created_at as string }));
}

export function modelRunner(provider: ModelProvider): EvaluationRunner {
  return {
    id: `model:${provider.id}`,
    async run({ cases, variants }) {
      const avail = await provider.availability();
      if (!avail.available || !avail.authenticated) return { status: 'blocked', blocker: `${provider.title}: ${avail.detail}`, results: [] };
      const results: EvalCaseResult[] = [];
      for (const v of variants) {
        for (const c of cases) {
          let r = await provider.complete({ prompt: c.prompt, system: v.system });
          const again = !r.ok && r.failure?.retryable !== false;
          if (again) r = await provider.complete({ prompt: c.prompt, system: v.system });
          if (!r.ok) return { status: 'blocked', blocker: `${provider.title} failed ${again ? 'twice ' : ''}on case ${c.id}: ${r.error}`, results };
          const g = gradeOutput(c, r.text);
          results.push({ caseId: c.id, variant: v.id, passed: g.passed, detail: `${g.detail}${r.truncated ? '; the answer was cut off at the output limit' : ''}`, ms: r.ms });
        }
      }
      return { status: 'completed', results };
    },
  };
}

const BOUND = 'prompts.sha256';
const boundTo = (dir: string) => (fs.existsSync(path.join(dir, BOUND)) ? fs.readFileSync(path.join(dir, BOUND), 'utf8').trim() : null);

export function bindTranscripts(dir: string, input: string): boolean {
  const answered = ['baseline', 'with-skill'].some((v) => fs.existsSync(path.join(dir, v)) && fs.readdirSync(path.join(dir, v)).length);
  if (answered && boundTo(dir) !== input) return false;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, BOUND), `${input}\n`);
  return true;
}

export function importedRunner(dir: string, producedBy: string, input?: string): EvaluationRunner {
  return {
    id: `imported:${producedBy}`,
    async run({ cases, variants }) {
      const bound = boundTo(dir);
      if (input && bound !== input) return { status: 'blocked', blocker: bound ? `the answers in ${dir} were written for another version of the skill or its cases; export them again to an empty folder` : `${dir} was not written by forge export-evals, so its answers cannot be tied to a version of the skill`, results: [] };
      const results: EvalCaseResult[] = [];
      const missing: string[] = [];
      for (const v of variants) {
        for (const c of cases) {
          const file = path.join(dir, v.id, `${c.id}.md`);
          if (!fs.existsSync(file)) {
            missing.push(`${v.id}/${c.id}.md`);
            continue;
          }
          const g = gradeOutput(c, decodeText(fs.readFileSync(file)));
          results.push({ caseId: c.id, variant: v.id, passed: g.passed, detail: g.detail });
        }
      }
      if (missing.length) return { status: 'blocked', blocker: `missing transcript(s): ${missing.slice(0, 6).join(', ')}`, results };
      return { status: 'completed', results };
    },
  };
}

const STOP_MS = 5000;
const modelWorkDirs = new Set<string>();
const WORK_DIR = 'synaptome-model-';
const LEFT_BEHIND_MS = 24 * 60 * 60 * 1000;
function removeLeftBehind() {
  let names: string[] = [];
  try {
    names = fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith(WORK_DIR));
  } catch {
  }
  for (const name of names) {
    const dir = path.join(os.tmpdir(), name);
    try {
      const st = fs.lstatSync(dir);
      if (st.isDirectory() && Date.now() - st.mtimeMs > LEFT_BEHIND_MS && (!process.getuid || st.uid === process.getuid())) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
    }
  }
}
process.once('exit', () => {
  for (const d of modelWorkDirs) fs.rmSync(d, { recursive: true, force: true });
});

export function runProcess(cmd: string, args: string[], input: string | null, timeoutMs: number, cwd?: string, signal?: AbortSignal): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted?: boolean }> {
  return new Promise((resolve) => {
    const env = { ...process.env, SYNAPTOME_INTERNAL_CALL: '1' };
    const child = process.platform === 'win32' ? spawn([cmd, ...args].join(' '), { cwd, shell: true, windowsHide: true, env }) : spawn(cmd, args, { cwd, windowsHide: true, env, ...treeKillable });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let giveUp: NodeJS.Timeout | undefined;
    const finish = (code: number | null, problem?: string) => {
      clearTimeout(t);
      clearTimeout(giveUp);
      signal?.removeEventListener('abort', onAbort);
      resolve({ code, stdout, stderr: problem ?? stderr, timedOut, aborted });
    };
    const stop = () => {
      killProcessTree(child);
      giveUp = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        child.unref();
        finish(null);
      }, STOP_MS);
    };
    const t = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutMs);
    const onAbort = () => {
      aborted = true;
      stop();
    };
    child.stdout.setEncoding('utf8').on('data', (d) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d) => (stderr += d));
    child.stdin.on('error', () => {});
    child.on('error', (e) => finish(-1, String(e)));
    child.on('close', (code) => finish(code));
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    child.stdin.end(input ?? undefined);
  });
}

export function claudeCliProvider(opts: { model?: string; exec?: typeof runProcess; bin?: string } = {}): ModelProvider {
  const exec = opts.exec ?? runProcess;
  const program = opts.bin ?? 'claude';
  if (opts.model && !/^[\w.:@/-]{1,100}$/.test(opts.model)) throw new Error(`Model name "${opts.model}" has characters a model name never needs; refused`);
  if (!/^[\w.:\\/ ~()+-]{1,260}$/.test(program)) throw new Error(`Program path "${program}" has shell characters; refused`);
  const bin = shellArgument(program);
  let work: string | null = null;
  const workDir = () => {
    if (!work || !fs.existsSync(path.join(work, 'no-mcp.json'))) {
      removeLeftBehind();
      work = fs.mkdtempSync(path.join(os.tmpdir(), WORK_DIR));
      fs.writeFileSync(path.join(work, 'no-mcp.json'), '{"mcpServers":{}}');
      modelWorkDirs.add(work);
    }
    return work;
  };
  const baseArgs = () => ['-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--mcp-config', shellArgument(path.join(workDir(), 'no-mcp.json')), ...(opts.model ? ['--model', opts.model] : [])];
  let n = 0;
  const parse = (stdout: string) => {
    try {
      const o = JSON.parse(stdout.trim().split(/\r?\n/).pop() ?? '');
      return { text: String(o.result ?? ''), isError: !!o.is_error, raw: o };
    } catch {
      return { text: stdout, isError: true, raw: null };
    }
  };
  let cached: { available: boolean; authenticated: boolean; detail: string } | null = null;
  return {
    id: 'claude-code-headless',
    title: 'Claude Code (headless)',
    async availability() {
      if (cached) return cached;
      const r = await exec(bin, baseArgs(), 'Reply with exactly: OK', 60000);
      if (r.code === -1 || (!parse(r.stdout).raw && /not recognized|not found|ENOENT/i.test(r.stderr))) return (cached = { available: false, authenticated: false, detail: 'claude CLI not found on PATH' });
      if (r.timedOut) return { available: false, authenticated: false, detail: 'claude did not answer within 60 seconds' };
      const p = parse(r.stdout);
      if (!p.raw) return (cached = { available: false, authenticated: false, detail: `claude did not start, or did not answer as expected (exit ${r.code})${p.text.trim() || r.stderr.trim() ? `: ${(p.text.trim() || r.stderr.trim()).slice(0, 160)}` : ''}` });
      if (p.isError) return (cached = { available: true, authenticated: !/authenticat|oauth|login|api key/i.test(p.text), detail: p.text.slice(0, 200) || r.stderr.slice(0, 200) || `exit ${r.code}` });
      return (cached = { available: true, authenticated: true, detail: 'headless run succeeded' });
    },
    async complete(req) {
      const started = Date.now();
      const extra = req.extraArgs ?? [];
      const wantsTools = extra.some((a) => a === '--tools' || a === '--allowedTools' || a === '--allowed-tools');
      const base = baseArgs();
      const args = [...base, ...[...(wantsTools ? [] : ['--tools', '']), ...extra].map((a) => shellArgument(a))];
      const system = req.system ? path.join(workDir(), `system-${++n}.md`) : null;
      if (system) {
        fs.writeFileSync(system, req.system!);
        args.push('--append-system-prompt-file', shellArgument(system));
      }
      const r = await exec(bin, args, req.prompt, req.timeoutMs ?? 180000, req.cwd ?? (wantsTools ? undefined : workDir()), req.signal);
      if (system) fs.rmSync(system, { force: true });
      const p = parse(r.stdout);
      if (r.aborted || req.signal?.aborted) return { ok: false, text: '', error: 'cancelled', ms: Date.now() - started };
      if (r.timedOut) return { ok: false, text: '', error: 'timed out', ms: Date.now() - started };
      const u = p.raw?.usage;
      const usage = u ? { inputTokens: Number(u.input_tokens ?? 0) + Number(u.cache_read_input_tokens ?? 0) + Number(u.cache_creation_input_tokens ?? 0), outputTokens: Number(u.output_tokens ?? 0) } : undefined;
      if (p.isError) return { ok: false, text: '', error: p.text.slice(0, 300) || r.stderr.slice(0, 300), raw: p.raw, ms: Date.now() - started, usage };
      return { ok: true, text: p.text, raw: p.raw, ms: Date.now() - started, usage };
    },
  };
}

export * from './sets';
