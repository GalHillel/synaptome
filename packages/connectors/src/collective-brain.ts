import type { CandidateDraft, DiscoveryConnector, SearchRequest, SearchResult } from '@synaptome/core';
import { PRODUCT } from '@synaptome/core';
import type { FetchLike } from './github-api';

const BASE = 'https://collectivebrain.de';
const ATTRIBUTION = 'Collective Brain skill catalog (collectivebrain.de), CC BY-SA 4.0';
const GH = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/]+)\/(.+?))?\/?$/;

/** One catalog entry of `skills.json` (the fields Synaptome uses). */
export interface BrainEntry { slug: string; title?: string; category?: string; source?: string; sourceLink?: string; author?: string; version?: string; lastUpdated?: string; description?: string; triggers?: string[]; installCommand?: string; skillMd?: string; compatibility?: string[] }

export function brainDraft(e: BrainEntry): CandidateDraft | null {
  if (!e?.slug || !/^[\w.-]+$/.test(e.slug)) return null;
  const gh = GH.exec(e.sourceLink ?? '');
  const path = gh?.[3]?.replace(/\/SKILL\.md$/i, '');
  const own = /collectivebrain\.de/.test(e.sourceLink ?? '') || e.source === 'Collective Brain';
  return {
    externalId: `collectivebrain:${e.slug}`,
    kind: 'skill',
    name: e.slug,
    description: e.description ?? e.title ?? '',
    url: e.sourceLink || `${BASE}/skills/${e.slug}/`,
    repo: gh?.[1],
    path,
    publisher: gh ? gh[1].split('/')[0] : own ? 'collectivebrain' : undefined,
    upstreamVersion: e.lastUpdated && e.version ? `${e.version}@${e.lastUpdated}` : e.lastUpdated ?? e.version,
    pushedAt: e.lastUpdated && !Number.isNaN(Date.parse(e.lastUpdated)) ? new Date(e.lastUpdated).toISOString() : undefined,
    topics: [...new Set(['skill', ...(e.category ? [e.category] : []), ...(e.compatibility ?? [])])],
    licenseEvidence: own ? `${ATTRIBUTION}; this skill is published by Collective Brain` : `catalog text: ${ATTRIBUTION}; the skill's own licence is read from its source at evaluation`,
    signals: {
      catalog: 'collectivebrain',
      listedAs: e.source ?? 'unknown',
      ...(e.author ? { author: e.author } : {}),
      ...(e.installCommand ? { installCommand: e.installCommand.slice(0, 300), installPipesToShell: /\|\s*(ba|z)?sh\b/.test(e.installCommand) } : {}),
      ...(e.skillMd ? { catalogCopy: true } : {}),
      attribution: ATTRIBUTION,
    },
    raw: { slug: e.slug, sourceLink: e.sourceLink ?? null, skillMd: e.skillMd ?? null, title: e.title ?? null, ...(gh?.[2] ? { sourceRef: gh[2] } : {}) },
  };
}

/**
 * Collective Brain's public skill catalog (plan NG §4): `skills.json` (robots.txt allows it; llms.txt names it as the
 * machine-readable catalog under CC BY-SA 4.0). One request per scan, conditional on the stored ETag. Entries become
 * skill candidates with attribution recorded; those that point at GitHub carry their repository (and path when the link
 * names one), so they meet the same skill found elsewhere. The listed install command is a signal only (some pipe a
 * download into a shell) and is never run. Content: the original from GitHub when the entry points there and a GitHub
 * connector is configured; otherwise the catalog's own copy of SKILL.md, labelled as such. Removed entries are deleted.
 */
