import { localTime } from '@synaptome/core';
import type { Api } from '@synaptome/service';

export type Tone = 'fg' | 'mid' | 'dim' | 'accent' | 'ok' | 'warn' | 'danger';
export interface Seg {
  t: string;
  c?: Tone;
  b?: boolean;
}
export type Cell = string | Seg;
export type Line = Seg[];

export interface Item {
  id: string;
  cells: Cell[];
  raw: any;
  section?: boolean;
}
export interface Column {
  title: string;
  width: number;
  right?: boolean;
  optional?: boolean;
}
export interface Field {
  label: string;
  required?: boolean;
}
export interface Action {
  label: string;
  hint?: string;
  confirm?: string[] | ((api: Api) => Promise<string[]>);
  input?: Field | Field[];
  go?: string;
  run(api: Api, input: string, all?: string[]): Promise<string>;
}
export interface ViewDef {
  id: string;
  title: string;
  columns: Column[];
  filterHint: string;
  empty: string;
  load(api: Api, filter: string): Promise<Item[]>;
  inspect(api: Api, item: Item): Promise<Line[]>;
  actions(item: Item | null, marked: Item[]): Action[];
  takeFocus?(api: Api): string | null;
}

export const UNICODE = process.platform !== 'win32' || !!process.env.WT_SESSION || process.env.TERM_PROGRAM === 'vscode' || !!(process.env.SYNAPTOME_UNICODE ?? process.env.DRELQAVO_UNICODE);
export const G = UNICODE ? { on: '●', half: '◐', off: '○', no: '✕', warn: '▲', ok: '✓', box: '■', sel: '▸', mark: '◆', rule: '─', vrule: '│', dot: '·' } : { on: '*', half: 'o', off: '.', no: 'x', warn: '!', ok: '+', box: '#', sel: '>', mark: '+', rule: '-', vrule: '|', dot: '.' };
export const GLYPH = G;

export const STATUS: Record<string, [string, Tone, string?]> = {
  approved: [G.on, 'ok'], registered: [G.half, 'mid'], blocked: [G.no, 'danger'], rejected: [G.off, 'dim'], deprecated: [G.off, 'dim'],
  discovered: [G.off, 'dim'], queued: [G.half, 'accent'], quarantined: [G.warn, 'warn'], audited: [G.half, 'mid'],
  installed: [G.box, 'ok'], rolled_back: [G.off, 'dim', 'rolled back'], uninstalled: [G.off, 'dim'], failed: [G.no, 'danger'], superseded: [G.off, 'dim'],
  healthy: [G.on, 'ok'], unavailable: [G.no, 'danger'], degraded: [G.warn, 'warn'], unknown: ['?', 'dim'],
  completed: [G.on, 'ok'], skipped: [G.off, 'dim'], ok: [G.on, 'ok'], warn: [G.warn, 'warn'], fail: [G.no, 'danger'], pass: [G.ok, 'ok'],
  promoted: [G.on, 'ok'], held: [G.warn, 'warn'], draft: [G.off, 'dim'], checked: [G.half, 'mid'], evaluated: [G.half, 'mid'], 'eval-blocked': [G.warn, 'warn', 'eval blocked'],
  'auto-promote': [G.on, 'ok'], 'needs-approval': [G.half, 'warn', 'needs approval'], success: [G.on, 'ok'], partial: [G.half, 'warn'],
  succeeded: [G.ok, 'ok'], running: [G.half, 'accent'], waiting: [G.warn, 'warn', 'waiting for you'], pending: [G.off, 'dim'], cancelled: [G.off, 'dim'],
  VERIFIED: [G.on, 'ok', 'verified'], PARTIALLY_VERIFIED: [G.half, 'warn', 'partly verified'], EXPERIMENTAL: [G.half, 'warn', 'experimental'], UNSUPPORTED: [G.off, 'dim', 'unsupported'],
};
export function mark(s: string | null | undefined, label?: string): Seg {
  const m = STATUS[s ?? ''] ?? [G.dot, 'dim'];
  return { t: `${m[0]} ${label ?? m[2] ?? String(s ?? '-').replace(/_/g, ' ')}`, c: m[1] };
}
export const tier = (t: string): Seg => ({ t, c: t === 'A' ? 'ok' : t === 'B' ? 'warn' : 'danger', b: true });
export const dim = (t: unknown): Seg => ({ t: String(t ?? ''), c: 'dim' });
export const mid = (t: unknown): Seg => ({ t: String(t ?? ''), c: 'mid' });
export const strong = (t: unknown): Seg => ({ t: String(t ?? ''), b: true });
export const when = (iso?: string | null) => localTime(iso).slice(5, 16) || '-';
export const pct = (n: number) => `${Math.round(n * 100)}%`;

