import { type ViewDef, type Line, mark, dim, mid, strong, when, H, P, KV, BLANK, section } from '../kit';

const LEVEL: Record<string, string> = { 'end-to-end verified': 'a model used it', 'native verified': 'the host loaded it', 'configuration verified': 'the host read it', 'contract tested': 'file tests', 'protocol compatible': 'from its documents', experimental: 'from its documents', blocked: 'blocked', unsupported: 'not offered' };
const FEATURE: Record<string, string> = { mcp: 'MCP server', skills: 'skills', instructions: 'instructions', hooks: 'prompt hook', agents: 'agents', commands: 'commands' };
const proof = (level: string): Line[number] => mark(['end-to-end verified', 'native verified'].includes(level) ? 'ok' : level === 'configuration verified' ? 'warn' : 'unknown', LEVEL[level]);
const target = (id: string) => ({ host: id, scope: 'project', project: process.cwd() });

/** Agent hosts: what is here, what is proven, and connecting one to the folder the workbench was started in. */
export const view: ViewDef = {
  id: 'hosts', title: 'Hosts', filterHint: 'filter agent hosts', empty: 'No host matches.',
  columns: [{ title: 'Agent host', width: 0 }, { title: 'State', width: 18 }, { title: 'MCP', width: 20, optional: true }, { title: 'Last connection', width: 18, optional: true }],
  async load(api, f) {
    const { hosts } = await api.call('hosts.list');
    const q = f.toLowerCase();
    const live = hosts.filter((h: any) => h.lifecycle !== 'discontinued' && (!q || `${h.id} ${h.title} ${h.vendor}`.toLowerCase().includes(q)));
    const here = live.filter((h: any) => h.detected.present || h.connections.length);
    const row = (h: any) => {
      const bad = h.connections.some((c: any) => c.status !== 'connected' || c.parts.some((p: any) => p.state !== 'ok'));
      return { id: `host:${h.id}`, raw: h, cells: [strong(h.title), h.connections.length ? mark(bad ? 'warn' : 'ok', bad ? 'needs a look' : 'connected') : h.detected.present ? mid('found') : dim('not here'), proof(h.features.find((x: any) => x.feature === 'mcp').level), dim(h.lastSeen ? when(h.lastSeen.at) : 'never')] };
    };
    const rest = live.filter((h: any) => !here.includes(h));
    return [section('On this machine', here.length), ...here.map(row), section('Also supported', rest.length), ...rest.map(row)];
  },
  async inspect(api, item) {
    const h = item.raw;
    const out: Line[] = [[strong(h.title)], P(`${h.vendor}  ${h.docs}`, 'dim'), ...(h.note ? [BLANK, P(h.note, 'mid')] : []), BLANK, H('What is proven'), ...h.features.map((x: any) => [{ t: FEATURE[x.feature].padEnd(14), c: 'dim' }, proof(x.level), { t: x.version ? `  ${x.version}` : '', c: 'dim' }] as Line), BLANK, KV('program', h.detected.program ?? 'not found'), KV('settings', h.detected.folder ?? 'not found')];
    for (const c of h.connections) out.push(BLANK, H(c.scope === 'user' ? 'Connected for your account' : `Connected in ${c.project}`), ...c.parts.map((p: any) => [mark(p.state === 'ok' ? 'ok' : 'warn', p.state), { t: `  ${p.part}  ${p.file}`, c: 'mid' }] as Line));
    if (h.scopes.includes('project') && !h.connections.some((c: any) => c.project === process.cwd())) {
      try {
        const plan = await api.call('hosts.plan', target(h.id));
        out.push(BLANK, H(`Connecting it in ${process.cwd()} would`), ...plan.changes.flatMap((c: any) => [P(`${c.action === 'create' ? 'create' : c.action === 'add' ? 'add to' : 'share'}  ${c.file}`, 'mid'), ...c.added.slice(0, 6).map((l: any) => P(`  + ${l.text}`, 'ok'))]), ...plan.notes.map((n: string) => P(n, 'dim')));
      } catch (e: any) {
        out.push(BLANK, P(`It cannot be connected in this folder: ${e.message}`, 'warn'));
      }
    }
    return out;
  },
  actions(item) {
    if (!item) return [];
    const h = item.raw;
    const here = h.connections.find((c: any) => c.project === process.cwd());
    return [
      ...(!here && h.scopes.includes('project') ? [{ label: 'Connect in this folder', hint: 'the details show every change', confirm: [`Writes the files shown in the details, in ${process.cwd()}`, 'Can be undone exactly'], run: async (api: any) => { const plan = await api.call('hosts.plan', target(h.id)); await api.call('hosts.connect', { ...target(h.id), expect: plan.fingerprint }); return `${h.title} is connected here`; } }] : []),
      ...h.connections.map((c: any) => ({ label: c.scope === 'user' ? 'Disconnect from your account' : `Disconnect from ${c.project}`, hint: 'keeps what you changed', confirm: ['Removes what Synaptome wrote and you did not change'], run: async (api: any) => { const r = await api.call('hosts.disconnect', { id: c.id }); return `${r.removed.length} removed, ${r.kept.length} kept`; } })),
      ...(h.detected.program ? [{ label: 'Ask the host what it loaded', hint: 'runs its read-only list commands', confirm: [`Runs ${h.title} without a model`], run: async (api: any) => { const r = await api.call('hosts.check', target(h.id)); return r.checks.length ? r.checks.map((c: any) => `${c.what}: ${c.sees ? 'sees Synaptome' : 'does not see it'}`).join('; ') : r.note; } }] : []),
    ];
  },
};
