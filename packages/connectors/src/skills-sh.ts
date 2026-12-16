import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type CandidateDraft, type DiscoveryConnector, PRODUCT, type SearchRequest, type SearchResult } from '@synaptome/core';
import type { FetchLike } from './github-api';

const BASE = 'https://www.skills.sh';
// Owner, repository and skill segments as they appear in the sitemap (a skill name can contain parentheses).
const SEG = /^[^\s/<>"'?#\\]+$/;

/** One skill listing from the skills.sh sitemap: the skill lives in a GitHub repository, owner/repo. */
export interface SkillListing { owner: string; repo: string; skill: string; rank: number }

/** The `<loc>` values of a sitemap or sitemap index. */
export function sitemapLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));
}

/** A skill page URL, https://www.skills.sh/<owner>/<repo>/<skill>; anything else (owner pages, docs) is not a listing. */
export function listingOf(url: string, base = BASE): Omit<SkillListing, 'rank'> | null {
  if (!url.startsWith(`${base}/`)) return null;
  const parts = url.slice(base.length + 1).replace(/\/$/, '').split('/');
  if (parts.length !== 3 || !parts.every((p) => SEG.test(p))) return null;
  return { owner: parts[0], repo: parts[1], skill: parts[2] };
}

const idOf = (l: Omit<SkillListing, 'rank'>) => `${l.owner}/${l.repo}/${l.skill}`.toLowerCase();

/**
 * skills.sh through its published sitemap only (plan NG §3). robots.txt (checked 2026-11-17) allows everything except
 * /api/, /search, /internal/ and /debug-security/, and names the sitemap; the terms ask for reasonable use and say the
 * skills are third-party content in their own repositories. The connector reads the sitemap index and the skill
 * sitemaps (three or four requests), never a skill page, the API or the search. Each listing becomes a metadata-only
 * candidate pointing at its GitHub repository; content is read from GitHub only when a candidate is evaluated, through
 * the GitHub connector, at a pinned commit.
 *
 * Incremental scans compare the listing with the previous one (a content-addressed snapshot in the cache folder; the
 * cursor holds only its hash): new listings are returned, and listings that disappeared are returned as withdrawn so
 * a known candidate is marked. The skill sitemaps carry no ETag or dates, so an incremental scan still downloads them.
 */
