import { type ViewDef, P, KV, BLANK, H, dim, strong, when } from '../kit';

/** Standing grants (M6): what may be approved without asking; inspecting one shows its rules and its recent decisions. */
export const view: ViewDef = {
  id: 'grants', title: 'Grants', filterHint: 'filter by grant or publisher', empty: 'No standing grants: nothing is approved automatically. Create one with: synaptome policy grant',
  columns: [{ title: 'Grant', width: 0 }, { title: 'Preset', width: 13 }, { title: 'Publishers', width: 28 }, { title: 'Expires', width: 11 }, { title: 'Today', width: 7, right: true }, { title: 'State', width: 9 }],
  async load(api, f) {
    const q = f.toLowerCase();
    return (await api.call('policy.grants'))
      .filter((g: any) => !q || `${g.id} ${g.publishers.join(' ')}`.toLowerCase().includes(q))
      .map((g: any) => ({ id: g.id, raw: g, cells: [strong(g.id), g.preset, g.publishers.join(', '), dim(g.expiresAt.slice(0, 10)), `${g.usedToday}/${g.dailyBudget}`, g.state === 'active' ? { t: 'active', c: 'ok' as const } : dim(g.state)] }));
  },
  async inspect(api, item) {
    const g = item.raw;
    const ledger = (await api.call('policy.ledger', { limit: 200 })).filter((e: any) => e.rule === g.id).slice(0, 10);
    return [
      [strong(g.id)], P(`preset ${g.preset}`, 'mid'), BLANK,
      KV('permissions', g.permissions.join(', ') || 'nothing automatic'), KV('publishers', g.publishers.join(', ')), KV('risk classes', g.riskClasses.join(', ') || 'none'),
      KV('projects', g.projects.join(', ') || 'none'), KV('budget', `${g.usedToday} of ${g.dailyBudget} today`), KV('expires', when(g.expiresAt)),
      KV('state', g.revokedAt ? `revoked: ${g.revokeReason}` : g.state, g.state === 'active' ? 'ok' : 'mid'), BLANK,
      H('Decisions under this grant'),
      ...(ledger.length ? ledger.map((e: any) => P(`#${e.id} ${when(e.at)}  ${e.action}  ${e.capabilityId}${e.undoneAt ? '  (undone)' : ''}`, e.undoneAt ? 'dim' : 'mid')) : [P('none yet', 'dim')]),
    ];
  },
  actions(item) {
    if (!item || item.raw.state !== 'active') return [];
    const g = item.raw;
    return [{ label: 'Revoke this grant', input: { label: `Why revoke ${g.id}? (decisions already taken stay; undo them one by one)` }, run: async (api, v) => { if (!v?.trim()) return 'a reason is required'; await api.call('policy.revoke', { id: g.id, reason: v }); return `${g.id} revoked`; } }];
  },
};
