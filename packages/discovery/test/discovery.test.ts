import { afterEach, describe, expect, it } from 'vitest';
import { type CandidateDraft, type DiscoveryConnector, getCandidate, listCandidates, recentEvents, setSetting, tempSystem } from '@synaptome/core';
import { ConnectorRegistry, OverlapIndex, backfillIdentities, classifyPackage, identityGroup, lifecycleLabels, publisherIdentity, checkUpdates, findOverlap, findOverlapExhaustive, evaluationQueue, sameUnit, listSources, rankDraft, scan, scanAll, scanHistory, schedulePlan, syncSources } from '../src/index';

let sys: ReturnType<typeof tempSystem>;
afterEach(() => sys?.dispose());

/** A connector defined entirely in this test file: proves new sources need no change to core or the engine. */
function fixtureConnector(id: string, drafts: () => CandidateDraft[], over: Partial<DiscoveryConnector> = {}): DiscoveryConnector {
  return {
    id,
    kind: 'fixture',
    title: `Fixture ${id}`,
    description: 'test source',
    official: false,
    health: async () => ({ ok: true, detail: 'fine', authenticated: false }),
    search: async () => ({ drafts: drafts(), cursor: { seen: true }, notes: ['fixture note'] }),
    fetchPackage: async () => ({ files: [], skipped: [], provenance: { url: 'x', method: 'fixture', verified: false } }),
    ...over,
  };
}
const draft = (over: Partial<CandidateDraft> = {}): CandidateDraft => ({
  externalId: 'acme/skills:pdf#skill', kind: 'skill', name: 'pdf-tools', description: 'Extract text and tables from PDF documents reliably', repo: 'acme/skills', path: 'pdf',
  ref: 'a'.repeat(40), upstreamVersion: 'tree1', publisher: 'acme', licenseSpdx: 'MIT', stars: 1200, pushedAt: new Date().toISOString(), topics: ['agent-skills'], ...over,
});

