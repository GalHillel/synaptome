import { type CandidateDraft, type DiscoveryConnector, PRODUCT, type SearchRequest, type SearchResult } from '@synaptome/core';
import type { GitHubConnector } from './github';
import type { FetchLike } from './github-api';
import { countedFetch } from './network';
import { listingSnapshots } from './snapshots';

const BASE = 'https://www.skills.sh';
const SEG = /^[^\s/<>"'?#\\]+$/;

export interface SkillListing { owner: string; repo: string; skill: string; rank: number }

export function sitemapLocs(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));
}

const SITEMAP = /<(?:[\w-]+:)?(urlset|sitemapindex)[\s>]/i;
export function readSitemap(xml: string, what: string): string[] {
  if (!SITEMAP.test(xml)) throw new Error(`${what} did not answer with a sitemap`);
  return sitemapLocs(xml);
}

export function listingOf(url: string, base = BASE): Omit<SkillListing, 'rank'> | null {
  if (!url.startsWith(`${base}/`)) return null;
  const parts = url.slice(base.length + 1).replace(/\/$/, '').split('/');
  if (parts.length !== 3 || !parts.every((p) => SEG.test(p))) return null;
  return { owner: parts[0], repo: parts[1], skill: parts[2] };
}

const idOf = (l: Omit<SkillListing, 'rank'>) => `${l.owner}/${l.repo}/${l.skill}`.toLowerCase();

export function createSkillsShConnector(opts: { fetchImpl?: FetchLike; base?: string; cacheDir?: string; github?: Pick<GitHubConnector, 'findSkill' | 'fetchPackage'> } = {}): DiscoveryConnector {
  const f = countedFetch(opts.fetchImpl);
  const base = opts.base ?? BASE;
  let requests = 0;
  async function get(url: string): Promise<string> {
    requests++;
    const res = await f(url, { headers: { Accept: 'application/xml, text/xml', 'User-Agent': PRODUCT.userAgent } });
    if (res.status === 429) throw new Error('skills.sh rate limit reached; try again later');
    if (!res.ok) throw new Error(`skills.sh ${url.slice(base.length)} responded ${res.status}`);
    return res.text();
  }
  async function skillSitemaps(): Promise<string[]> {
    const files = readSitemap(await get(`${base}/sitemap.xml`), 'skills.sh /sitemap.xml').filter((u) => u.startsWith(`${base}/`) && /\/sitemap-skills-\d+\.xml$/.test(u));
    if (!files.length) throw new Error('the skills.sh sitemap index lists no skill sitemaps (parse yielded nothing from a non-empty response)');
    const n = (u: string) => Number(/(\d+)\.xml$/.exec(u)![1]);
    return files.sort((a, b) => n(a) - n(b));
  }
  async function listings(file: string, startRank: number, before = 0): Promise<SkillListing[]> {
    const out: SkillListing[] = [];
    for (const u of readSitemap(await get(file), `skills.sh ${file.slice(base.length)}`)) {
      const l = listingOf(u, base);
      if (l) out.push({ ...l, rank: startRank + out.length + 1 });
    }
    if (before && !out.length) throw new Error(`skills.sh ${file.slice(base.length)} listed ${before} skill(s) before and none now; the listing was not read`);
    return out;
  }
  const toDraft = (l: SkillListing, total: number | null, status: 'active' | 'deleted' = 'active'): CandidateDraft => ({
    externalId: idOf(l),
    kind: 'skill',
    name: l.skill,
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
  const snapshots = listingSnapshots(opts.cacheDir, 'listing');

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
          const list = await listings(files[i], start, known);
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

      const all: SkillListing[] = [];
      for (const file of files) {
        const list = await listings(file, all.length, cursor.counts[file]);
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
      const previous = snapshots.read(cursor.snapshot);
      const current = new Set(ids);
      const removed = [...(previous ?? [])]
        .filter((id) => !current.has(id))
        .map((id) => {
          const [owner, repo, skill] = id.split('/');
          return toDraft({ owner, repo, skill, rank: 0 }, total, 'deleted');
        });
      if (req.mode === 'incremental') {
        if (previous) {
          const added = all.filter((l) => !previous.has(idOf(l)));
          const drafts = [...added.map((l) => toDraft(l, total)), ...removed];
          cursor.snapshot = snapshots.write(ids, cursor.snapshot) ?? cursor.snapshot;
          notes.push(`${requests} request(s); ${total} listings; ${added.length} new and ${removed.length} removed since the previous listing`);
          return { drafts, cursor, notes, requests };
        }
        notes.push('no previous listing to compare with; the whole listing was read');
      }
      cursor.snapshot = snapshots.write(ids, cursor.snapshot) ?? cursor.snapshot;
      notes.push(`${requests} request(s); ${total} listings read${removed.length ? `; ${removed.length} removed since the previous listing` : ''}${req.mode === 'full' ? '; full sync reached the end of the listing' : ''}`);
      return { drafts: [...all.map((l) => toDraft(l, total)), ...removed], cursor, notes, requests };
    },

    async fetchPackage(c) {
      if (!opts.github) throw new Error('skills.sh candidates are fetched from GitHub; no GitHub connector is configured');
      const skill = String(c.raw?.skill ?? '').toLowerCase();
      const unit = await opts.github.findSkill(String(c.repo), { name: skill });
      if (!unit) throw new Error(`skill "${skill}" listed on skills.sh was not found in github.com/${c.repo}`);
      const pkg = await opts.github.fetchPackage({ ...c, repo: unit.repo, ref: unit.ref, path: unit.path, raw: unit.raw });
      return { ...pkg, provenance: { ...pkg.provenance, method: `skills.sh listing ${c.raw?.listing ?? c.externalId} resolved to ${pkg.provenance.method}` } };
    },
  };
}