export const H = (t: string): Line => [{ t, c: 'accent', b: true }];
export const P = (t: string, c: Tone = 'fg'): Line => [{ t, c }];
export const KV = (k: string, v: unknown, c: Tone = 'fg'): Line => [{ t: `${k.padEnd(13)} `, c: 'dim' }, { t: v == null || v === '' ? '-' : String(v), c }];
export const BLANK: Line = [{ t: '' }];
export const section = (title: string, n?: number): Item => ({ id: `§${title}`, cells: [{ t: `${title}${n != null ? `  ${n}` : ''}`, c: 'accent', b: true }], raw: null, section: true });

export function findingLines(findings: any[], limit = 12): Line[] {
  if (!findings?.length) return [P('No findings.', 'mid')];
  return findings.slice(0, limit).flatMap((f) => [[mark(f.severity === 'critical' || f.severity === 'high' ? 'fail' : f.severity === 'medium' ? 'warn' : 'unknown', f.severity), { t: `  ${f.message}` }] as Line, P(`   ${f.file}${f.line ? `:${f.line}` : ''}`, 'dim')]);
}
export function gateLines(gate: any): Line[] {
  if (!gate) return [P('The promotion gate has not been evaluated.', 'mid')];
  return [[{ t: 'decision      ', c: 'dim' }, mark(gate.decision)], ...gate.checks.flatMap((c: any) => [[mark(c.result === 'unknown' ? 'warn' : c.result, c.result.padEnd(7)), { t: ` ${c.label}` }] as Line, P(`          ${c.evidence}`, 'dim')])];
}

export async function capabilityLines(api: Api, id: string): Promise<Line[]> {
  const d = await api.call('capabilities.get', { id });
  const c = d.capability;
  const r = c.record;
  return [
    [strong(c.name)], P(c.id, 'dim'), BLANK,
    [mark(c.status), { t: '   tier ' }, tier(c.tier), { t: `   trust ${c.trust.toLowerCase().replace(/_/g, ' ')}`, c: 'mid' }], BLANK,
    P(c.description), BLANK,
    ...(c.status === 'blocked' ? [P('Blocked by the security audit. Excluded from routing.', 'danger'), BLANK] : []),
    ...(c.origin === 'host-inventory' ? [P('Already on this host before Synaptome; indexed read-only.', 'mid'), BLANK] : []),
    KV('kind/domain', `${c.kind} / ${c.domain}`), KV('publisher', c.publisher), KV('source', r.provenance.url), KV('commit', r.commit ? r.commit.slice(0, 12) : ''),
    KV('provenance', `${r.provenance.verified ? 'verified' : 'NOT verified'} - ${r.provenance.method}`, r.provenance.verified ? 'ok' : 'warn'),
    KV('licence', `${r.license.spdx || 'unknown'} (${r.license.compatible})`, r.license.compatible === 'yes' ? 'ok' : 'warn'), P(`              ${r.license.evidence}`, 'dim'),
    KV('context', `~${c.contextCost} tokens (estimate)`), KV('permissions', Object.entries(r.permissions).filter(([, v]) => v).map(([k]) => k).join(', ') || 'none'),
    KV('installed', d.installations.filter((i: any) => i.status === 'installed').map((i: any) => `${i.host}/${i.scope}`).join(', ') || 'no'),
    BLANK, H(`Quality ${d.score ? d.score.total : 'not scored'}`),
    ...(d.score ? Object.entries<any>(d.score.dimensions).flatMap(([k, v]) => [[{ t: `${v.score == null ? ' ? ' : String(v.score).padStart(3)}  `, c: v.score == null ? 'warn' : 'fg', b: true }, { t: k }] as Line, P(`     ${v.evidence}`, 'dim')]) : []),
    BLANK, H('Promotion gate'), ...gateLines(d.gate),
    BLANK, H('Audit'), ...(d.audit ? [P(d.audit.summary, 'mid'), ...findingLines(d.audit.findings)] : [P('No audit recorded.', 'mid')]),
  ];
}

