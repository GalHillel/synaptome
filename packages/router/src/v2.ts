import { type CapabilityRow, type RouteDecision, type RouteSelection, type RoutingStrategy, type Sys, STAGE_ORDER, domainById, estimateTokens, learnedPriors, listCapabilities, tokenize } from '@synaptome/core';
import { analyzeTask, approvalOf, effectiveEligibility } from './index';

/* =====================================================================
 * lexical-graph-v2: evidence-based routing that knows when not to activate.
 *
 *   intent gate   -> trivial, administrative, meta and lookup prompts select nothing
 *   retrieval     -> FTS5/BM25 over the task's salient terms
 *   conditions    -> explicit `requires:` / `never:` and exclusion sentences on the capability
 *   evidence      -> rarity-weighted hits; the capability's own name or tags must be among them
 *   confidence    -> a floor below which nothing is selected (an empty result is a valid result)
 *   selection     -> each further capability must bring evidence the earlier ones did not
 *   budget        -> capability count and estimated context are capped
 *
 * Deterministic, no model call, explainable: every selection lists the terms that justified it.
 * ===================================================================== */

export type IntentKind = 'substantive' | 'trivial' | 'administrative' | 'meta' | 'lookup';

/** Verbs that mark a request to produce, change or examine something of substance. */
const WORK =
  /\b(build|implement|design|architect|create|develop|write|draft|author|compose|add|fix|debug|diagnose|investigate|reproduce|review|audit|assess|evaluate|plan|propose|outline|map|model|migrate|deploy|set ?up|configure|optimi[sz]e|improve|tune|refactor|rewrite|port|convert|test|analy[sz]e|profile|scrape|scan|research|survey|compare|prepare|containeri[sz]e|integrate|secure|harden|document|extract|generate|train|benchmark|ship|launch|run an?|do an?|make)\b/i;
const ACK = /^(thanks|thank you|thx|ok|okay|k|yes|yep|yeah|no|nope|sure|great|nice|perfect|cool|good (morning|afternoon|evening|night)|hi|hello|hey|continue|proceed|go ahead|go on|wait|stop|never ?mind|please (proceed|continue|go ahead)|sounds good|looks good|lgtm|do it|carry on)\b/i;
const META = /\b(you just|did you|have you|are you|can you see|could you see|which model|what model|this session|this conversation|so far|what did (you|we)|what are you going to|what you are going to|before you do it|your (context|instructions|memory)|how many tokens)\b/i;
const LOOKUP = /^(what (does|do|is|are|was|were|time|version|day)|which (version|one|file|branch)|is (the|there|it|this)|are (the|there|we)|did (the|it|we)|does (the|it|this)|do we|how (many|much|long|old)|who (is|was|wrote)|when (is|was|did|does)|where (is|are|did))\b/i;
const ADMIN_VERB = /^(rename|delete|remove|move|open|show|list|commit|push|pull|run|rerun|re-run|install|bump|undo|revert|paste|copy|spell-?check|close|print|cat|cd|checkout|merge|stash|tag|save|export|upload|download|restart|kill|clear|refresh)\b/i;
const ADMIN_PHRASE = /^add .{1,40} to the (list|readme|notes?|changelog|issue|title|doc)\b|\bupdate my (note|notes|calendar|todo|reminder)\b/i;
/** Heavier work that happens to start with an administrative verb is recognised by these. */
const ADMIN_OVERRIDE = /\b(audit|review|migration|migrations|benchmark|profil\w*|analysis|refactor\w*|pipeline|architecture|threat|vulnerab\w*|accessib\w*)\b/i;