export function createSkillsShConnector(opts: { fetchImpl?: FetchLike; base?: string; cacheDir?: string; github?: DiscoveryConnector } = {}): DiscoveryConnector {
  const f = opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  const base = opts.base ?? BASE;
  let requests = 0;
  async function get(url: string): Promise<string> {
    requests++;
    const res = await f(url, { headers: { Accept: 'application/xml, text/xml', 'User-Agent': PRODUCT.userAgent } });
    if (res.status === 429) throw new Error('skills.sh rate limit reached; try again later');
    if (!res.ok) throw new Error(`skills.sh ${url.slice(base.length)} responded ${res.status}`);
    return res.text();
  }
  /** The skill sitemaps named by the index, in order (owner and misc sitemaps are not listings). */
  async function skillSitemaps(): Promise<string[]> {
    const files = sitemapLocs(await get(`${base}/sitemap.xml`)).filter((u) => u.startsWith(`${base}/`) && /\/sitemap-skills-\d+\.xml$/.test(u));
    if (!files.length) throw new Error('the skills.sh sitemap index lists no skill sitemaps (parse yielded nothing from a non-empty response)');
    const n = (u: string) => Number(/(\d+)\.xml$/.exec(u)![1]);
    return files.sort((a, b) => n(a) - n(b));
  }
  async function listings(file: string, startRank: number): Promise<SkillListing[]> {
    const out: SkillListing[] = [];
    for (const u of sitemapLocs(await get(file))) {
      const l = listingOf(u, base);
      if (l) out.push({ ...l, rank: startRank + out.length + 1 });
    }
    return out;
  }
  const toDraft = (l: SkillListing, total: number | null, status: 'active' | 'deleted' = 'active'): CandidateDraft => ({
    externalId: idOf(l),
    kind: 'skill',
    name: l.skill,
    // The sitemap has no description; an invented one would make every listing look alike to the overlap check.
    description: '',
    url: `${base}/${l.owner}/${l.repo}/${l.skill}`,
    repo: `${l.owner}/${l.repo}`,
    publisher: l.owner,
    upstreamStatus: status,
    topics: ['skills.sh'],
    licenseEvidence: 'skills.sh lists third-party skills and does not relicense them; the licence is read from the repository at evaluation',
    signals: { ...(l.rank ? { listingRank: l.rank } : {}), ...(total ? { listingTotal: total } : {}) },
    raw: { listing: `${base}/${l.owner}/${l.repo}/${l.skill}`, owner: l.owner, repo: l.repo, skill: l.skill },
  });
  const snapshotPath = (hash: string) => (opts.cacheDir ? path.join(opts.cacheDir, `listing-${hash}.txt`) : null);
  function readSnapshot(hash?: string): Set<string> | null {
    const p = hash ? snapshotPath(hash) : null;
    if (!p || !fs.existsSync(p)) return null;
    return new Set(fs.readFileSync(p, 'utf8').split('\n').filter(Boolean));
  }
  function writeSnapshot(ids: string[]): string | undefined {
    const text = [...ids].sort().join('\n');
    const hash = crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
    const p = snapshotPath(hash);
    if (!p) return undefined;
    // Content-addressed: if the scan fails before the cursor is saved, the cursor still names the previous snapshot.
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (!fs.existsSync(p)) fs.writeFileSync(p, text);
    return hash;
  }

  return {
    id: 'skills-sh',
    kind: 'marketplace',
    title: 'skills.sh (sitemap)',
    description: 'Community skill directory, read from its published sitemap only (no API, no search, no skill pages). Each listing points at a GitHub repository; content is read from GitHub at a pinned commit when evaluated.',
    official: false,
    supportsFullSync: true,
    terms: { allowed: true, basis: 'www.skills.sh/robots.txt allows / and names the sitemap (it disallows /api/, /search, /internal/ and /debug-security/, which are never requested); the terms ask for reasonable use', checkedAt: '2026-11-17' },

    async health() {
      try {
        return { ok: sitemapLocs(await get(`${base}/sitemap.xml`)).length > 0, authenticated: false, detail: 'sitemap reachable (no authentication required)' };
      } catch (e: any) {
        return { ok: false, authenticated: false, detail: e?.message ?? String(e) };
      }
    },

    async search(req: SearchRequest): Promise<SearchResult> {
      requests = 0;
      const cursor: { offset: number; counts: Record<string, number>; snapshot?: string } = { offset: 0, counts: {}, ...(req.cursor ?? {}) };
      const notes: string[] = [];
      const files = await skillSitemaps();

      if (req.mode === 'broad' && !req.query) {
        // Walks the listing in sitemap order from the stored offset, downloading only the sitemaps it needs.
        const drafts: CandidateDraft[] = [];
        let start = 0;
        let pos = cursor.offset;
        let ended = false;
        for (let i = 0; i < files.length && drafts.length < req.limit; i++) {
          const known = cursor.counts[files[i]];
          if (known != null && pos >= start + known) {
            start += known;
            if (i === files.length - 1) ended = true;
            continue;
          }
          const list = await listings(files[i], start);
          cursor.counts[files[i]] = list.length;
          for (const l of list.slice(Math.max(0, pos - start))) {
            if (drafts.length >= req.limit) break;
            drafts.push(toDraft(l, null));
            pos++;
          }
          start += list.length;
          if (i === files.length - 1 && pos >= start) ended = true;
        }
        cursor.offset = ended ? 0 : pos;
        notes.push(`${requests} request(s); ${drafts.length} listing(s) up to position ${pos}; ${ended ? 'reached the end of the listing, the next broad scan starts again from the top' : 'the next broad scan continues from here'}`);
        return { drafts, cursor, notes, requests };
      }

      // need, incremental and full read the whole listing (two sitemaps of 10,000 on 2026-11-17).
      const all: SkillListing[] = [];
      for (const file of files) {
        const list = await listings(file, all.length);
        cursor.counts[file] = list.length;
        all.push(...list);
      }
      if (!all.length) throw new Error('the skills.sh skill sitemaps contained no listings (parse yielded nothing from a non-empty response)');
      const total = all.length;

      if (req.mode === 'need' || req.query) {
        const words = (req.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
        const hits = all.filter((l) => words.length && words.every((w) => idOf(l).includes(w))).slice(0, req.limit);
        notes.push(`${requests} request(s); ${hits.length} of ${total} listings match "${req.query ?? ''}" (filtered locally; the skills.sh search is never used)`);
        return { drafts: hits.map((l) => toDraft(l, total)), cursor: req.cursor, notes, requests };
      }

      const ids = all.map(idOf);
      if (req.mode === 'incremental') {
        const previous = readSnapshot(cursor.snapshot);
        if (previous) {
          const current = new Set(ids);
          const added = all.filter((l) => !previous.has(idOf(l)));
          const removed = [...previous].filter((id) => !current.has(id));
          const drafts = [
            ...added.map((l) => toDraft(l, total)),
            ...removed.map((id) => {
              const [owner, repo, skill] = id.split('/');
              return toDraft({ owner, repo, skill, rank: 0 }, total, 'deleted');
            }),
          ];
          cursor.snapshot = writeSnapshot(ids) ?? cursor.snapshot;
          notes.push(`${requests} request(s); ${total} listings; ${added.length} new and ${removed.length} removed since the previous listing`);
          return { drafts, cursor, notes, requests };
        }
        notes.push('no previous listing to compare with; the whole listing was read');
      }
      cursor.snapshot = writeSnapshot(ids) ?? cursor.snapshot;
      notes.push(`${requests} request(s); ${total} listings read${req.mode === 'full' ? '; full sync reached the end of the listing' : ''}`);
      return { drafts: all.map((l) => toDraft(l, total)), cursor, notes, requests };
    },

    async fetchPackage(c) {
      // The listing is only a pointer: the skill is found in its repository through the GitHub connector and fetched at
      // a pinned commit, so auditing works exactly as for any GitHub candidate.
      if (!opts.github) throw new Error('skills.sh candidates are fetched from GitHub; no GitHub connector is configured');
      const skill = String(c.raw?.skill ?? '').toLowerCase();
      const r = await opts.github.search({ mode: 'broad', query: `repo:${c.repo}`, limit: 200 });
      const unit = r.drafts.find((d) => d.kind === 'skill' && (d.name.toLowerCase() === skill || (d.path ?? '').toLowerCase().split('/').pop() === skill));
      if (!unit) throw new Error(`skill "${skill}" listed on skills.sh was not found in github.com/${c.repo}`);
      const pkg = await opts.github.fetchPackage({ ...c, repo: unit.repo, ref: unit.ref, path: unit.path, raw: unit.raw });
      return { ...pkg, provenance: { ...pkg.provenance, method: `skills.sh listing ${c.raw?.listing ?? c.externalId} resolved to ${pkg.provenance.method}` } };
    },
  };
}