export const approveAction = (c: any): Action => {
  const lic = c.record?.license?.compatible ?? 'unknown';
  return {
    label: 'Approve', hint: 'makes it installable and routable; installs nothing',
    confirm: async (api) => {
      const { gate } = await api.call('capabilities.get', { id: c.id });
      return [`Approve ${c.name} (tier ${c.tier}, quality ${c.quality ?? 'n/a'})`, ...(gate ? gate.checks.filter((x: any) => x.result !== 'pass').map((x: any) => `${x.result}: ${x.label}`) : ['unknown: the promotion gate has not been evaluated'])];
    },
    input: lic === 'yes' ? undefined : { label: `Licence is ${lic === 'no' ? 'not on the allow list' : 'unknown'}. Why do you accept it for local use?`, required: true },
    run: async (api, input) => (await api.call('capabilities.approve', { id: c.id, contentHash: c.contentHash, acceptLicence: input || undefined }), `${c.name} approved`),
  };
};
export const rejectAction = (c: any): Action => ({ label: 'Reject', hint: 'will not be routed or installed', input: { label: 'Reason (optional)' }, confirm: [`Reject ${c.name}`], run: async (api, input) => (await api.call('capabilities.reject', { id: c.id, reason: input }), `${c.name} rejected`) });
export const installAction = (c: any): Action => ({ label: 'Install to sandbox host', hint: 'staged install; real host untouched', run: async (api) => `staged at ${(await api.call('capabilities.install', { id: c.id })).targetPath}` });
const removes = (i: any) => [`Remove ${i.targetPath}`, i.scope === 'real' ? 'This changes a REAL host directory' : 'Sandbox host only'];
export const undoActions = (i: any): Action[] => [
  { label: `Roll back (${i.scope})`, hint: i.previousId ? 'restores the previous version' : 'removes it from the host', confirm: removes(i), run: async (api) => `${(await api.call('installations.rollback', { id: i.id })).status.replace('_', ' ')}` },
  { label: `Uninstall (${i.scope})`, confirm: removes(i), run: async (api) => `${(await api.call('installations.uninstall', { id: i.id })).status}` },
];
const reviewText = (r: any) =>
  [
    `${r.name}: ${r.source.path}${r.source.rootIsLink ? ` -> ${r.source.realPath}` : ''}`,
    `origin ${r.source.plugin ? `plugin ${r.source.plugin}` : r.source.origin}; code holder ${r.codeHolder ?? 'not established'}; ${r.provenance}`,
    ...(r.declared ? [`plugin declares ${r.declared.repository ?? 'no repository'}, licence ${r.declared.licence ?? 'none'} (manifest claim; not verified)`] : []),
    `security Tier ${r.security.tier}: ${r.security.critical} critical, ${r.security.high} high; licence ${r.licence.spdx} (${r.licence.compatible})`,
    `executable ${r.risk.executable ? 'YES' : 'no'}; external access ${r.risk.externalAccess ? 'YES' : 'no'}; links ${r.links.length}`,
    `permits: ${r.permits.join('; ')}`,
    `does NOT permit: ${r.doesNotPermit.join('; ')}`,
    `fingerprint ${r.fingerprint}`,
    r.approval.current ? `approved by ${r.approval.current.approvedBy}` : r.approval.approvable ? `approvable${r.approval.requires.length ? `; needs ${r.approval.requires.join(', ')}` : ''}` : `cannot be approved: ${r.approval.blockers.join('; ')}`,
  ].join('\n');
export const hostReviewActions = (c: any): Action[] => {
  const review: Action = { label: 'Review (host install)', hint: 'reads only; approves nothing', run: async (api) => `\n${reviewText(await api.call('hostReview.get', { id: c.id }))}` };
  if (c.status === 'approved') return [review, { label: 'Revoke approval', hint: 'offered again only as not approved; host untouched', input: { label: `Why revoke the approval of ${c.name}?`, required: true }, confirm: [`Revoke the approval of ${c.name}`, 'Its reviewed snapshot is no longer served'], run: async (api, v) => { if (!v?.trim()) return 'a reason is required'; await api.call('hostReview.revoke', { id: c.id, reason: v }); return `approval of ${c.name} revoked`; } }];
  if (c.status !== 'registered') return [review];
  return [
    review,
    {
      label: 'Approve after review',
      hint: 'bound to the fingerprint you reviewed',
      input: { label: 'Type the first 12 characters of the fingerprint shown by Review (if its licence needs your acceptance: then a space and why you accept it for local use)', required: true },
      confirm: [`Approve ${c.name} for routing and serving its reviewed guidance`, 'Does not permit running its scripts, installing it, MCP or secrets', 'Any later change to its files, links or location suspends it'],
      run: async (api, typed) => {
        const [confirm = '', ...rest] = (typed ?? '').trim().split(/\s+/);
        const reason = rest.join(' ').trim();
        const r = await api.call('hostReview.get', { id: c.id });
        if (confirm !== r.fingerprint.slice(0, 12)) throw new Error('type the first 12 characters of the fingerprint to confirm; nothing was approved');
        if (!r.approval.approvable) return `cannot be approved: ${r.approval.blockers.join('; ')}`;
        const needsLicence = r.licence.compatible !== 'yes' && !r.licence.accepted;
        if (needsLicence && !reason) return `its licence (${r.licence.spdx}) needs your stated acceptance: type the 12 characters, a space, then why you accept it for local use`;
        await api.call('hostReview.approve', { id: c.id, fingerprint: r.fingerprint, confirm, acceptLicence: needsLicence ? reason : undefined, acknowledgeExecutable: r.risk.executable });
        return `${c.name} approved (fingerprint ${r.fingerprint.slice(0, 12)})`;
      },
    },
    rejectAction(c),
  ];
};