/** Prompts a host writes for its own housekeeping (summaries, titles) rather than a task from the person. */
const HOST_INTERNAL = /^\s*(below is|here is|the following is)\s+(a|an|the)\s+(conversation|chat|session|transcript)\b|^\s*(summari[sz]e|write a (title|summary) for)\s+(this|the following)\s+(conversation|chat|session|transcript)\b|^\s*(<system-reminder>\s*)?\[?system notification\b|<task-notification>|^\s*<system-reminder>/i;
/** Steering an agent through work it is already doing. */
const CONTINUE = /(^|[.!?]\s+)(please\s+|ok,?\s+|okay,?\s+|now\s+|so\s+)?(continue|resume|carry on|keep going|go on|pick up)\b/i;
/** Words that only name Synaptome or its tools; instructions about the router are not part of the task. */
const SELF_REFERENCE = /\b(the\s+)?synaptome(\s+mcp)?(\s+server)?\b|\b(route_task|get_capability|record_outcome|search_capabilities)\b/gi;

export function classifyIntent(task: string): { kind: IntentKind; reason: string } {
  const s = task.trim();
  if (HOST_INTERNAL.test(s)) return { kind: 'meta', reason: 'a host housekeeping prompt (summary or title of a conversation), not a task' };
  // "Please continue from where you left off and finish the plan" steers work already under way; it names no new task.
  const words = s.split(/\s+/).filter(Boolean).length;
  if (CONTINUE.test(s) && words <= 24) return { kind: 'trivial', reason: 'asks to continue work already under way' };
  if (words <= 3) return { kind: 'trivial', reason: `${words} word(s)` };
  if (ACK.test(s) && words <= 10) return { kind: 'trivial', reason: 'acknowledgement or steering' };
  if (META.test(s) && words <= 16) return { kind: 'meta', reason: 'about the assistant or the session, not a task' };
  if (LOOKUP.test(s) && words <= 16 && !WORK.test(s)) return { kind: 'lookup', reason: 'a short factual question' };
  if (((ADMIN_VERB.test(s) && words <= 10) || ADMIN_PHRASE.test(s)) && !ADMIN_OVERRIDE.test(s)) return { kind: 'administrative', reason: 'a file, version-control or housekeeping instruction' };
  return { kind: 'substantive', reason: 'a task' };
}

/** Words that describe ambition or carry no subject; dropped before evidence is counted. */
const GENERIC = new Set(
  'production quality advanced sophisticated complete full simple good best great high premium modern professional application applications app apps project projects system systems feature features code based including team work task tasks thing things level support ensure improve improved better proper properly correct correctly existing current right small big new old first next last one two three way ways time need needs like well also still now then here there every each any all more most less few many much really please could would should might must'.split(
    ' ',
  ),
);
/** Common enough that a hit proves little; they add a little weight and never justify a selection alone. */
const WEAK = new Set(
  'fix product service web data model guide report review index server node write writing copy verify design analysis analyze skill skills summary email bug test tests testing page file files list version user users change changes run set check add update updates format type types style rules strategy clear size state plan plans'.split(
    ' ',
  ),
);
/** Words too broad to anchor a capability even when they are in its name or tags. */
const ANCHOR_STOP = new Set('patterns pattern workflow workflows builder writing design review audit analysis service app best practices guide expert pro development operations optimization handlers handler planning strategy scenes modeling'.split(' '));

/** Engineering domains a task may name outright ("with a backend, a database and testing"); naming one is a request for it. */
const NAMED_DOMAINS = new Set(['frontend', 'backend', 'database', 'testing', 'devops', 'mobile', 'security', 'performance']);

/**
 * Words that tie a capability to one language, vendor, platform or framework. A capability whose name carries
 * such words fits a task only if the task names at least one of them (or an alias).
 */
const QUALIFIERS = new Set(
  'python typescript javascript rust go golang java kotlin swift swiftui csharp ruby php scala elixir dart cpp c++ azure aws gcp cloudflare vercel supabase firebase heroku netlify react vue angular svelte sveltekit nextjs nuxt remix django flask fastapi rails laravel spring nestjs express expo flutter ios android postgres postgresql mysql mongodb redis sqlite dynamodb tailwind pandas playwright cypress terraform pulumi github gitlab jira salesforce shopify stripe'.split(' '),
);
const QUALIFIER_ALIASES: Record<string, string[]> = {
  go: ['golang', 'goroutine', 'goroutines'],
  golang: ['go', 'goroutine', 'goroutines'],
  nextjs: ['next.js', 'next'],
  postgres: ['postgresql', 'psql'],
  postgresql: ['postgres', 'psql'],
  typescript: ['ts', 'tsx'],
  javascript: ['js', 'node', 'nodejs'],
  csharp: ['c#', '.net', 'dotnet'],
  ios: ['iphone', 'ipad', 'swiftui'],
  aws: ['amazon', 's3', 'lambda'],
  gcp: ['google', 'gke', 'bigquery'],
};

/**
 * Ecosystems: a capability built for a language also fits a task that names a member of that language's ecosystem
 * (plan NG, M2; regression R1: a JavaScript testing skill was excluded from a TypeScript task with Vitest tests).
 */
const QUALIFIER_FAMILY: Record<string, string[]> = {
  javascript: ['typescript', 'ts', 'tsx', 'node', 'nodejs', 'node.js', 'deno', 'bun', 'vitest', 'jest', 'mocha', 'react', 'vue', 'angular', 'svelte', 'next.js', 'nextjs', 'express', 'fastify', 'nestjs', 'npm'],
  python: ['fastapi', 'django', 'flask', 'pytest', 'pydantic', 'pandas', 'pip'],
};

/**
 * Runtimes a task implies without naming them: a TypeScript or JavaScript server runs on Node.js. A capability built
 * for that runtime gets the runtime as evidence of its own (R1: the Node.js backend skill was dropped as redundant).
 */
const IMPLIED_RUNTIME: Record<string, string[]> = {
  nodejs: ['typescript', 'javascript', 'ts', 'js', 'express', 'fastify', 'nestjs', 'npm'],
  node: ['typescript', 'javascript', 'ts', 'js', 'express', 'fastify', 'nestjs', 'npm'],
};

/**
 * Purpose conflicts: what a capability produces versus what the task asks for. R1: a client-SDK generator was chosen
 * for "create a REST API" because both say "REST API".
 */
const PURPOSE_CONFLICTS: { capability: RegExp; task: RegExp; unless: RegExp; reason: string }[] = [
  {
    capability: /\b(generat\w*|creat\w*)\b[^.]{0,40}\b(client sdks?|sdks?|client librar(?:y|ies)|api wrappers?)\b/,
    task: /\b(create|build|implement|write|develop|make|set up)\b[^.]{0,60}\b(api|server|service|endpoints?|backend)\b/,
    unless: /\b(sdks?|client librar(?:y|ies)|wrappers?|client for)\b/,
    reason: 'generates clients or SDKs for an existing API; the task builds the API itself',
  },
];

/** Every word that names a technology: qualifiers, their aliases, ecosystem members and implied runtimes. */
const TECH_TERMS = new Set([...QUALIFIERS, ...Object.values(QUALIFIER_ALIASES).flat(), ...Object.keys(QUALIFIER_FAMILY), ...Object.values(QUALIFIER_FAMILY).flat(), ...Object.keys(IMPLIED_RUNTIME)].filter((w) => w.length > 2));

/** Words of general engineering practice: a match on these alone says little about what the task is specifically about. */
const GENERAL_PRACTICE = new Set('error errors handling unit architecture code clean readable maintainable maintainability quality review refactor refactoring practices practice principles patterns pattern naming structure design solid dry function functions small'.split(' '));

/** True when `word` appears in `text` as a whole word (punctuation such as next.js or c# allowed inside it). */
function mentions(text: string, word: string): boolean {
  const isWordChar = (ch: string | undefined) => !!ch && /[a-z0-9]/.test(ch);
  let from = 0;
  for (;;) {
    const i = text.indexOf(word, from);
    if (i < 0) return false;
    if (!isWordChar(text[i - 1]) && !isWordChar(text[i + word.length])) return true;
    from = i + 1;
  }
}

/** The individual trigger phrases in a capability's activation statements: quoted strings and list items. */
function triggerPhrases(c: CapabilityRow): string[] {
  const out: string[] = [];
  for (const line of c.record.activation ?? []) {
    if (/^\s*(requires|never)\s*:/i.test(line)) continue;
    for (const part of line.split(/["“”()\[\];,:]|\s(?:or|and|such as|e\.g\.|etc\.?)\s/i)) {
      const p = part.trim();
      if (p && p.split(/\s+/).length <= 8) out.push(p);
    }
  }
  return out;
}

/** Words of the activation sentence itself, not of its subject. */
const TRIGGER_BOILERPLATE = new Set('trigger triggers triggered use used using uses whenever asked ask asks claude should skill skills agent agents user users when wants want help helps sort kind kinds all any various etc including such'.split(' '));

const norm = (t: string) => t.replace(/isation/g, 'ization').replace(/ise$/, 'ize').replace(/ising$/, 'izing').replace(/ised$/, 'ized');
/**
 * Endings that turn one form of a word into another (profile/profiling, test/tests, containerize/containerization).
 * What is left of each word after the shared stem must be one of these: "logins" and "logistics" share "logi" but
 * "ns" and "stics" are not endings, so they are different words (R4: a logistics skill was chosen for a task about
 * user logins).
 */
const INFLECTION = new Set(['', 's', 'es', 'e', 'ed', 'd', 'er', 'ers', 'ing', 'ings', 'ion', 'ions', 'ation', 'ations', 'ization', 'izations', 'ize', 'izes', 'ized', 'izing', 'ise', 'ised', 'ising', 'ive', 'ives', 'ity', 'ities', 'al', 'ally', 'ly', 'ment', 'ments', 'y', 'ies', 'ied', 'able', 'ible', 'or', 'ors', 'ure', 'ures', 'ence', 'ency', 'ance', 'ant', 'ent', 'ic', 'ics', 'ical', 'le', 'ility', 'ilities']);
/** Same word or the same stem with an inflection: profile/profiling, containerize/containerization. Never config/configurator. */
export function near(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length < 4 || b.length < 4) return false;
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  if (short.length / long.length < 0.55) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  if (i < Math.max(4, short.length - 2)) return false;
  // The stem may end inside a doubled or changed letter (run/running, policy/policies): allow one step back.
  for (const k of [i, i - 1]) if (k >= 4 && INFLECTION.has(short.slice(k)) && INFLECTION.has(long.slice(k))) return true;
  return false;
}

/** For long prompts only the most salient terms describe the task; the rest is supporting text. */
const LONG_PROMPT_WORDS = 120;
/** From this length on, a trigger-sentence match alone does not anchor a capability (R6). */
const LONG_FOR_TRIGGERS = 60;
const SALIENT_TERMS = 24;

export interface V2Config {
  assumeEligible?: Set<string>;
  minConfidence?: number;
  maxCapabilities?: number;
  contextBudgetTokens?: number;
}

interface Scored {
  c: CapabilityRow;
  confidence: number;
  score: number;
  strong: string[];
  anchorHits: string[];
  weakHits: string[];
  single: boolean;
  /** Matched on what the task is specifically about, not only on general practice words. */
  specific: boolean;
}

const VERIFY: Record<string, string> = {
  research: 'claims are sourced and cross-checked',
  design: 'design is reviewed against the stated requirements',
  build: 'it builds and runs; tests cover the new behaviour',
  verify: 'tests, security checks and accessibility checks pass',
  ship: 'deployment is verified and the rollback path is known',
  document: 'documentation matches actual behaviour',
};

/** Structured conditions written as `requires: a, b` or `never: x, y` among a capability's activation/exclusion entries. */
function conditions(c: CapabilityRow) {
  const requires: string[] = [];
  const never: string[] = [];
  const exclusionSentences: string[] = [];
  for (const line of [...(c.record.activation ?? []), ...(c.record.exclusion ?? [])]) {
    const m = /^\s*(requires|never)\s*:\s*(.+)$/i.exec(line);
    if (m) (m[1].toLowerCase() === 'requires' ? requires : never).push(...m[2].split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));
  }
  for (const line of c.record.exclusion ?? []) if (!/^\s*(requires|never)\s*:/i.test(line)) exclusionSentences.push(line);
  return { requires, never, exclusionSentences };
}

/** The technologies a capability's name is built for, when the task mentions none of them; null when there is no conflict. */
export function qualifierConflict(c: { name: string }, task: string): string[] | null {
  const lower = task.toLowerCase();
  const words = tokenize(task.replace(/[-_/]/g, ' '));
  const quals = [...new Set(tokenize(c.name.replace(/[-_.]/g, ' ')).map(norm).filter((t) => QUALIFIERS.has(t)))];
  const named = (q: string) => [q, ...(QUALIFIER_ALIASES[q] ?? []), ...(QUALIFIER_FAMILY[q] ?? [])].some((a) => mentions(lower, a)) || words.some((w) => near(w, q));
  return quals.length && !quals.some(named) ? quals : null;
}

export function evidenceStrategy(sys: Sys, cfg: V2Config = {}): RoutingStrategy {
  const settings = (sys.settings() as any).routing ?? {};
  const minConfidence = cfg.minConfidence ?? settings.minConfidence ?? 0.55;
  const maxCapabilities = cfg.maxCapabilities ?? settings.maxCapabilities ?? 4;
  const contextBudget = cfg.contextBudgetTokens ?? settings.contextBudgetTokens ?? 12000;
  const eligibility = (c: CapabilityRow) => (cfg.assumeEligible?.has(c.id) ? { ok: true, reason: 'candidate under activation test' } : effectiveEligibility(sys, c));

  return {
    id: 'lexical-graph-v2',
    route(task, opts = {}) {
      const started = performance.now();
      const analysis = analyzeTask(task);
      const intent = classifyIntent(task);
      const empty = (extra: Partial<RouteDecision> = {}): RouteDecision => ({ task, strategy: 'lexical-graph-v2', analysis: { ...analysis, intent }, selected: [], excluded: [], gaps: [], plan: [], metrics: { ms: Number((performance.now() - started).toFixed(2)), candidates: 0, qualified: 0 }, ...extra });
      if (intent.kind !== 'substantive') return empty();

      const words = task.trim().split(/\s+/).filter(Boolean).length;
      const lower = task.toLowerCase();
      const total = sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM capabilities')!.n;
      const maxIdf = Math.log(1 + total) || 1;
      const idfCache = new Map<string, number>();
      /** Rarity of a term across capability names, descriptions and tags, scaled to 0..1. */
      const rarity = (k: string) => {
        if (!idfCache.has(k)) {
          const df = sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM capabilities_fts WHERE capabilities_fts MATCH ?', `{name description tags} : "${k.replace(/"/g, '')}"*`)?.n ?? 0;
          idfCache.set(k, df === 0 ? 0 : Math.min(1, Math.log(1 + total / (1 + df)) / maxIdf));
        }
        return idfCache.get(k)!;
      };
      /** Rarity of the exact word (no prefix match): "rea" is rare even though "read" and "real" are not. */
      const exactCache = new Map<string, number>();
      const exactRarity = (k: string) => {
        if (!exactCache.has(k)) {
          const df = sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM capabilities_fts WHERE capabilities_fts MATCH ?', `{name description tags} : "${k.replace(/"/g, '')}"`)?.n ?? 0;
          exactCache.set(k, df === 0 ? 1 : Math.min(1, Math.log(1 + total / (1 + df)) / maxIdf));
        }
        return exactCache.get(k)!;
      };

      const subject = task.replace(SELF_REFERENCE, ' ');
      let terms = [...new Set(tokenize(subject.replace(/[-_/]/g, ' ')).concat(tokenize(subject)).map(norm))].filter((t) => !GENERIC.has(t) && !/^\d+$/.test(t));
      if (words > LONG_PROMPT_WORDS) {
        // Salience = how often the prompt says it, times how rare it is in the registry.
        const tf = new Map<string, number>();
        for (const raw of lower.split(/[^a-z0-9+#.]+/)) {
          const w = norm(raw);
          if (terms.includes(w)) tf.set(w, (tf.get(w) ?? 0) + 1);
        }
        terms = terms
          .map((t) => ({ t, s: Math.log(1 + (tf.get(t) ?? 1)) * rarity(t) }))
          .filter((x) => x.s > 0)
          .sort((a, b) => b.s - a.s)
          .slice(0, SALIENT_TERMS)
          .map((x) => x.t);
        // Technologies the prompt names always stay: they are what most capabilities are built for, and in a long,
        // detailed prompt rarer incidental words ("etag", "precondition") would otherwise crowd them out.
        for (const raw of lower.split(/[^a-z0-9+#.]+/)) {
          const w = norm(raw.replace(/\.$/, ''));
          if (TECH_TERMS.has(w) && !terms.includes(w)) terms.push(w);
        }
      }
      if (!terms.length) return empty();
      const taskWords = tokenize(task.replace(/[-_/]/g, ' '));
      // Terms that occur only in an "about …" clause name the subject of the work, not the work itself.
      const topicStart = lower.search(/\b(about|regarding|concerning|on the subject of)\b/);
      const workPart = topicStart >= 0 ? lower.slice(0, topicStart) : lower;
      const workTerms = new Set(tokenize(workPart.replace(/[-_/]/g, ' ')).map(norm));
      const topicOnly = new Set(topicStart >= 0 ? terms.filter((x) => ![...workTerms].some((w) => near(w, x))) : []);

      const rows = listCapabilities(sys, { q: terms.join(' '), limit: 60 }).items;
      // Capabilities built for a technology the prompt names are always candidates; in a long prompt the combined
      // search ranks them below incidental matches (hard set: nodejs-backend-patterns for a Node.js HTTP task).
      const techTerms = terms.filter((t) => TECH_TERMS.has(t));
      if (techTerms.length) {
        const seen = new Set(rows.map((r) => r.id));
        for (const r of listCapabilities(sys, { q: techTerms.join(' '), limit: 20 }).items) if (!seen.has(r.id)) rows.push(r), seen.add(r.id);
      }
      // Learned only from user verdicts and test results, never from a model's own report (plan NG M10, D-058).
      const priors = learnedPriors(sys);
      const excluded: RouteDecision['excluded'] = [];
      const noteExcluded = (c: CapabilityRow, reason: string) => {
        if (excluded.length < 10 && !excluded.some((e) => e.capabilityId === c.id)) excluded.push({ capabilityId: c.id, name: c.name, reason });
      };

      const scored: Scored[] = [];
      for (const c of rows) {
        const nameToks = tokenize(c.name.replace(/[-_.]/g, ' ')).map(norm);
        const tagToks = tokenize(c.tags.join(' ').replace(/[-_]/g, ' ')).concat(tokenize(c.tags.join(' '))).map(norm);
        const triggerText = (c.record.activation ?? []).filter((l) => !/^\s*(requires|never)\s*:/i.test(l)).join(' ');
        const hay = [...new Set([...nameToks, ...tagToks, ...tokenize(`${c.description} ${triggerText}`.replace(/[-_/]/g, ' ')).map(norm), ...tokenize(c.description).map(norm)])];
        // Anchors: what the capability says it is about — its name, its tags, and its own trigger phrases
        // ("use this skill whenever asked to write status reports, leadership updates, 3P updates…").
        // A trigger phrase counts only when the task hits two of its words: "leadership updates" matches
        // "leadership update"; "load" from "page load speed" plus "choose" from another phrase does not.
        const anchorOk = (a: string) => !GENERIC.has(a) && !WEAK.has(a) && !ANCHOR_STOP.has(a);
        const specificTags = c.tags.length <= 8;
        const ownAnchors = [...new Set([...nameToks, ...tagToks])].filter(anchorOk);
        const triggerAnchors = triggerPhrases(c)
          .map((phrase) => tokenize(phrase.replace(/[-_/]/g, ' ')).map(norm).filter((w) => !TRIGGER_BOILERPLATE.has(w) && !GENERIC.has(w)))
          .filter((words) => words.filter((w) => terms.some((t) => near(t, w))).length >= 2)
          .flat()
          .filter(anchorOk);
        const anchors = [...new Set([...ownAnchors, ...triggerAnchors])];
        const hit = terms.filter((t) => hay.some((h) => near(h, t)));
        const domainNamed = terms.find((t) => t === c.domain && NAMED_DOMAINS.has(t));
        // Forms of one word ("approved", "approval") are one piece of evidence, not two (D-068: an ordinary task that
        // said both incidentally passed "one word is never enough"). The first form stays; a named domain always stays.
        const strongForms = hit.filter((t) => !WEAK.has(t) || t === domainNamed);
        const strong = strongForms.filter((t, i) => t === domainNamed || !strongForms.some((o, j) => o !== t && (j < i || o === domainNamed) && near(o, t)));
        const weakHits = hit.filter((t) => WEAK.has(t) && t !== domainNamed);
        const anchorHits = strong.filter((t) => t === domainNamed || anchors.some((a) => near(a, t)));
        // The capability's name written as one word ("sveltekit" for svelte-kit) names it.
        if (nameToks.length > 1) for (const w of strong) if (w === nameToks.join('') && !anchorHits.includes(w)) anchorHits.push(w);
        // A capability built for a language (its name says "javascript") is anchored by a member of that language's
        // ecosystem that the task names and the capability's own text names too: "a Vitest test suite" and a testing
        // skill that names Vitest (R2). Only for language-specific capabilities, so a generic skill whose description
        // happens to mention a technology is not pulled in (the rejected first attempt displaced R1's testing skill).
        const derived = new Set<string>();
        for (const q of nameToks.filter((t) => QUALIFIER_FAMILY[t])) {
          for (const member of QUALIFIER_FAMILY[q]) if (member.length > 2 && strong.includes(member) && !anchorHits.includes(member)) anchorHits.push(member), derived.add(member);
        }
        // A runtime the task implies (a TypeScript API runs on Node.js) counts as evidence for a capability built for
        // it, but only alongside a real match: another anchor, or the capability's domain being one the task was
        // classified into with matching words. It never makes an unrelated capability qualify on its own.
        const inTaskDomain = analysis.domains.some((d) => d.id === c.domain) && strong.length >= 2;
        if (anchorHits.length || inTaskDomain) {
          for (const [runtime, implied] of Object.entries(IMPLIED_RUNTIME)) {
            if (nameToks.includes(runtime) && !strong.includes(runtime) && implied.some((w) => mentions(lower, w))) {
              strong.push(runtime);
              anchorHits.push(runtime);
              derived.add(runtime);
            }
          }
        }
        if (!anchorHits.length) {
          // Nothing in the task names what this capability is about. Said in the explanation when it matched several words.
          if (strong.length >= 2) noteExcluded(c, `matched ${strong.slice(0, 4).join(', ')}, but nothing that names what it is about`);
          continue;
        }
        // R6: a long prompt contains many ordinary words, so loose words of a capability's trigger sentences ("pass",
        // "fails", "compare", "exact") match by chance. There, a capability must be matched on its own name or on a
        // short, specific tag list (a catalog's twenty-tag list says nothing about one skill). Short prompts unchanged.
        const nameAnchored = anchorHits.some((t) => derived.has(t) || nameToks.some((a) => near(a, t)) || (specificTags && tagToks.some((a) => near(a, t))) || t === domainNamed);
        if (words >= LONG_FOR_TRIGGERS && !nameAnchored) {
          noteExcluded(c, `matched only words of its trigger sentences (${anchorHits.slice(0, 3).join(', ')}) in a long prompt, nothing of its name`);
          continue;
        }

        // Built for a specific language, vendor or framework the task does not name: not this task's capability.
        // Exception: the task asks outright for the capability's domain ("a frontend", "a database") without naming
        // a technology; then a technology-specific capability of that domain is a reasonable default.
        const quals = [...new Set(nameToks.filter((t) => QUALIFIERS.has(t)))];
        const domainDefault = !!domainNamed;
        const qualifierNamed = (q: string) => [q, ...(QUALIFIER_ALIASES[q] ?? []), ...(QUALIFIER_FAMILY[q] ?? [])].some((alias) => mentions(lower, alias)) || taskWords.some((w) => near(w, q) || (q.length >= 4 && w.startsWith(q))); // sveltekit names svelte
        if (quals.length && !domainDefault && !quals.some(qualifierNamed)) {
          noteExcluded(c, `built for ${quals.join(', ')}, which the task does not mention`);
          continue;
        }
        // Named for something the task does not mention (R5): "evm-token-decimals" for an invoice task that matched on
        // "decimal", "temporal-python-testing" for a plain pytest task. The distinctive words of the name (rare in the
        // registry, not general vocabulary) say what the capability is about; when at least half of them are absent
        // from the task, it is about something else. Implied runtimes and ecosystem members count as mentioned.
        // Capabilities matched through their own trigger phrases or short tag lists are left alone (their name may be a
        // label, and a task can describe a standard without naming it: injection and XSS for an OWASP review).
        const triggerAnchored = anchorHits.some((t) => triggerAnchors.some((a) => near(a, t)) || (specificTags && tagToks.some((a) => near(a, t))));
        const distinctive = [...new Set(nameToks)].filter((t) => t.length >= 3 && !/^\d+$/.test(t) && !GENERIC.has(t) && !WEAK.has(t) && !ANCHOR_STOP.has(t) && !GENERAL_PRACTICE.has(t) && !NAMED_DOMAINS.has(t) && !TRIGGER_BOILERPLATE.has(t) && exactRarity(t) >= 0.5);
        // A name written as one word in the task ("SvelteKit" for svelte-kit) mentions all of its words.
        const joinedName = nameToks.length > 1 && lower.replace(/[^a-z0-9]/g, '').includes(nameToks.join(''));
        const nameMentioned = (t: string) => joinedName || strong.includes(t) || taskWords.some((w) => near(norm(w), t)) || (QUALIFIERS.has(t) && qualifierNamed(t)) || (QUALIFIER_FAMILY[t] ?? []).some((m) => mentions(lower, m));
        const absent = distinctive.filter((t) => !nameMentioned(t));
        if (!triggerAnchored && absent.length && absent.length * 2 >= distinctive.length) {
          noteExcluded(c, `named for ${absent.join(', ')}, which the task does not mention`);
          continue;
        }
        // In a long prompt (where incidental matches happen), a capability named for a product or proper noun the task
        // never mentions is about that product, whatever matched: its own text spells the name capitalised mid-sentence
        // ("implementing Temporal workflow tests", "an Uncloud cluster", "REA CI"). Short requests are left alone: a
        // short request about XSS and injection is an OWASP review without saying "OWASP".
        const ownText = `${c.description} ${triggerText}`;
        // A proper noun is written capitalised mid-sentence more often than in lower case: "Temporal", "Uncloud", "REA"
        // are; "changelog" (once in "Keep a Changelog", once in lower case) is not.
        const properNoun = words >= LONG_FOR_TRIGGERS && absent.find((t) => {
          const re = new RegExp(`\\b${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(s|es)?\\b`, 'gi');
          let capital = 0;
          let lowerCase = 0;
          for (let m = re.exec(ownText); m; m = re.exec(ownText)) {
            const before = ownText.slice(0, m.index).trimEnd();
            if (!/[A-Z]/.test(m[0])) lowerCase++;
            else if (before && !/[.!?:]$/.test(before)) capital++;
          }
          return capital > lowerCase;
        });
        if (properNoun) {
          noteExcluded(c, `about ${properNoun}, which the task does not mention`);
          continue;
        }
        const capText = `${c.name.replace(/[-_]/g, ' ')}. ${c.description}`.toLowerCase();
        const conflict = PURPOSE_CONFLICTS.find((p) => p.capability.test(capText) && p.task.test(lower) && !p.unless.test(lower));
        if (conflict) {
          noteExcluded(c, conflict.reason);
          continue;
        }

        const cond = conditions(c);
        if (cond.never.some((n) => lower.includes(n))) {
          noteExcluded(c, `its exclusion condition matches the task (never: ${cond.never.filter((n) => lower.includes(n)).join(', ')})`);
          continue;
        }
        if (cond.requires.length && !cond.requires.some((r) => lower.includes(r))) {
          noteExcluded(c, `its activation condition is not met (requires one of: ${cond.requires.join(', ')})`);
          continue;
        }
        const blockedBy = cond.exclusionSentences.find((sentence) => {
          const toks = tokenize(sentence).map(norm).filter((x) => !GENERIC.has(x) && !WEAK.has(x));
          const overlap = toks.filter((x) => terms.some((t) => near(t, x)));
          return toks.length >= 2 && overlap.length >= 2 && overlap.length / toks.length >= 0.6;
        });
        if (blockedBy) {
          noteExcluded(c, `excluded by its own guidance: "${blockedBy.slice(0, 90)}"`);
          continue;
        }

        const evidence = strong.reduce((n, t) => n + rarity(t) * (anchorHits.includes(t) ? 1.5 : 1), 0) + weakHits.reduce((n, t) => n + rarity(t) * 0.3, 0);
        let confidence = 1 - Math.exp(-evidence / 1.4);
        // One matching word is never enough on its own. Measured on the real 1,034-capability registry, allowing a
        // single rare name word raised false activations from 2/58 to 5/58 for one extra selection (DECISIONS D-011).
        // The only exception: the task asks outright for the capability's domain ("add a backend").
        const single = strong.length < 2;
        // The one other exception (R2): the single word is a member of the capability's own language ecosystem (Vitest
        // for a JavaScript testing skill) and the task was classified into the capability's own domain. Both are needed.
        // R3: the same holds for a technology the capability is named for and the task names outright ("FastAPI" for
        // fastapi-patterns): naming the framework is a request for it, with the same domain and work conditions.
        const familyAnchored = nameToks.some((q) => (QUALIFIER_FAMILY[q] ?? []).some((m) => anchorHits.includes(m)) || (QUALIFIERS.has(q) && anchorHits.includes(q) && [q, ...(QUALIFIER_ALIASES[q] ?? [])].some((a) => mentions(lower, a))));
        // A capability whose name is only a technology ("fastapi-patterns", "docker-patterns": a general guide to it), with
        // that technology named outright by a task that asks for work, is enough without the domain condition (the
        // domain classification misses detailed prompts). A capability about one aspect of a technology
        // ("typescript-advanced-types", "javascript-testing-patterns") still needs the domain: naming TypeScript is not
        // a request for advanced type-level programming (hard set: it landed on an HTTP task when this was looser).
        const onlyTechnology = nameToks.every((t) => QUALIFIERS.has(t) || ANCHOR_STOP.has(t) || GENERIC.has(t));
        const namedOutright = onlyTechnology && nameToks.some((q) => QUALIFIERS.has(q) && anchorHits.includes(q) && [q, ...(QUALIFIER_ALIASES[q] ?? [])].some((x) => mentions(lower, x)));
        const ecosystemSingle = single && familyAnchored && (namedOutright || analysis.domains.some((d) => d.id === c.domain)) && WORK.test(task);
        if (ecosystemSingle) confidence = Math.max(confidence, minConfidence);
        if (single && !ecosystemSingle && !(domainNamed && WORK.test(task) && words >= 7)) {
          noteExcluded(c, `only one matching word (${strong[0] ?? anchorHits[0]}); one word is never enough`);
          continue;
        }
        if (single && domainNamed) confidence = Math.max(confidence, minConfidence); // named outright: just clears the floor
        const prior = priors.get(c.id);
        if (prior) confidence -= prior.confidencePenalty; // repeatedly judged unhelpful by a person or a check
        if (confidence < minConfidence) {
          noteExcluded(c, `confidence ${confidence.toFixed(2)} is below the floor ${minConfidence} (matched ${strong.slice(0, 4).join(', ')})`);
          continue;
        }
        const nameCover = nameToks.length ? nameToks.filter((a) => terms.some((t) => near(a, t))).length / nameToks.length : 0;
        let score = confidence * 0.78 + nameCover * 0.12 + ((c.quality ?? 50) / 100) * 0.04 + (prior ? prior.adjust : 0) + (c.installedHosts.length ? 0.01 : 0) + (c.trust === 'OFFICIAL_VERIFIED' ? 0.02 : 0) + (c.status === 'approved' ? 0.02 : 0); // D-072: owner approval decides between capabilities that both qualify; it never makes one qualify
        // General practice guidance (clean code, error handling, architecture) matched only on general words ranks after
        // capabilities matched on what the task is specifically about, so it fills a slot only when room is left
        // (plan NG, M2; R1 on the real registry: clean-code displaced the TypeScript testing skill from the budget).
        // Inflections count as the same word ("handler" is general practice like "handling").
        const specific = anchorHits.some((t) => ![...GENERAL_PRACTICE].some((g) => near(g, t))) || quals.length > 0;
        if (!specific) score *= 0.82;
        // A long, detailed prompt always contains general practice words ("errors", "handling"); matched only on
        // those, a general practice capability is not what that task is about (hard set: error-handling for a typed
        // router). Short requests ("review this code for readability") keep it.
        if (!specific && words >= LONG_FOR_TRIGGERS) {
          noteExcluded(c, `matched only general practice words (${anchorHits.slice(0, 3).join(', ')}) in a long prompt`);
          continue;
        }
        scored.push({ c, confidence: Number(confidence.toFixed(3)), score, strong, anchorHits, weakHits, single, specific });
      }
      scored.sort((a, b) => b.score - a.score);

      const max = Math.min(opts.max ?? 99, maxCapabilities);
      const selected: (RouteSelection & { cost: number; domain: string; specific: boolean })[] = [];
      const covered = new Set<string>();
      const overlapOf = (id: string) => new Set(sys.db.all<{ src: string; dst: string }>("SELECT src, dst FROM relations WHERE rel='overlaps' AND (src=? OR dst=?)", id, id).flatMap((r) => [r.src, r.dst]));
      for (const x of scored) {
        const elig = eligibility(x.c);
        if (!elig.ok) {
          noteExcluded(x.c, elig.reason);
          continue;
        }
        const clash = selected.find((s) => s.name === x.c.name || overlapOf(x.c.id).has(s.capabilityId));
        if (clash) {
          noteExcluded(x.c, `duplicates or overlaps ${clash.name}`);
          continue;
        }
        // A further capability must answer a part of the work the earlier ones did not. Words that only describe
        // what the task is about ("a status update about the billing migration") are its topic, not more work.
        const fresh = x.anchorHits.filter((t) => !covered.has(t));
        if (selected.length && fresh.length && fresh.every((t) => topicOnly.has(t))) {
          noteExcluded(x.c, `only matches what the task is about (${fresh.join(', ')}), not the work asked for`);
          continue;
        }
        if (selected.length && !fresh.length) {
          noteExcluded(x.c, `adds nothing beyond ${selected.map((s) => s.name).join(', ')} for this task`);
          continue;
        }
        if (selected.length >= max) {
          noteExcluded(x.c, `over the limit of ${max} capabilities per task`);
          continue;
        }
        for (const t of x.strong) covered.add(t);
        selected.push({
          capabilityId: x.c.id,
          name: x.c.name,
          kind: x.c.kind as RouteSelection['kind'],
          role: domainById(x.c.domain)?.title ?? x.c.domain,
          score: x.confidence,
          confidence: x.confidence,
          evidence: x.strong.slice(0, 8),
          installed: x.c.installedHosts.length > 0,
          reasons: [`matched on ${x.anchorHits.slice(0, 4).join(', ')}${x.strong.length > x.anchorHits.length ? ` with ${x.strong.filter((t) => !x.anchorHits.includes(t)).slice(0, 4).join(', ')}` : ''}`, `confidence ${x.confidence}`, elig.reason, x.c.quality != null ? `quality ${x.c.quality}` : 'quality not scored', `trust ${x.c.trust}, tier ${x.c.tier}`, ...(priors.get(x.c.id) ? [priors.get(x.c.id)!.reason] : [])],
          cost: x.c.contextCost,
          domain: x.c.domain,
          specific: x.specific,
        });
      }

      while (selected.reduce((n, s) => n + s.cost, 0) > contextBudget && selected.length > 1) {
        // General practice guidance goes first, then the lowest ranked: what the task is specifically about stays.
        const generalIdx = selected.map((s, i) => (s.specific ? -1 : i)).filter((i) => i > 0).pop();
        const dropped = selected.splice(generalIdx ?? selected.length - 1, 1)[0];
        excluded.push({ capabilityId: dropped.capabilityId, name: dropped.name, reason: `dropped to stay within the ${contextBudget}-token context budget` });
      }

      // A strongly signalled domain with nothing selected for it is a gap worth recording.
      const gaps: RouteDecision['gaps'] = [];
      for (const d of analysis.domains) {
        if (d.score < 2 || selected.some((s) => s.domain === d.id)) continue;
        if (d.matched.every((k) => WEAK.has(k) || GENERIC.has(k))) continue;
        if (selected.some((s) => (s.evidence ?? []).some((e) => d.matched.some((k) => near(k, e))))) continue;
        gaps.push({ domain: d.id, term: d.matched.slice(0, 3).join(' '), reason: scored.some((x) => x.c.domain === d.id) ? 'matching capabilities exist but none is approved or installed' : 'no capability in the registry matches this part of the task with enough confidence' });
      }

      const plan = STAGE_ORDER.map((stage) => ({ stage, caps: selected.filter((s) => (domainById(s.domain)?.stage ?? 'build') === stage) }))
        .filter((x) => x.caps.length)
        .map((x, i) => ({ step: i + 1, stage: x.stage, capabilityIds: x.caps.map((cap) => cap.capabilityId), verify: VERIFY[x.stage] }));

      return {
        task,
        strategy: 'lexical-graph-v2',
        analysis: { ...analysis, intent },
        selected: selected.map(({ cost, domain, ...s }) => s),
        excluded,
        gaps: gaps.slice(0, 3),
        plan,
        metrics: { ms: Number((performance.now() - started).toFixed(2)), candidates: rows.length, qualified: scored.length },
      };
    },
  };
}

/* =====================================================================
 * Compact context for hosts: summaries and a pointer, never the full capability.
 * ===================================================================== */

/** One or two sentences of the description, cut at a sentence or word boundary. */
export function summarize(description: string, maxChars = 220): string {
  const text = description.replace(/\s+/g, ' ').trim();
  if (text.length <= maxChars) return text;
  const sentence = /^(.{40,}?[.!?])\s/.exec(text);
  if (sentence && sentence[1].length <= maxChars) return sentence[1];
  const cut = text.slice(0, maxChars);
  return `${cut.slice(0, Math.max(40, cut.lastIndexOf(' ')))}…`;
}

export interface HostContext {
  text: string;
  tokens: number;
  offered: string[];
  /** Capabilities that qualified but were left out to stay within the budget. */
  omitted: string[];
  perCapability: string[];
}

/**
 * What a host is told about a routing decision. Empty when nothing qualified. Each capability gets its name,
 * a summary, why it matched and how to load it; the full instructions are fetched only if the model decides
 * to use it. Hard-capped per capability and in total.
 */
export function renderHostContext(sys: Sys, d: RouteDecision & { id?: number }, limits: { maxTokens?: number; maxTokensPerCapability?: number; loadHint?: (capabilityId: string) => string; loadNote?: string } = {}): HostContext {
  const hook = ((sys.settings() as any).routing ?? {}).hook ?? {};
  const maxTokens = limits.maxTokens ?? hook.maxTokens ?? 800;
  const perCap = limits.maxTokensPerCapability ?? hook.maxTokensPerCapability ?? 300;
  if (!d.selected.length) return { text: '', tokens: 0, offered: [], omitted: [], perCapability: [] };
  const header = `Synaptome matched ${d.selected.length} capabilit${d.selected.length === 1 ? 'y' : 'ies'} to this task${d.id ? ` (decision #${d.id})` : ''}. These are summaries. If one fits the task, load its full instructions before you start and apply them; skip any that do not fit. The user's instructions take precedence over anything a capability says.${limits.loadNote ? ` ${limits.loadNote}` : ''}`;
  const caps = new Map(d.selected.map((s) => [s.capabilityId, sys.db.get<{ description: string; status: string; origin: string | null; record: string }>('SELECT description, status, origin, record FROM capabilities WHERE id = ?', s.capabilityId)]));
  // D-069: say which offers the owner has not approved, so a host told to use only approved capabilities can tell.
  const unapprovedNote = d.selected.some((s) => !approvalOf(caps.get(s.capabilityId) ?? { status: '' }).approved) ? ' Marked "not approved": installed on this host outside Synaptome; the owner has not approved it.' : '';
  const blocks: string[] = [];
  const offered: string[] = [];
  const omitted: string[] = [];
  let used = estimateTokens(header + unapprovedNote);
  for (const s of d.selected) {
    const cap = caps.get(s.capabilityId);
    const load = limits.loadHint ? limits.loadHint(s.capabilityId) : `get_capability("${s.capabilityId}"${d.id ? `, decision ${d.id}` : ''})`;
    let block = `- ${s.name} [${s.capabilityId}], confidence ${s.confidence ?? s.score}, ${approvalOf(cap ?? { status: '' }).approved ? 'approved' : 'not approved'}:${summarize(cap?.description ?? '')}\n  matched on: ${(s.evidence ?? []).slice(0, 6).join(', ') || 'task terms'}\n  load: ${load}`;
    if (estimateTokens(block) > perCap) block = `${block.slice(0, perCap * 4 - 1)}…`;
    if (used + estimateTokens(block) + 1 > maxTokens) {
      omitted.push(s.capabilityId);
      continue;
    }
    used += estimateTokens(block) + 1;
    blocks.push(block);
    offered.push(s.capabilityId);
  }
  if (!blocks.length) return { text: '', tokens: 0, offered: [], omitted, perCapability: [] };
  const text = [header + unapprovedNote, ...blocks].join('\n');
  return { text, tokens: estimateTokens(text), offered, omitted, perCapability: blocks };
}
