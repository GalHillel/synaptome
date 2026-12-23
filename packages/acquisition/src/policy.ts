import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type CapabilityRow, type Settings, type Sys, findProgram, getCandidate, listingRepo, pj } from '@synaptome/core';

export type PolicyRule = Settings['policy']['rules'][number];
export interface RuleMatch {
  rule: PolicyRule | null;
  effect: 'deny' | 'require-approval' | 'allow-auto';
  explanation: string;
}

const list = (v: string | string[] | undefined) => (v == null ? [] : Array.isArray(v) ? v : [v]).map(String);
const lower = (v: string[]) => v.map((x) => x.toLowerCase());

export function codeHolder(cand: { repo?: string | null; publisherKey?: string | null }): string | null {
  const key = cand.publisherKey && !cand.publisherKey.startsWith('name:') ? cand.publisherKey : cand.repo && /^[\w.-]+\/[\w.-]+$/.test(cand.repo) ? `github:${cand.repo.split('/')[0]}` : null;
  return key ? key.slice(key.indexOf(':') + 1).toLowerCase() : null;
}

export function policyFacts(sys: Sys, cap: CapabilityRow) {
  const candidate = cap.candidateId ? getCandidate(sys, cap.candidateId) : null;
  return {
    kind: cap.kind,
    tier: cap.tier,
    trust: cap.trust,
    licence: cap.record.license?.spdx || 'unknown',
    permission: Object.entries(cap.record.permissions ?? {}).filter(([, v]) => v).map(([k]) => k),
    publisher: cap.record.publisher || cap.publisher || '',
    holder: candidate ? codeHolder(candidate) : null,
    stated: candidate ? listingRepo(candidate)?.split('/')[0] ?? null : null,
    source: candidate?.sourceId ?? '',
    origin: cap.origin,
    name: cap.name,
  };
}
export type PolicyFacts = ReturnType<typeof policyFacts>;

const publishersFor = (effect: PolicyRule['effect'], facts: PolicyFacts) => lower((effect !== 'allow-auto' ? [facts.publisher, facts.holder, facts.stated] : facts.source ? [facts.holder] : [facts.publisher]).filter((p): p is string => !!p));

export function ruleMatches(rule: PolicyRule, facts: PolicyFacts): boolean {
  for (const [key, raw] of Object.entries(rule.when ?? {})) {
    const want = list(raw as string | string[]);
    if (key === 'namePattern') {
      if (!want.some((p) => safeRegex(p)?.test(facts.name))) return false;
      continue;
    }
    if (!FIELDS.has(key)) return false;
    const have = key === 'permission' ? lower(facts.permission) : key === 'publisher' ? publishersFor(rule.effect, facts) : [String(facts[key as keyof PolicyFacts]).toLowerCase()];
    if (!lower(want).some((w) => have.includes(w))) return false;
  }
  return true;
}

export function decideByRules(settings: Settings, facts: PolicyFacts): RuleMatch {
  for (const rule of settings.policy.rules ?? []) {
    if (ruleMatches(rule, facts)) return { rule, effect: rule.effect, explanation: `rule "${rule.id}" (${rule.effect})${rule.reason ? `: ${rule.reason}` : ''}` };
  }
  const d = settings.policy.defaultEffect ?? 'allow-auto';
  return { rule: null, effect: d, explanation: `no rule matched; default ${d}` };
}

export function denyList(settings: Settings, facts: PolicyFacts): { denied: string | null; unusable: string[] } {
  const { denyPublishers, denyNamePatterns } = settings.policy;
  const names = publishersFor('deny', facts);
  const publisher = denyPublishers.find((p) => names.includes(p.toLowerCase()));
  const pattern = denyNamePatterns.find((p) => safeRegex(p)?.test(facts.name));
  return {
    denied: publisher ? `publisher "${publisher}" is denied` : pattern ? `the name "${facts.name}" matches the denied pattern ${pattern}` : null,
    unusable: denyNamePatterns.filter((p) => !safeRegex(p)),
  };
}

export function criticalInContent(sys: Sys, contentHash: string, rules?: string): number | null {
  const audit = sys.db.get<{ critical: number; findings: string }>(`SELECT critical, findings FROM audits WHERE content_hash=? ${rules ? 'AND rules=?' : ''} ORDER BY id DESC LIMIT 1`, contentHash, ...(rules ? [rules] : []));
  return audit ? audit.critical - pj<{ id: string }[]>(audit.findings, []).filter((f) => f.id === 'policy-deny-rule').length : null;
}