export function createCollectiveBrainConnector(opts: { fetchImpl?: FetchLike; base?: string; github?: DiscoveryConnector } = {}): DiscoveryConnector {
  const f = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const base = opts.base ?? BASE;
  // Checked 2026-11-17: the server answers If-Modified-Since with 304; an If-None-Match with its ETag gets 200.
  async function catalog(v: { etag?: string; lastModified?: string } = {}): Promise<{ status: 'fresh' | 'unchanged'; entries: BrainEntry[]; etag?: string; lastModified?: string }> {
    const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': PRODUCT.userAgent };
    // If-None-Match takes precedence over If-Modified-Since (RFC 9110), and this server's ETag never matches (it varies
    // with compression), so the date is sent alone when known.
    if (v.lastModified) headers['If-Modified-Since'] = v.lastModified;
    else if (v.etag) headers['If-None-Match'] = v.etag;
    const res = await f(`${base}/skills.json`, { headers });
    if (res.status === 304) return { status: 'unchanged', entries: [], ...v };
    if (res.status === 429) throw new Error('Collective Brain rate limit reached; try again later');
    if (!res.ok) throw new Error(`Collective Brain skills.json responded ${res.status}`);
    const j = JSON.parse(await res.text());
    const entries = Array.isArray(j) ? j : j?.skills;
    if (!Array.isArray(entries) || !entries.length) throw new Error('skills.json holds no entries (parse yielded nothing from a non-empty response)');
    return { status: 'fresh', entries, etag: res.headers.get('etag') ?? undefined, lastModified: res.headers.get('last-modified') ?? undefined };
  }
  return {
    id: 'collective-brain',
    kind: 'marketplace',
    title: 'Collective Brain skill catalog',
    description: 'A curated public catalog of Claude skills (collectivebrain.de/skills.json, CC BY-SA 4.0; attribution kept). Entries point at GitHub or at the catalog\'s own skills; install commands are never run.',
    official: false,
    supportsFullSync: true,
    terms: { allowed: true, basis: 'collectivebrain.de/robots.txt allows / (skills.json and the feeds included); llms.txt names skills.json as the machine-readable catalog under CC BY-SA 4.0', checkedAt: '2026-11-17' },

    async health() {
      try {
        const r = await catalog();
        return { ok: r.entries.length > 0, authenticated: false, detail: `skills.json reachable, ${r.entries.length} entries (no authentication required)` };
      } catch (e: any) {
        return { ok: false, authenticated: false, detail: e?.message ?? String(e) };
      }
    },

    async search(req: SearchRequest): Promise<SearchResult> {
      const prev: { etag?: string; lastModified?: string; slugs: string[] } = { slugs: [], ...(req.cursor ?? {}) };
      const r = await catalog(req.mode === 'incremental' ? prev : {});
      if (r.status === 'unchanged') return { drafts: [], cursor: prev, notes: ['skills.json unchanged since the last scan (304)'], requests: 1 };
      const words = (req.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
      const all = r.entries.map(brainDraft).filter((d): d is CandidateDraft => !!d);
      const drafts = words.length ? all.filter((d) => words.every((w) => `${d.name} ${d.description}`.toLowerCase().includes(w))).slice(0, req.limit) : all;
      const notes = [`1 request; ${r.entries.length} entries, ${all.length} readable${words.length ? `, ${drafts.length} match` : ''}; catalog text ${ATTRIBUTION}`];
      if (words.length) return { drafts, cursor: req.cursor, notes, requests: 1 };
      const now = new Set(all.map((d) => d.name));
      for (const slug of prev.slugs) if (!now.has(slug)) drafts.push({ externalId: `collectivebrain:${slug}`, kind: 'skill', name: slug, description: '', upstreamStatus: 'deleted' });
      return { drafts, cursor: { etag: r.etag, lastModified: r.lastModified, slugs: [...now] }, notes, requests: 1 };
    },

    async fetchPackage(c) {
      // Prefer the original at its source, at a pinned commit, through the GitHub connector.
      if (c.repo && opts.github) {
        const want = String(c.path ?? c.raw?.slug ?? '').toLowerCase();
        try {
          const r = await opts.github.search({ mode: 'broad', query: `repo:${c.repo}`, limit: 200 });
          const unit = r.drafts.find((d) => d.kind === 'skill' && ((d.path ?? '').toLowerCase() === want || (d.path ?? '').toLowerCase().split('/').pop() === want.split('/').pop() || d.name.toLowerCase() === String(c.raw?.slug ?? '').toLowerCase()));
          if (unit) {
            const pkg = await opts.github.fetchPackage({ ...c, repo: unit.repo, ref: unit.ref, path: unit.path, raw: unit.raw });
            return { ...pkg, provenance: { ...pkg.provenance, method: `Collective Brain entry resolved to ${pkg.provenance.method}` } };
          }
        } catch {
          /* fall back to the catalog copy below, labelled as such */
        }
      }
      const md = c.raw?.skillMd;
      if (!md) throw new Error('the catalog entry has no skill text and its source could not be resolved on GitHub');
      return {
        files: [{ path: 'SKILL.md', content: md, size: Buffer.byteLength(md) }],
        license: { spdx: 'CC-BY-SA-4.0', evidence: `catalog copy: ${ATTRIBUTION}` },
        skipped: [{ path: '(original source)', reason: c.raw?.sourceLink ? `the copy in skills.json was used; the original at ${c.raw.sourceLink} was not resolved` : 'the catalog names no source; only its copy of SKILL.md was read' }],
        provenance: { url: `${base}/skills.json#${c.raw?.slug ?? ''}`, method: 'collective-brain: SKILL.md copy from skills.json', verified: false },
      };
    },
  };
}
