import { type ViewDef, type Line, mark, dim, mid, strong, when, H, P, KV, BLANK, section } from '../kit';

const providerMark = (p: any) => mark(p.status === 'VERIFIED' ? 'VERIFIED' : p.status === 'FAILED' ? 'fail' : 'UNSUPPORTED', p.status.toLowerCase());

export const view: ViewDef = {
  id: 'integrations', title: 'Integrations', filterHint: 'filter providers and hosts', empty: 'No providers or host adapters.',
  columns: [{ title: 'Provider / host', width: 0 }, { title: 'Status', width: 18 }, { title: 'Where', width: 22, optional: true }, { title: 'Detail', width: 30, optional: true }],
  async load(api, f) {
    const [providers, adapters, versions] = await Promise.all([api.call('providers.list'), api.call('system.adapters'), api.call('versions.panel').catch((e: any) => ({ problem: String(e?.message ?? e) }))]);
    const q = f.toLowerCase();
    const keep = (s: string) => !q || s.toLowerCase().includes(q);
    const p = providers.filter((x: any) => keep(`${x.id} ${x.title}`));
    const a = adapters.filter((x: any) => keep(`${x.id} ${x.title}`));
    const v: any = versions;
    const vrows = !v || v.unavailable
      ? []
      : v.problem
      ? [{ id: 'version:problem', raw: { type: 'version', v }, cells: [strong('Versions'), mark('fail', 'not readable'), mid(''), dim(v.problem)] }]
      : [
          { id: 'version:copy', raw: { type: 'version', v }, cells: [strong('This copy'), mid(v.running.version), mid(v.running.where), dim(`schema ${v.schema.database} of ${v.schema.code}`)] },
          { id: 'version:npm', raw: { type: 'version', v }, cells: [strong('Published on npm'), v.npm.error ? dim('not reachable') : mid(`latest ${v.npm.latest ?? 'none'}`), dim(v.npm.next ? `next ${v.npm.next}` : ''), dim(v.npm.error ?? '')] },
          { id: 'version:service', raw: { type: 'version', v }, cells: [strong('Service'), mid(v.service.state), dim(v.service.version ? `version ${v.service.version}` : ''), dim('')] },
          ...v.projects.filter((x: any) => x.stale).map((x: any) => ({ id: `version:project:${x.dir}`, raw: { type: 'version', v }, cells: [strong(`Project ${x.dir}`), mark('fail', 'stale launcher'), mid('synaptome self-update launchers --fix'), dim(x.stale)] })),
          ...(v.hosts ?? []).filter((x: any) => x.stale).map((x: any) => ({ id: `version:host:${x.host}:${x.project ?? ''}`, raw: { type: 'version', v }, cells: [strong(`Host ${x.host}`), mark('fail', 'out of date'), mid('synaptome repair --fix'), dim(x.stale)] })),
          ...(v.sessions.some((s: any) => s.note) ? [{ id: 'version:sessions', raw: { type: 'version', v }, cells: [strong('Open sessions'), mark('fail', 'old version'), mid(`${v.sessions.filter((s: any) => s.note).length} to restart`), dim('they keep the version they started with')] }] : []),
        ].filter((r) => keep(r.cells.map((c: any) => c.t).join(' ')));
    return [
      ...(vrows.length ? [section('Versions', vrows.length), ...vrows] : []),
      section('Model providers', p.length),
      ...p.map((x: any) => ({ id: `provider:${x.id}`, raw: { type: 'provider', ...x }, cells: [strong(x.title), providerMark(x), mid(x.location === 'local' ? 'stays on this machine' : 'leaves this machine'), dim(x.lastCheck ? `${when(x.lastCheck.at)} ${x.lastCheck.detail}` : 'never checked')] })),
      section('Host adapters', a.length),
      ...a.map((x: any) => ({ id: `host:${x.id}`, raw: { type: 'host', ...x }, cells: [strong(x.title), mark(x.status), mid(x.kinds.join(', ') || '-'), dim(x.detected?.present ? 'found on this machine' : 'not found')] })),
    ];
  },
  async inspect(_api, item) {
    const x = item.raw;
    if (x.type === 'version') {
      const v = x.v;
      if (v.problem) return [[strong('Versions in play')], BLANK, P('The versions could not be read.', 'warn'), P(v.problem, 'mid')];
      return [
        [strong('Versions in play')], BLANK,
        KV('this copy', `${v.running.version} (${v.running.where})`), KV('database schema', `${v.schema.database} of ${v.schema.code}: ${v.schema.note}`, v.schema.database === v.schema.code ? 'ok' : 'warn'),
        KV('npm', v.npm.error ? `not reachable: ${v.npm.error}` : `latest ${v.npm.latest ?? 'none'}, next ${v.npm.next ?? 'none'}`), KV('service', `${v.service.state}${v.service.version ? `, version ${v.service.version}` : ''}`),
        KV('last upgrade', v.lastUpgrade ? `${v.lastUpgrade.from} -> ${v.lastUpgrade.to ?? '?'} (${v.lastUpgrade.status})` : 'none recorded'), BLANK,
        H('Connected projects'), ...(v.projects.length ? v.projects.map((p: any) => P(`${p.stale ? '! ' : '  '}${p.dir}  ${p.stale ?? 'current'}`, p.stale ? 'warn' : 'mid')) : [P('none', 'dim')]), BLANK,
        H('Connected hosts'), ...(v.hosts?.length ? v.hosts.map((h: any) => P(`${h.stale ? '! ' : '  '}${h.host}  ${h.stale ?? 'current'}`, h.stale ? 'warn' : 'mid')) : [P('none', 'dim')]), BLANK,
        H('Sessions not ended'), ...(v.sessions.length ? v.sessions.slice(0, 10).map((s: any) => P(`${s.id.slice(0, 12)}  ${s.state}${s.note ? `  ${s.note}` : ''}`, s.note ? 'warn' : 'dim')) : [P('none', 'dim')]),
      ];
    }
    if (x.type === 'provider')
      return [
        [strong(x.title)], P(x.id, 'dim'), BLANK, [{ t: 'status        ', c: 'dim' }, providerMark(x)],
        KV('task text', x.location === 'local' ? 'stays on this machine' : 'leaves this machine', x.location === 'local' ? 'ok' : 'warn'),
        KV('privacy', x.allowedByPrivacy ? 'allowed by the privacy setting' : 'blocked by the privacy setting (local only)', x.allowedByPrivacy ? 'fg' : 'warn'),
        KV('enabled', x.enabled ? 'yes' : 'no'), KV('model', x.model ?? 'not set'), KV('billing', x.billing), KV('price', x.price ? JSON.stringify(x.price) : 'not configured'),
        BLANK, H('Last check'), ...(x.lastCheck ? [[mark(x.lastCheck.ok ? 'ok' : 'fail'), { t: `  ${when(x.lastCheck.at)}${x.lastCheck.model ? `  ${x.lastCheck.model}` : ''}`, c: 'mid' }] as Line, P(x.lastCheck.detail, 'dim')] : [P('Never checked. "Check this provider" makes one short live call and records the result.', 'mid')]),
      ];
    return [
      [strong(x.title)], P(x.id, 'dim'), BLANK, [{ t: 'status        ', c: 'dim' }, mark(x.status)], KV('installs', x.kinds.join(', ') || 'nothing'),
      KV('on this host', x.detected?.present ? 'found' : 'not found', x.detected?.present ? 'ok' : 'mid'), ...(x.detected?.detail ? [P(`              ${x.detected.detail}`, 'dim')] : []),
      BLANK, H('Evidence'), P(x.evidence, 'mid'),
    ];
  },
  actions(item) {
    if (!item || item.raw.type !== 'provider') return [];
    const p = item.raw;
    return [{
      label: 'Check this provider', hint: 'one live call',
      confirm: [p.location === 'remote' ? 'Sends one short test prompt off this machine' : 'Calls the local server once', 'The result becomes the provider status'],
      run: async (api) => { const r = await api.call('providers.test', { id: p.id }); return `${p.id}: ${r.ok ? 'verified' : 'not verified'} - ${r.detail}`; },
    }];
  },
};