describe('discovery engine', () => {
  it('turns search results into normalized, ranked, queued candidates with history', async () => {
    sys = tempSystem();
    const reg = new ConnectorRegistry().register(fixtureConnector('fx', () => [draft()]));
    syncSources(sys, reg);
    const r = await scan(sys, reg.get('fx'), { mode: 'broad' });
    expect(r).toMatchObject({ status: 'completed', found: 1, added: 1, queued: 1 });
    const c = getCandidate(sys, r.candidateIds[0])!;
    expect(c).toMatchObject({ kind: 'skill', name: 'pdf-tools', state: 'queued', recommendedAction: 'evaluate', licenseSpdx: 'MIT', repo: 'acme/skills' });
    expect(c.rank).toBeGreaterThanOrEqual(50);
    expect(c.rankReasons.join(' ')).toMatch(/licence MIT/);
    expect(scanHistory(sys)[0]).toMatchObject({ source_id: 'fx', status: 'completed', added: 1 });
    expect(listSources(sys, reg)[0]).toMatchObject({ id: 'fx', health: 'healthy', candidates: 1 });
    expect(evaluationQueue(sys).map((x) => x.id)).toEqual([c.id]);
    expect(recentEvents(sys.db, 20).map((e) => e.type)).toEqual(expect.arrayContaining(['scan.started', 'candidate.discovered', 'scan.completed']));
  });

  it('is incremental: unchanged on rescan, flags upstream change without overwriting audited data', async () => {
    sys = tempSystem();
    let version = 'tree1';
    const reg = new ConnectorRegistry().register(fixtureConnector('fx', () => [draft({ upstreamVersion: version, ref: version === 'tree1' ? 'a'.repeat(40) : 'b'.repeat(40) })]));
    syncSources(sys, reg);
    const first = await scan(sys, reg.get('fx'), { mode: 'broad' });
    expect((await scan(sys, reg.get('fx'), { mode: 'incremental' })).unchanged).toBe(1);
    sys.db.run("UPDATE candidates SET state='audited' WHERE id=?", first.candidateIds[0]);
    version = 'tree2';
    const third = await scan(sys, reg.get('fx'), { mode: 'incremental' });
    expect(third.updated).toBe(1);
    const c = getCandidate(sys, first.candidateIds[0])!;
    expect(c.updateAvailable).toBe(true);
    expect(c.ref).toBe('a'.repeat(40)); // pinned audited ref is preserved
    expect(c.signals.upstreamRef).toBe('b'.repeat(40));
  });

  it('flags the same unit reported by two sources as a duplicate, and similar units as overlap', async () => {
    sys = tempSystem();
    const reg = new ConnectorRegistry()
      .register(fixtureConnector('one', () => [draft()]))
      .register(fixtureConnector('two', () => [draft({ externalId: 'mirror:pdf' }), draft({ externalId: 'other/x:pdf', repo: 'other/x', name: 'pdf-toolkit', description: 'Extract tables and text from PDF documents' })]));
    const reports = await scanAll(sys, reg, { mode: 'broad' });
    const dup = getCandidate(sys, reports[1].candidateIds[0])!;
    expect(dup.duplicateOf).toBe(reports[0].candidateIds[0]);
    expect(dup.recommendedAction).toBe('skip-duplicate');
    expect(dup.state).toBe('discovered');
    const similar = getCandidate(sys, reports[1].candidateIds[1])!;
    expect(similar.duplicateOf).toBeNull();
    expect(similar.overlap.length).toBeGreaterThan(0);
    expect(listCandidates(sys).total).toBe(3); // nothing merged
  });

  it('reports a search that stopped early (a rate limit) as partial, with the reason, keeping what it found', async () => {
    sys = tempSystem();
    const reg = new ConnectorRegistry().register(fixtureConnector('limited', () => [draft()], { search: async () => ({ drafts: [draft()], notes: [], stoppedEarly: 'GitHub core rate limit reached; resets at 07:19' }) }));
    syncSources(sys, reg);
    const r = await scan(sys, reg.get('limited'), { mode: 'broad' });
    expect(r).toMatchObject({ status: 'partial', found: 1, added: 1, error: expect.stringMatching(/rate limit/) });
    expect(recentEvents(sys.db, 5).map((e) => e.type)).toContain('scan.partial');
  });

  it('full sync: refused for sources that cannot be walked; complete only when the source reached its end; recorded as the last full sync (M4)', async () => {
    sys = tempSystem();
    let stopped: string | undefined;
    const seen: string[] = [];
    const walkable = fixtureConnector('walk', () => [draft()], { supportsFullSync: true, search: async (req) => (seen.push(`${req.mode}:${req.limit}`), { drafts: [draft()], notes: [], stoppedEarly: stopped }) });
    const reg = new ConnectorRegistry().register(walkable).register(fixtureConnector('plain', () => [draft({ externalId: 'p' })]));
    syncSources(sys, reg);
    expect(await scan(sys, reg.get('plain'), { mode: 'full' })).toMatchObject({ status: 'skipped', notes: [expect.stringMatching(/cannot be walked completely/)] });
    stopped = 'request budget of 2 page(s) reached before the end of the registry';
    expect((await scan(sys, reg.get('walk'), { mode: 'full' })).status).toBe('partial');
    expect(listSources(sys, reg).find((s) => s.id === 'walk')!.lastFullSyncAt).toBeNull(); // not finished, not claimed
    stopped = undefined;
    expect((await scan(sys, reg.get('walk'), { mode: 'full' })).status).toBe('completed');
    expect(listSources(sys, reg).find((s) => s.id === 'walk')!.lastFullSyncAt).toEqual(expect.any(String));
    // The earlier partial run's error is history once a later scan completed (found in the live registry sync).
    expect(listSources(sys, reg).find((s) => s.id === 'walk')!.lastError).toBeNull();
    expect(seen.at(-1)).toBe(`full:${Number.POSITIVE_INFINITY}`); // the per-query item default does not cut a full sync short
  });

  it('withdrawn upstream: never added when new; a known entry is marked, leaves the queue, and an acquired one raises a notification (M4)', async () => {
    sys = tempSystem();
    let status: CandidateDraft['upstreamStatus'] = 'active';
    const reg = new ConnectorRegistry().register(fixtureConnector('reg', () => [draft({ upstreamStatus: status, publishedAt: '2026-07-01T00:00:00Z' }), draft({ externalId: 'gone-before-seen', name: 'gone', upstreamStatus: 'deleted' })]));
    syncSources(sys, reg);
    const first = await scan(sys, reg.get('reg'), { mode: 'broad' });
    expect(first.added).toBe(1); // the deleted entry nobody had seen is not added
    expect(first.notes.join(' ')).toMatch(/1 withdrawn upstream, not added/);
    const id = first.candidateIds[0];
    expect(sys.db.get<any>('SELECT upstream_status, published_at, state FROM candidates WHERE id=?', id)).toMatchObject({ upstream_status: 'active', published_at: '2026-07-01T00:00:00Z', state: 'queued' });
    sys.db.run("UPDATE candidates SET capability_id='acme.pdf-tools' WHERE id=?", id);
    status = 'deprecated';
    await scan(sys, reg.get('reg'), { mode: 'incremental' });
    const row = sys.db.get<any>('SELECT upstream_status, upstream_status_at, state, recommended_action FROM candidates WHERE id=?', id);
    expect(row).toMatchObject({ upstream_status: 'deprecated', state: 'discovered', recommended_action: 'upstream-deprecated' });
    expect(row.upstream_status_at).toEqual(expect.any(String));
    expect(evaluationQueue(sys).map((x) => x.id)).not.toContain(id);
    expect(recentEvents(sys.db, 20).map((e) => e.type)).toContain('candidate.upstream-withdrawn');
    expect(sys.db.all<any>("SELECT title FROM notifications WHERE kind='upstream'").map((n) => n.title).join(' ')).toMatch(/pdf-tools.*deprecated/);
    // Seen again with the same status: no second notification.
    await scan(sys, reg.get('reg'), { mode: 'incremental' });
    expect(sys.db.get<any>("SELECT COUNT(*) n FROM notifications WHERE kind='upstream'").n).toBe(1);
  });

  it('the indexed overlap check finds exactly what the exhaustive comparison finds (random corpus, 3 seeds) (M4)', async () => {
    const vocab = ['pdf', 'table', 'extract', 'invoice', 'docker', 'deploy', 'kubernetes', 'test', 'vitest', 'react', 'review', 'security', 'audit', 'notes', 'release', 'sql', 'query', 'graph', 'browser', 'scrape'];
    for (const seed of [1, 7, 42]) {
      sys?.dispose();
      sys = tempSystem();
      let s = seed;
      const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648), s / 2147483648);
      const pick = (n: number) => Array.from({ length: n }, () => vocab[Math.floor(rnd() * vocab.length)]);
      const drafts: CandidateDraft[] = Array.from({ length: 300 }, (_, i) => draft({
        externalId: `x${i}`, name: pick(1 + Math.floor(rnd() * 3)).join('-'), description: rnd() < 0.1 ? '' : pick(2 + Math.floor(rnd() * 6)).join(' '),
        // Paths known ('a', the root '', a folder named like a skill) and unknown (registry or listing entries).
        repo: rnd() < 0.3 ? `org/r${Math.floor(rnd() * 15)}` : undefined, path: ((p) => (p < 0.25 ? 'a' : p < 0.4 ? '' : p < 0.55 ? `skills/${vocab[Math.floor(rnd() * 4)]}` : undefined))(rnd()), kind: rnd() < 0.8 ? 'skill' : 'agent',
      }));
      const reg = new ConnectorRegistry().register(fixtureConnector('fx', () => drafts));
      syncSources(sys, reg);
      await scan(sys, reg.get('fx'), { mode: 'broad', limit: 1000 });
      const index = new OverlapIndex(sys);
      let compared = 0;
      let hits = 0;
      let dups = 0;
      for (const r of sys.db.all<any>('SELECT id, name, description, kind, repo, path, source_id FROM candidates')) {
        const self = { id: r.id, name: r.name, description: r.description, kind: r.kind, repo: r.repo, path: r.path, sourceId: r.source_id };
        const reference = findOverlapExhaustive(sys, self);
        expect(findOverlap(sys, self, index), `seed ${seed}, ${r.id}`).toEqual(reference);
        compared++;
        hits += reference.overlap.length;
        if (reference.duplicateOf) dups++;
      }
      expect(compared).toBe(300);
      // Not vacuous: the corpus produces many overlaps and duplicates to agree on.
      expect(hits).toBeGreaterThan(300);
      expect(dups).toBeGreaterThan(10);
    }
  }, 60_000);

  it('path-less entries of one repository are separate units unless their names match (D-045)', async () => {
    expect(sameUnit({ name: 'pdf', path: null }, { name: 'docx', path: null })).toBe(false);
    expect(sameUnit({ name: 'PDF', path: null }, { name: 'pdf', path: undefined })).toBe(true);
    expect(sameUnit({ name: 'pdf', path: null }, { name: 'PDF Tools', path: 'skills/pdf' })).toBe(true); // folder name
    expect(sameUnit({ name: 'weather', path: null }, { name: 'weather-mcp', path: '' })).toBe(true); // repository root
    expect(sameUnit({ name: 'a', path: 'x' }, { name: 'a', path: 'y' })).toBe(false); // both known: paths decide
    sys = tempSystem();
    const drafts = ['pdf', 'docx', 'xlsx'].map((n) => draft({ externalId: `l/${n}`, name: n, description: '', repo: 'acme/skills', path: undefined }));
    drafts.push(draft({ externalId: 'gh/pdf', name: 'pdf', description: 'PDF tools', repo: 'acme/skills', path: 'skills/pdf' }));
    const reg = new ConnectorRegistry().register(fixtureConnector('fx', () => drafts));
    syncSources(sys, reg);
    await scan(sys, reg.get('fx'), { mode: 'broad', limit: 10 });
    const rows = sys.db.all<any>('SELECT external_id, duplicate_of FROM candidates ORDER BY external_id');
    expect(rows.map((r) => [r.external_id, r.duplicate_of ? 'dup' : 'own'])).toEqual([['gh/pdf', 'dup'], ['l/docx', 'own'], ['l/pdf', 'own'], ['l/xlsx', 'own']]);
  });

  it('a large scan stays fast: 6,000 new entries are stored in seconds, not minutes (M4 scale)', async () => {
    sys = tempSystem();
    const words = Array.from({ length: 400 }, (_, i) => `w${i}`);
    const drafts: CandidateDraft[] = Array.from({ length: 6000 }, (_, i) => draft({ externalId: `big${i}`, name: `${words[i % 400]}-${words[(i * 7) % 400]}`, description: `${words[(i * 3) % 400]} ${words[(i * 11) % 400]} ${words[(i * 13) % 400]} server`, repo: `o/r${i}` }));
    const reg = new ConnectorRegistry().register(fixtureConnector('big', () => drafts));
    syncSources(sys, reg);
    const t0 = performance.now();
    const r = await scan(sys, reg.get('big'), { mode: 'broad', limit: 10_000 });
    const seconds = (performance.now() - t0) / 1000;
    expect(r.added).toBe(6000);
    // Measured 2026-11-17 (.tmp/overlap-bench.ts): the exhaustive comparison took 25 ms per lookup against 6,000 rows,
    // about 75 s for this scan; the index answers 300 lookups, its own build included, in 1.3 s.
    expect(seconds).toBeLessThan(30);
  }, 120_000);

  it('records failed health as an unavailable source and a failed scan', async () => {
    sys = tempSystem();
    const reg = new ConnectorRegistry().register(fixtureConnector('down', () => [], { health: async () => ({ ok: false, detail: 'HTTP 503', authenticated: false }) }));
    syncSources(sys, reg);
    const r = await scan(sys, reg.get('down'), { mode: 'broad' });
    expect(r.status).toBe('failed');
    expect(r.error).toMatch(/503/);
    expect(listSources(sys, reg)[0].health).toBe('unavailable');
  });

  it('skips sources disabled in settings', async () => {
    sys = tempSystem();
    setSetting(sys.db, 'discovery.disabledSources', ['fx']);
    const reg = new ConnectorRegistry().register(fixtureConnector('fx', () => [draft()]));
    const [r] = await scanAll(sys, reg, { mode: 'broad' });
    expect(r.status).toBe('skipped');
    expect(listCandidates(sys).total).toBe(0);
  });

  it('ranks with explicit reasons: disallowed licence and deny-listed publisher sink a candidate', () => {
    sys = tempSystem();
    const settings = sys.settings();
    const good = rankDraft(draft({ publisher: 'anthropics' }), { official: false, settings });
    const gpl = rankDraft(draft({ licenseSpdx: 'GPL-3.0' }), { official: false, settings });
    const none = rankDraft(draft({ licenseSpdx: undefined }), { official: false, settings });
    expect(good.rank).toBeGreaterThan(gpl.rank);
    expect(none.reasons.join(' ')).toMatch(/licence not stated/);
    settings.policy.denyPublishers = ['acme'];
    expect(rankDraft(draft(), { official: false, settings }).rank).toBeLessThan(20);
  });

  it('checks acquired candidates for updates through the connector', async () => {
    sys = tempSystem();
    const reg = new ConnectorRegistry().register(fixtureConnector('fx', () => [draft()], { checkUpdate: async () => ({ changed: true, ref: 'c'.repeat(40), detail: 'moved' }) }));
    syncSources(sys, reg);
    const r = await scan(sys, reg.get('fx'), { mode: 'broad' });
    sys.db.run("UPDATE candidates SET state='registered' WHERE id=?", r.candidateIds[0]);
    const u = await checkUpdates(sys, reg);
    expect(u[0]).toMatchObject({ changed: true });
    expect(getCandidate(sys, r.candidateIds[0])!.updateAvailable).toBe(true);
  });

  it('produces a visible schedule plan instead of registering hidden tasks', () => {
    sys = tempSystem();
    const plan = schedulePlan('synaptome', sys.settings());
    expect(plan).toHaveLength(1);
    expect(plan[0].windows.create).toMatch(/^schtasks \/Create \/TN "Synaptome Scheduler" \/SC HOURLY \/TR "synaptome scheduler run --once"/);
    expect(plan[0].cron).toBe('0 * * * * synaptome scheduler run --once');
  });
});