export function capabilityActions(c: any, installs: any[] = []): Action[] {
  if (!c) return [];
  const a: Action[] = [];
  if (c.origin === 'host-inventory') a.push(...hostReviewActions(c));
  if (c.status === 'registered' && c.origin !== 'host-inventory') a.push(approveAction(c), rejectAction(c));
  const managed = (c.installedHosts ?? []).filter((h: string) => !h.endsWith(':external'));
  if (c.status === 'approved' && !managed.length) a.push(installAction(c));
  for (const i of installs.filter((x) => x.capabilityId === c.id && x.status === 'installed')) a.push(...undoActions(i));
  return a;
}

export function outcome(parts: { text: string; failed: boolean }[], none: string): string {
  const text = parts.map((p) => p.text).join(' | ');
  if (parts.length && parts.every((p) => p.failed)) throw new Error(text);
  return text || none;
}
const scanned = (r: { reports: any[] }) => outcome(r.reports.map((x) => ({ failed: x.status === 'failed' || x.status === 'skipped', text: `${x.sourceId}: ${x.status === 'completed' ? '' : `${x.status}, `}${x.found} found, ${x.added} new${x.error ? ` (${x.error})` : x.status === 'skipped' && x.notes?.length ? ` (${x.notes[0]})` : ''}` })), 'no source was scanned');
export const evaluated = (name: string, r: any) => ({ failed: !!r.error, text: r.error ? `${name}: failed, ${r.error}` : `${name}: ${r.state}, tier ${r.tier}${r.gate ? `, ${r.gate.decision}` : ''}` });

export const GLOBAL_ACTIONS: Action[] = [
  { label: 'Scan for new capabilities', hint: 'broad discovery: GitHub + MCP registry', run: async (api) => scanned(await api.call('scan.run', { mode: 'broad' })) },
  { label: 'Search sources for a topic', hint: 'need-driven discovery', input: { label: 'What are you looking for?', required: true }, run: async (api, q) => scanned(await api.call('scan.run', { mode: 'need', query: q })) },
  { label: 'Scan one GitHub repository', input: { label: 'owner/name', required: true }, run: async (api, repo) => scanned(await api.call('scan.run', { repo })) },
  { label: 'Evaluate next queued candidate', hint: 'quarantine, audit, score, gate', run: async (api) => outcome((await api.call('queue.evaluateNext', { n: 1 })).map((r: any) => evaluated(r.capabilityId ?? r.candidateId, r)), 'the evaluation queue is empty') },
  { label: 'Check for updates', hint: 'never installs anything', run: async (api) => { const r = await api.call('updates.check'); return `${r.filter((x: any) => x.changed).length} update(s) among ${r.filter((x: any) => x.ok).length} checked${r.some((x: any) => !x.ok) ? `, ${r.filter((x: any) => !x.ok).length} could not be checked` : ''}`; } },
  { label: 'Check source health', run: async (api) => (await api.call('sources.check')).map((s: any) => `${s.id}: ${s.health}`).join(' | ') },
  { label: 'Index local host inventory', hint: 'read-only audit of installed skills', run: async (api) => { const r = await api.call('inventory.run'); return `${r.indexed} indexed, ${r.unchanged} unchanged, ${r.flagged.length} flagged`; } },
  { label: 'Route a task', input: { label: 'Describe the task', required: true }, run: async (api, task) => { const d = await api.call('routing.route', { task }); return `decision #${d.id}: ${d.selected.map((s: any) => s.name).join(', ') || 'nothing selected'}${d.gaps.length ? `; ${d.gaps.length} gap(s)` : ''}`; } },
];
