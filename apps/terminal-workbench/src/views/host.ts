import { type ViewDef, mark, dim, mid, strong, P, KV, BLANK, H } from '../kit';

const sevMark = (s: string) => mark(s === 'error' ? 'fail' : s === 'warning' ? 'warn' : 'ok', s);

/**
 * Host integration (M3): a read-only map of what acts on Claude Code (hooks, MCP servers, plugins, skills, status line)
 * and its findings. The list shows findings; the first row summarises the map. Nothing here edits a host file.
 */
export const view: ViewDef = {
  id: 'host', title: 'Host integration', filterHint: 'filter findings by text or code', empty: 'Nothing to show.',
  columns: [{ title: 'Finding', width: 0 }, { title: 'Severity', width: 11 }, { title: 'Code', width: 26, optional: true }],
  async load(api, f) {
    const q = f.toLowerCase();
    const r = await api.call('host.report');
    const summary = { id: 'summary', raw: { summary: true, report: r }, cells: [strong(`${r.hooks.length} hooks · ${r.mcp.length} MCP servers · ${r.plugins.length} plugins · ${r.findings.length} findings`), dim('map'), dim('')] };
    const rows = (r.findings as any[])
      .filter((x) => !q || `${x.message} ${x.code} ${x.where}`.toLowerCase().includes(q))
      .map((x, i) => ({ id: `f${i}`, raw: x, cells: [mid(x.message), sevMark(x.severity), dim(x.code)] }));
    return [summary, ...rows];
  },
  async inspect(_api, item) {
    if (item.raw.summary) {
      const r = item.raw.report;
      return [
        [strong('Host integration map')], BLANK,
        KV('claude home', r.claudeHome), KV('project', r.project ?? 'none configured'),
        KV('hooks', String(r.hooks.length)), KV('mcp servers', String(r.mcp.length)), KV('plugins', String(r.plugins.length)),
        KV('skills', r.skills.map((s: any) => `${s.scope}: ${s.count}`).join(', ') || 'none'),
        KV('status line', r.statusLine.find((s: any) => s.effective)?.origin ?? 'none'),
        KV('orchestrators', r.orchestrators.map((o: any) => o.name).join(', ') || 'none detected'),
        BLANK, H('Hooks by event'), BLANK,
        ...(r.hooks as any[]).slice(0, 40).map((h) => [strong(h.event), dim(`  ${h.scope}  `), mid(h.command.slice(0, 80))]),
        BLANK, P('Read only: Synaptome never edits these files. Each finding names a fix you can apply yourself.', 'dim'),
      ];
    }
    const x = item.raw;
    return [[strong(x.message)], BLANK, [{ t: 'severity      ', c: 'dim' }, sevMark(x.severity)], KV('code', x.code), KV('where', x.where), BLANK, P(x.fix ? `Suggested fix: ${x.fix}` : 'No fix suggested.', 'mid')];
  },
  actions() {
    return [];
  },
};