export function deniedByPolicy(sys: Sys, cap: CapabilityRow): string | null {
  const settings = sys.settings();
  const facts = policyFacts(sys, cap);
  if (denyList(settings, facts).denied) return 'a deny rule matches its publisher or name';
  const rule = decideByRules(settings, facts);
  return rule.effect === 'deny' ? `policy rule: ${rule.explanation}` : null;
}

const FIELDS = new Set(['kind', 'tier', 'trust', 'licence', 'permission', 'publisher', 'source', 'origin', 'namePattern']);

export function validatePolicySetting(key: string, value: unknown): string[] {
  const at = (name: string) => (key === 'policy' ? (value as Record<string, unknown> | null)?.[name] : key === `policy.${name}` ? value : undefined);
  const errors: string[] = [];
  for (const name of ['denyPublishers', 'denyNamePatterns']) {
    const entries = at(name);
    if (entries === undefined) continue;
    if (!Array.isArray(entries) || entries.some((e) => typeof e !== 'string' || !e.trim())) errors.push(`policy.${name} must be a list of texts`);
    else if (name === 'denyNamePatterns') for (const p of entries) if (!safeRegex(p)) errors.push(`policy.denyNamePatterns: "${p}" is not a valid regular expression`);
  }
  const rules = at('rules');
  return rules === undefined ? errors : [...errors, ...validateRules(rules)];
}

export function validateRules(rules: unknown): string[] {
  const errors: string[] = [];
  if (!Array.isArray(rules)) return ['rules must be a list'];
  const ids = new Set<string>();
  rules.forEach((r: any, i) => {
    const at = `rule ${i + 1}${r?.id ? ` (${r.id})` : ''}`;
    if (!r || typeof r !== 'object') return void errors.push(`${at}: not an object`);
    if (typeof r.id !== 'string' || !r.id) errors.push(`${at}: id is required`);
    else if (ids.has(r.id)) errors.push(`${at}: duplicate id`);
    else ids.add(r.id);
    if (!['deny', 'require-approval', 'allow-auto'].includes(r.effect)) errors.push(`${at}: effect must be deny, require-approval or allow-auto`);
    if (!r.when || typeof r.when !== 'object' || !Object.keys(r.when).length) errors.push(`${at}: "when" must name at least one field`);
    for (const [k, v] of Object.entries<any>(r.when ?? {})) {
      if (!FIELDS.has(k)) errors.push(`${at}: unknown field "${k}"`);
      const entries = Array.isArray(v) ? v : [v];
      if (!entries.length || entries.some((x) => typeof x !== 'string' || !x.trim())) errors.push(`${at}: "${k}" must name at least one value`);
    }
    for (const p of list(r.when?.namePattern)) if (!safeRegex(p)) errors.push(`${at}: namePattern "${p}" is not a valid regular expression`);
  });
  return errors;
}

function safeRegex(p: string): RegExp | null {
  try {
    return new RegExp(p, 'i');
  } catch {
    return null;
  }
}

export interface IsolationStatus {
  present: { id: 'windows-sandbox' | 'docker' | 'podman'; detail: string }[];
  checkedAt: string;
}

let cached: IsolationStatus | null = null;

export function probeIsolation(opts: { fresh?: boolean; run?: typeof spawnSync; exists?: (p: string) => boolean; find?: (name: string) => string | null } = {}): IsolationStatus {
  if (cached && !opts.fresh && !opts.run) return cached;
  const run = opts.run ?? spawnSync;
  const present: IsolationStatus['present'] = [];
  if (process.platform === 'win32') {
    const exe = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsSandbox.exe');
    if ((opts.exists ?? fs.existsSync)(exe)) present.push({ id: 'windows-sandbox', detail: `${exe} is present` });
  }
  for (const id of ['docker', 'podman'] as const) {
    const program = (opts.find ?? findProgram)(id);
    if (!program) continue;
    const r = run(program, ['version', '--format', '{{.Server.Version}}'], { encoding: 'utf8', timeout: 5000, windowsHide: true });
    if (r.status === 0 && String(r.stdout).trim()) present.push({ id, detail: `${id} server ${String(r.stdout).trim()}` });
  }
  const status = { present, checkedAt: new Date().toISOString() };
  if (!opts.run) cached = status;
  return status;
}

export function dynamicTestCheck(hasExecutableContent: boolean, probe: () => IsolationStatus) {
  if (!hasExecutableContent) return { result: 'pass' as const, evidence: 'no executable content; static analysis covers it' };
  const found = probe().present.map((p) => p.id).join(', ');
  return { result: 'unknown' as const, evidence: `not run: Synaptome has no test that runs a package in isolation${found ? ` (${found} is present, and was not checked for isolation)` : ''}; a person must review the code` };
}
