import { type ViewDef, mark, dim, mid, strong, when, P, KV, BLANK, H } from '../kit';

const stateMark = (s: string) => mark(s === 'active' ? 'ok' : s === 'stale' ? 'warn' : 'waiting', s);

/**
 * Sessions (M3): Claude Code sessions in connected projects, as their hooks reported them. Offered and loaded are
 * separate facts; every event is OBSERVED (reported by the host), and the state is derived from timestamps.
 */
export const view: ViewDef = {
  id: 'sessions', title: 'Sessions', filterHint: 'filter by session id or project', empty: 'No session observed yet. Sessions appear here when a project connected with `synaptome bridge init` is used in Claude Code.',
  columns: [{ title: 'Session', width: 0 }, { title: 'State', width: 10 }, { title: 'Prompts', width: 8 }, { title: 'Offered', width: 8 }, { title: 'Loaded', width: 8 }, { title: 'Last seen', width: 12, optional: true }],
  async load(api, f) {
    const q = f.toLowerCase();
    return (await api.call('sessions.list', { limit: 100 }))
      .filter((s: any) => !q || `${s.id} ${s.project ?? ''}`.toLowerCase().includes(q))
      .map((s: any) => ({ id: s.id, raw: s, cells: [strong(s.project ? `${s.project.split(/[\\/]/).pop()}  ${s.id.slice(0, 8)}` : s.id.slice(0, 16)), stateMark(s.state), mid(String(s.prompts)), mid(String(s.offered)), s.loaded ? { t: String(s.loaded), c: 'accent' as const, b: true } : dim('0'), dim(when(s.lastSeenAt))] }));
  },
  async inspect(api, item) {
    const s = await api.call('sessions.get', { id: item.raw.id });
    const events = (s.events as any[]).slice(0, 40).map((e) => [dim(`${when(e.ts)}  `), strong(e.event), mid(`  ${[e.tool, e.subject, e.reason].filter(Boolean).join(' · ')}`), dim(`  ${e.provenance}`)]);
    return [
      [strong(s.id)], BLANK,
      KV('project', s.project ?? 'unknown'), [{ t: 'state         ', c: 'dim' }, stateMark(s.state)], KV('started', s.startedAt ? when(s.startedAt) : 'not observed'), KV('ended', s.endedAt ? `${when(s.endedAt)} (${s.endReason ?? 'no reason given'})` : 'not yet'),
      KV('prompts', `${s.prompts} (${s.routed} routed)`), KV('offered', `${s.offered} capabilities, ${s.tokensOffered} tokens`), KV('loaded', String(s.loaded)),
      BLANK, P('Offered means Synaptome suggested it; loaded means the host reported loading it (OBSERVED). State is derived from timestamps.', 'dim'),
      BLANK, H('Events (newest first)'), BLANK, ...events,
    ];
  },
  actions() {
    return [];
  },
};
