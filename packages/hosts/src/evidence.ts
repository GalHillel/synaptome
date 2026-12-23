import { z } from 'zod';
import { FEATURES, type Feature, type HostManifest, type HostScope } from './manifest';

export const evidenceSchema = z.object({
  host: z.string(),
  hostVersion: z.string().max(60),
  synaptome: z.string().max(40),
  os: z.string().max(60),
  date: z.iso.date(),
  method: z.enum(['fixture', 'host', 'model']),
  checks: z.array(z.object({
    feature: z.enum([...FEATURES, 'lifecycle', 'activation']),
    stage: z.enum(['placed', 'config-read', 'loaded', 'used']),
    result: z.enum(['pass', 'fail', 'blocked']),
    detail: z.string().max(500),
    command: z.string().max(300).optional(),
  }).strict()).min(1),
  model: z.string().max(80).optional(),
}).strict();
export type HostEvidence = z.infer<typeof evidenceSchema>;

export const LEVELS = ['end-to-end verified', 'native verified', 'configuration verified', 'contract tested', 'protocol compatible', 'experimental', 'blocked', 'unsupported'] as const;
export type Level = (typeof LEVELS)[number];
export interface FeatureStatus { feature: Feature; level: Level; detail: string; version: string | null; date: string | null; scope: HostScope | null }

const RANK: Record<string, Level> = { used: 'end-to-end verified', loaded: 'native verified', 'config-read': 'configuration verified', placed: 'contract tested' };
const ORDER = ['used', 'loaded', 'config-read', 'placed'];

type Seen = HostEvidence['checks'][number] & { r: HostEvidence };
const scopeOf = (c: Seen) => (/^(project|user) scope:/.exec(c.detail)?.[1] ?? null) as HostScope | null;

function strongestPass(seen: Seen[]): Seen | null {
  for (const [i, stage] of ORDER.entries()) {
    const at = seen.filter((c) => c.stage === stage).sort((a, b) => b.r.date.localeCompare(a.r.date));
    if (at[0]?.result !== 'pass') continue;
    if (!seen.some((c) => c.result === 'fail' && ORDER.indexOf(c.stage) > i && c.r.date > at[0].r.date)) return at[0];
  }
  return null;
}

export function featureStatus(m: HostManifest, feature: Feature, records: HostEvidence[], only?: HostScope): FeatureStatus {
  const base = { feature, version: null, date: null, scope: null };
  if (m.lifecycle === 'discontinued') return { ...base, level: 'unsupported', detail: m.note ?? 'the host is discontinued' };
  if (!m[feature]) return { ...base, level: 'unsupported', detail: m.unsupported?.[feature] ?? 'the host documents no such mechanism, or it was not confirmed' };
  const seen = records.filter((r) => r.host === m.id).flatMap((r) => r.checks.filter((c) => c.feature === feature).map((c) => ({ ...c, r }))).filter((c) => !only || (scopeOf(c) ?? only) === only);
  const from = (level: Level, c: Seen, scope: HostScope | null = null, detail = c.detail): FeatureStatus => ({ feature, level, detail, version: c.r.hostVersion, date: c.r.date, scope });
  const passes = (only ? [only] : (['project', 'user'] as const)).flatMap((scope) => {
    const c = strongestPass(seen.filter((x) => (scopeOf(x) ?? scope) === scope));
    return c ? [{ scope, c }] : [];
  }).sort((a, b) => ORDER.indexOf(a.c.stage) - ORDER.indexOf(b.c.stage));
  if (passes.length) {
    const { scope, c } = passes[0];
    const other = scope === 'user' ? 'project' : 'user';
    const failed = seen.find((x) => scopeOf(x) === other && x.result === 'fail');
    const alone = passes.length === 1 && scopeOf(c) && (failed || (m[feature] as Record<string, unknown>)[other]);
    return from(c.r.method === 'fixture' ? 'contract tested' : RANK[c.stage], c, alone ? scope : null, alone && failed ? `${c.detail}; ${failed.detail}` : c.detail);
  }
  const newest = [...seen].sort((a, b) => b.r.date.localeCompare(a.r.date));
  const failed = newest.find((c) => c.result === 'fail');
  const blocked = newest.find((c) => c.result === 'blocked');
  if (blocked && !(failed && failed.r.date > blocked.r.date)) return from('blocked', blocked);
  if (failed) return from('experimental', failed, null, `last check failed: ${failed.detail}`);
  return { ...base, level: feature === 'mcp' ? 'protocol compatible' : 'experimental', detail: `written from the host's documentation (${m.checked}); not yet checked against the host` };
}

export function hostMatrix(manifests: HostManifest[], records: HostEvidence[]) {
  return manifests.map((m) => ({ id: m.id, title: m.title, vendor: m.vendor, kind: m.kind, lifecycle: m.lifecycle, note: m.note ?? null, docs: m.docs, checked: m.checked, features: FEATURES.map((f) => featureStatus(m, f, records)) }));
}

export function matrixMarkdown(m: ReturnType<typeof hostMatrix>): string {
  const cell = (h: (typeof m)[number], k: string) => { const f = h.features.find((x) => x.feature === k)!; return f.level === 'unsupported' ? '–' : `${f.level}${f.scope ? ` (${f.scope} scope)` : ''}`; };
  return ['| Host | MCP | Skills | Instructions | Prompt hook | Checked version |', '|---|---|---|---|---|---|', ...m.filter((h) => h.lifecycle !== 'discontinued').map((h) => `| [${h.title}](${h.docs}) | ${cell(h, 'mcp')} | ${cell(h, 'skills')} | ${cell(h, 'instructions')} | ${cell(h, 'hooks')} | ${[...new Set(h.features.map((f) => f.version).filter(Boolean))].join(', ') || '–'} |`)].join('\n');
}