describe('identities, identity groups, labels and package classification (M4.4)', () => {
  it('publisher identity: registry namespaces are verified, repository owners and npm scopes are not', () => {
    expect(publisherIdentity({ externalId: 'io.github.Acme/weather', sourceId: 'mcp-registry' })).toMatchObject({ key: 'github:acme', kind: 'github', verified: true });
    expect(publisherIdentity({ externalId: 'com.example.tools/weather', sourceId: 'mcp-registry' })).toMatchObject({ key: 'domain:tools.example.com', kind: 'domain', verified: true });
    expect(publisherIdentity({ externalId: 'x', sourceId: 'github', repo: 'Acme/skills' })).toMatchObject({ key: 'github:acme', verified: false });
    expect(publisherIdentity({ externalId: '@acme/weather', sourceId: 'npm', publisher: '@acme' })).toMatchObject({ key: 'npm:@acme', kind: 'npm-scope' });
    expect(publisherIdentity({ externalId: 'x', sourceId: 'cb', publisher: 'Collective Brain' })).toMatchObject({ key: 'name:collective brain', verified: false });
    expect(publisherIdentity({ externalId: 'x' })).toBeNull();
  });

  it('one capability listed by three catalogs is one identity group; another skill of the same repository is not in it', async () => {
    sys = tempSystem();
    const gh = fixtureConnector('gh', () => [draft({ externalId: 'acme/skills:skills/pdf#skill', name: 'pdf', repo: 'acme/skills', path: 'skills/pdf' })]);
    const listing = fixtureConnector('listing', () => [draft({ externalId: 'acme/skills/pdf', name: 'pdf', description: '', repo: 'acme/skills', path: undefined }), draft({ externalId: 'acme/skills/docx', name: 'docx', description: '', repo: 'acme/skills', path: undefined })]);
    const catalog = fixtureConnector('catalog', () => [draft({ externalId: 'cat:pdf', name: 'pdf', description: 'PDF skill as listed by a catalog', repo: 'acme/skills', path: 'skills/pdf' })]);
    const reg = new ConnectorRegistry().register(gh).register(listing).register(catalog);
    syncSources(sys, reg);
    for (const id of ['gh', 'listing', 'catalog']) await scan(sys, reg.get(id), { mode: 'broad', limit: 10 });
    const cid = (src: string, ext: string) => sys!.db.get<any>('SELECT id FROM candidates WHERE source_id=? AND external_id=?', src, ext).id;
    const group = identityGroup(sys, cid('catalog', 'cat:pdf'))!;
    expect(group.canonical.sourceId).toBe('gh');
    expect(group.references.map((r) => r.sourceId).sort()).toEqual(['catalog', 'listing']);
    expect(identityGroup(sys, cid('listing', 'acme/skills/docx'))!.references).toEqual([]);
    // every candidate has its publisher identity, and the publisher is one row
    expect(sys.db.get<any>("SELECT COUNT(*) n FROM candidates WHERE publisher_key='github:acme'").n).toBe(4);
    expect(sys.db.all<any>('SELECT key, verified FROM publishers')).toEqual([{ key: 'github:acme', verified: 0 }]);
  });

  it('candidates stored before identities existed are backfilled at the next scan', async () => {
    sys = tempSystem();
    const reg = new ConnectorRegistry().register(fixtureConnector('fx', () => [draft()]));
    syncSources(sys, reg);
    await scan(sys, reg.get('fx'), { mode: 'broad', limit: 10 });
    sys.db.run('UPDATE candidates SET publisher_key=NULL');
    sys.db.run('DELETE FROM publishers');
    expect(backfillIdentities(sys)).toBe(1);
    expect(sys.db.get<any>('SELECT publisher_key k FROM candidates').k).toBe('github:acme');
    expect(backfillIdentities(sys)).toBe(0);
  });

  it('package registries: a package for building capabilities is a library signal, never queued; popularity raises rank', async () => {
    // Descriptions as published on crates.io (live sample, 2026-11-17).
    expect(classifyPackage({ name: 'mcp-server', description: 'Server SDK for the Model Context Protocol' })).toMatchObject({ classification: 'library' });
    expect(classifyPackage({ name: 'rmcp-macros', description: 'Rust SDK for Model Context Protocol macros library' })).toMatchObject({ classification: 'library' });
    expect(classifyPackage({ name: 'weather-mcp', description: 'An MCP server for weather forecasts' })).toMatchObject({ classification: 'capability' });
    expect(classifyPackage({ name: 'files', description: 'Exposes the local file system to agents' })).toMatchObject({ classification: 'capability' });
    sys = tempSystem();
    const pkg = fixtureConnector('pkgs', () => [
      draft({ externalId: 'sdk', name: 'mcp-sdk', description: 'SDK for building MCP servers in Rust', repo: undefined, path: undefined, stars: undefined, signals: { downloads: 90000 } }),
      draft({ externalId: 'srv', name: 'weather-mcp', description: 'An MCP server for weather forecasts and alerts', repo: undefined, path: undefined, stars: undefined, signals: { downloads: 90000 } }),
    ], { kind: 'package-registry' });
    const reg = new ConnectorRegistry().register(pkg);
    syncSources(sys, reg);
    await scan(sys, reg.get('pkgs'), { mode: 'broad', limit: 10 });
    const rows = Object.fromEntries(sys.db.all<any>('SELECT external_id, classification, recommended_action, state, rank_reasons FROM candidates').map((r) => [r.external_id, r]));
    expect(rows.sdk).toMatchObject({ classification: 'library', recommended_action: 'library-signal', state: 'discovered' });
    expect(rows.srv.classification).toBe('capability');
    expect(rows.srv.rank_reasons).toMatch(/90000 downloads/);
    const ranked = rankDraft(draft({ stars: undefined, signals: { listingRank: 3, listingTotal: 20000 } }), { official: false, settings: sys.settings() });
    expect(ranked.reasons.join(' ')).toMatch(/position 3 of 20000/);
  });

  it('lifecycle labels rest on stated facts only', () => {
    const now = Date.parse('2026-11-17T00:00:00Z');
    const day = (n: number) => new Date(now - n * 864e5).toISOString();
    const labels = (c: Parameters<typeof lifecycleLabels>[0]) => lifecycleLabels(c, now).map((l) => l.label);
    expect(labels({ publishedAt: day(3), firstSeenAt: day(1) })).toEqual(['newly-published', 'newly-discovered']);
    expect(labels({ firstSeenAt: day(100), pushedAt: day(10) })).toEqual(['updated']);
    expect(labels({ firstSeenAt: day(400), publishedAt: day(400), stars: 500, signals: { listingRank: 12, listingTotal: 20000 } })).toEqual(['trending', 'established']);
    expect(labels({ upstreamStatus: 'deprecated' })).toEqual(['deprecated']);
    expect(labels({ upstreamStatus: 'deleted', signals: { installPipesToShell: true } })).toEqual(['deleted-upstream', 'risky']);
    expect(labels({})).toEqual([]);
  });
});
