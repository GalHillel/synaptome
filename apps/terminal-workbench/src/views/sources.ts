import { type ViewDef, type Line, mark, dim, mid, strong, when, H, P, KV, BLANK } from '../kit';

/** What the scan history says (not the connectivity probe): a source that answers a probe may never have been scanned. */
export const scanText = (s: any): string => (s.scanState === 'never-scanned' ? 'NEVER SCANNED' : s.scanState === 'failed-only' ? `failed (${s.scans} attempt${s.scans === 1 ? '' : 's'})` : s.scanState === 'partial-only' ? `partial only, ${when(s.lastPartialAt)}` : `complete, ${when(s.lastCompleteAt)}`);
const scanTone = (s: any) => (s.scanState === 'complete' ? ('ok' as const) : s.scanState === 'partial-only' ? ('mid' as const) : ('warn' as const));

/** Sources: where capabilities are discovered, with connectivity, what was actually scanned, access terms, budgets and recent checks. */
export const view: ViewDef = {
  id: 'sources', title: 'Sources', filterHint: 'filter by source name', empty: 'No discovery sources are registered.',
  columns: [{ title: 'Source', width: 0 }, { title: 'Connectivity', width: 13 }, { title: 'Scanned', width: 24 }, { title: 'May scan now', width: 26, optional: true }, { title: 'Found', width: 6, right: true }, { title: 'Last attempt', width: 12, optional: true }],
  async load(api, f) {
    const q = f.toLowerCase();
    // The first row is `synaptome discover watch`: running since when, or stopped since when and why (same query as the Web).
    const st = await api.call('watch.status');
    const watchRow = {
      id: '__watch', raw: { watch: st },
      cells: [strong('Discover watch'), st.state === 'running' ? { t: st.paused ? 'paused' : 'running', c: st.paused ? ('mid' as const) : ('ok' as const) } : { t: st.state === 'never-run' ? 'never run' : st.state === 'not-responding' ? 'not responding' : 'stopped', c: 'warn' as const }, { t: st.since ? `since ${when(st.since)}` : 'not started', c: 'mid' as const }, dim(st.currentJob ?? (st.state === 'running' ? 'waiting for the next pass' : 'synaptome discover watch')), '', dim(st.lastPassAt ? when(st.lastPassAt) : 'never')],
    };
    return [...(!q || 'discover watch'.includes(q) ? [watchRow] : []), ...(await api.call('sources.list'))
      .filter((s: any) => !q || `${s.id} ${s.title}`.toLowerCase().includes(q))
      .map((s: any) => ({
        id: s.id, raw: s,
        cells: [strong(`${s.title}${s.official ? ' (official)' : ''}`), mark(s.health), { t: scanText(s), c: scanTone(s), b: s.scanState === 'never-scanned' }, !s.enabled ? dim('switched off') : s.gate.ok ? { t: 'yes', c: 'ok' as const } : mid(s.gate.reason), String(s.candidates ?? 0), dim(s.lastAttemptAt ? when(s.lastAttemptAt) : 'never')],
      }))];
  },
  async inspect(api, item) {
    if (item.raw.watch) {
      const st = item.raw.watch;
      return [
        [strong('Discover watch')], P('Continuous discovery in the foreground: runs only while its terminal is open; nothing is registered with the operating system.', 'mid'), BLANK,
        KV('state', st.state === 'running' ? `running since ${when(st.since)} (process ${st.pid} on ${st.host})` : st.state === 'stopped' ? `stopped since ${when(st.since)}: ${st.stopReason ?? 'no reason recorded'}` : st.state === 'not-responding' ? `not responding since ${when(st.since)}` : 'never run', st.state === 'running' ? 'ok' : 'warn'),
        KV('paused', st.paused ? 'yes' : st.pausedSources.length ? `sources: ${st.pausedSources.join(', ')}` : 'no'),
        KV('now', st.currentJob ?? '-'), KV('last pass', st.lastPassAt ? when(st.lastPassAt) : 'never'), BLANK,
        H('Next scans'),
        ...st.jobs.map((j: any) => P(`${j.sourceId}  ${j.mode}  ${j.due ? 'due now' : j.nextDue ? when(j.nextDue) : 'off'}  ${j.reason}`, j.due ? 'mid' : 'dim')),
        BLANK, P('Start: synaptome discover watch   Pause: synaptome discover watch pause [source]', 'dim'),
      ];
    }
    const s = item.raw;
    const b = s.gate.budget ?? {};
    const checks = await api.call('sources.checks', { id: s.id, limit: 12 });
    const checkLines: Line[] = checks.length
      ? checks.flatMap((c: any) => [[mark(c.ok ? 'ok' : 'fail'), { t: `  ${when(c.at)}${c.latencyMs != null ? `  ${c.latencyMs} ms` : ''}${c.requests ? `  ${c.requests} req` : ''}`, c: 'mid' }] as Line, P(`   ${c.detail}`, 'dim')])
      : [P('No checks recorded. Run "Check every source now" from the actions.', 'mid')];
    return [
      [strong(s.title)], P(s.id, 'dim'), BLANK, P(s.description ?? '', 'mid'), BLANK,
      [{ t: 'connectivity  ', c: 'dim' }, mark(s.health), { t: s.healthDetail ? `  ${s.healthDetail}` : '', c: 'mid' }],
      KV('scanned', scanText(s), scanTone(s)),
      // Plan §3 sync fields (M3.3), the same the Web inspector shows.
      ...(s.sync
        ? [
            KV('last run', s.sync.lastRun ? `${s.sync.lastRun.mode} ${s.sync.lastRun.status} ${when(s.sync.lastRun.at)}: ${s.sync.lastRun.found} found, ${s.sync.lastRun.added} new, ${s.sync.lastRun.updated} updated` : 'never run'),
            KV('continues from', s.sync.cursor?.fullSync ? `full sync checkpoint after ${s.sync.cursor.fullSync.pages ?? '?'} page(s)` : s.sync.cursor?.position ?? (s.sync.cursor?.since ? `changes since ${when(s.sync.cursor.since)}` : 'the start')),
            KV('rate limit', s.sync.rate && (s.sync.rate.remaining != null || s.sync.rate.limit != null) ? `${s.sync.rate.remaining ?? '?'} of ${s.sync.rate.limit ?? '?'} left (as last reported)` : 'not reported'),
            KV('next scan', s.sync.nextDue ? `${s.sync.nextDue.mode}, ${s.sync.nextDue.due ? 'due now' : s.sync.nextDue.at ? when(s.sync.nextDue.at) : 'off'}` : 'not scheduled'),
            KV('update rate', s.sync.updateRate.scans ? `changes in ${s.sync.updateRate.withChanges} of the last ${s.sync.updateRate.scans} incremental scans; cadence ${s.sync.updateRate.cadence}` : `no completed incremental scans yet; cadence ${s.sync.updateRate.cadence}`),
          ]
        : []),
      KV('last attempt', s.lastAttemptAt ? when(s.lastAttemptAt) : 'never'),
      ...(s.lastError ? [KV('last error', s.lastError, 'warn')] : []),
      KV('access', s.access === 'blocked' ? `blocked: ${s.accessBasis ?? 'terms'}` : 'allowed', s.access === 'blocked' ? 'warn' : 'mid'),
      KV('enabled', s.enabled ? 'yes' : 'no', s.enabled ? 'ok' : 'mid'),
      KV('may scan now', !s.enabled ? 'no, switched off' : s.gate.ok ? 'yes' : `no, ${s.gate.reason}`, s.gate.ok && s.enabled ? 'ok' : 'warn'),
      KV('terms', s.gate.terms ? `${s.gate.terms.allowed ? 'allowed' : 'not allowed'}: ${s.gate.terms.basis}` : 'not recorded'),
      KV('backoff', s.gate.backoffUntil ? `${s.gate.failures} failure(s); until ${when(s.gate.backoffUntil)}` : 'none'),
      KV('today', `${s.gate.today.scans} scan(s), ${s.gate.today.requests} request(s)`),
      KV('budget', `${b.scansPerDay ?? 'no limit'} scans/day, ${b.requestsPerDay ?? 'no limit'} requests/day, ${b.maxPerScan ?? 'default'} per scan`),
      KV('found', s.candidates ?? 0), KV('last success', s.lastOkAt ? when(s.lastOkAt) : 'never'),
      BLANK, H('Recent checks'), ...checkLines,
    ];
  },
  actions(item) {
    if (!item || item.raw.watch) return [];
    const s = item.raw;
    const b = s.gate.budget ?? {};
    return [
      { label: s.enabled ? 'Switch off' : 'Switch on', confirm: [s.enabled ? `${s.title} will not be scanned until switched on again` : `${s.title} will be scanned on the next run, within its budget`], run: async (api) => (await api.call('sources.setEnabled', { id: s.id, enabled: !s.enabled }), `${s.title} ${s.enabled ? 'switched off' : 'switched on'}`) },
      { label: 'Set daily scan budget', input: { label: `Scans per day for ${s.title} (empty for no limit; now ${b.scansPerDay ?? 'no limit'})` }, run: async (api, v) => {
        if (v !== '' && !(Number.isInteger(Number(v)) && Number(v) >= 0)) throw new Error('Enter a whole number, or leave it empty for no limit');
        await api.call('sources.setBudget', { id: s.id, scansPerDay: v === '' ? null : Number(v), requestsPerDay: b.requestsPerDay ?? null, maxPerScan: b.maxPerScan ?? null });
        return `budget saved: ${v === '' ? 'no limit' : `${v} scans/day`}`;
      } },
      { label: 'Check every source now', hint: 'one light request per source', run: async (api) => (await api.call('sources.check')).map((x: any) => `${x.id}: ${x.health}`).join(' | ') },
    ];
  },
};
