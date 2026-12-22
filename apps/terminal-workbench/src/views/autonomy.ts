import { type ViewDef, P, KV, BLANK, H, dim, strong, when } from '../kit';

/** D-075: the policy engine's decisions with their reasons; stop from here; the profile is changed in a terminal. */
export const view: ViewDef = {
  id: 'autonomy', title: 'Autonomy', filterHint: 'filter by capability, action or decision', empty: 'No autonomous decisions yet. The owner sets a profile with: synaptome autonomy set --mode autonomous ...',
  columns: [{ title: 'When', width: 17 }, { title: 'Action', width: 10 }, { title: 'Decision', width: 11 }, { title: 'Capability', width: 0 }],
  async load(api, f) {
    const q = f.toLowerCase();
    return (await api.call('autonomy.log', { limit: 200 }))
      .filter((r: any) => !q || `${r.capabilityId ?? ''} ${r.action} ${r.decision}`.toLowerCase().includes(q))
      .map((r: any) => ({ id: String(r.id), raw: r, cells: [dim(r.at.slice(0, 16).replace('T', ' ')), r.action, r.decision === 'ALLOW' ? { t: 'ALLOW', c: 'ok' as const } : r.decision === 'DENY' || r.decision === 'ROLLBACK' ? { t: r.decision, c: 'danger' as const } : { t: r.decision, c: 'warn' as const }, strong(r.capabilityId ?? '-')] }));
  },
  async inspect(api, item) {
    const r = item.raw;
    const o = await api.call('autonomy.overview');
    return [
      [strong(`#${r.id} ${r.action} ${r.decision}`)], P(`${r.actor} via ${r.origin}, ${when(r.at)}`, 'mid'), BLANK,
      H('Why'), ...r.reasons.map((x: string) => P(x, 'mid')), BLANK,
      H('Engine'), KV('mode', `${o.state.mode} (effective ${o.state.effective})`), KV('today', `${o.state.allowedToday}/${o.state.dailyBudget}`), KV('log', o.log.ok ? `chain intact (${o.log.entries})` : `NOT TRUSTED: ${o.log.reason}`, o.log.ok ? 'ok' : 'danger'),
      KV('stages', `evaluated ${o.evaluated} · authorized ${o.autoAuthorized} · installed ${o.installed} · loaded ${o.loaded} · applied ${o.applied} · rejected ${o.rejected} · quarantined ${o.quarantined} · rolled back ${o.rolledBack}`),
    ];
  },
  actions() {
    return [{ label: 'Emergency stop', hint: 'nothing automatic until the owner resumes', confirm: ['Stop all autonomous authorization and installation'], run: async (api) => (await api.call('autonomy.stop', { reason: 'stopped from the Terminal Workbench' }), 'autonomy stopped') }];
  },
};
