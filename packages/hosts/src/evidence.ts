import { z } from 'zod';
import { FEATURES, type Feature, type HostManifest } from './manifest';

/**
 * What is proven about a host, kept apart from what its manifest says. A record is one observation by the host lab
 * (scripts/host-lab.ts) or a person: which real host version did what, on which system, on which day. The level shown
 * anywhere in the product is computed from these records; nobody types a level in.
 */
export const evidenceSchema = z.object({
  host: z.string(),
  hostVersion: z.string().max(60),
  synaptome: z.string().max(40),
  os: z.string().max(60),
  date: z.iso.date(),
  /** fixture: files only; host: the real host program, no model; model: the real host with a model answering. */
  method: z.enum(['fixture', 'host', 'model']),
  checks: z.array(z.object({
    feature: z.enum([...FEATURES, 'lifecycle', 'activation']),
    /** config-read: the host listed or parsed it. loaded: the host started, connected to or indexed it. used: a model acted on it. */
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
export interface FeatureStatus { feature: Feature; level: Level; detail: string; version: string | null; date: string | null }

const RANK: Record<string, Level> = { used: 'end-to-end verified', loaded: 'native verified', 'config-read': 'configuration verified', placed: 'contract tested' };
const ORDER = ['used', 'loaded', 'config-read', 'placed'];

/** The highest stage with a passing record for the newest host version tested; a newer failure is never hidden by an older pass. */
export function featureStatus(m: HostManifest, feature: Feature, records: HostEvidence[]): FeatureStatus {
  const base = { feature, version: null, date: null };
  if (m.lifecycle === 'discontinued') return { ...base, level: 'unsupported', detail: m.note ?? 'the host is discontinued' };
  if (!m[feature]) return { ...base, level: 'unsupported', detail: m.unsupported?.[feature] ?? 'the host documents no such mechanism, or it was not confirmed' };
  const seen = records.filter((r) => r.host === m.id).flatMap((r) => r.checks.filter((c) => c.feature === feature).map((c) => ({ ...c, r })));
  for (const stage of ORDER) {
    const at = seen.filter((c) => c.stage === stage).sort((a, b) => b.r.date.localeCompare(a.r.date));
    if (!at.length) continue;
    const newest = at[0];
    if (newest.result === 'pass') return { feature, level: newest.r.method === 'fixture' ? 'contract tested' : RANK[stage], detail: newest.detail, version: newest.r.hostVersion, date: newest.r.date };
    if (newest.result === 'blocked' && !seen.some((c) => c.result === 'pass')) return { feature, level: 'blocked', detail: newest.detail, version: newest.r.hostVersion, date: newest.r.date };
  }
  const failed = seen.find((c) => c.result === 'fail');
  if (failed) return { feature, level: 'experimental', detail: `last check failed: ${failed.detail}`, version: failed.r.hostVersion, date: failed.r.date };
  return { ...base, level: feature === 'mcp' ? 'protocol compatible' : 'experimental', detail: `written from the host's documentation (${m.checked}); not yet checked against the host` };
}

export function hostMatrix(manifests: HostManifest[], records: HostEvidence[]) {
  return manifests.map((m) => ({ id: m.id, title: m.title, vendor: m.vendor, kind: m.kind, lifecycle: m.lifecycle, note: m.note ?? null, docs: m.docs, checked: m.checked, features: FEATURES.map((f) => featureStatus(m, f, records)) }));
}

/** The matrix as a Markdown table (docs/HOSTS.md and `hosts matrix --markdown`). */
export function matrixMarkdown(m: ReturnType<typeof hostMatrix>): string {
  const cell = (h: (typeof m)[number], k: string) => { const f = h.features.find((x) => x.feature === k)!; return f.level === 'unsupported' ? '–' : f.level; };
  return ['| Host | MCP | Skills | Instructions | Prompt hook | Checked version |', '|---|---|---|---|---|---|', ...m.filter((h) => h.lifecycle !== 'discontinued').map((h) => `| [${h.title}](${h.docs}) | ${cell(h, 'mcp')} | ${cell(h, 'skills')} | ${cell(h, 'instructions')} | ${cell(h, 'hooks')} | ${[...new Set(h.features.map((f) => f.version).filter(Boolean))].join(', ') || '–'} |`)].join('\n');
}
