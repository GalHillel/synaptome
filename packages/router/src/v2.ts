import { clipToTokens, splitWords, type CapabilityRow, type RouteDecision, type RouteSelection, type RoutingStrategy, type Sys, STAGE_ORDER, domainById, estimateTokens, getCapabilities, learnedPriors, tokenize } from '@synaptome/core';
import { readRequest } from '@synaptome/language';
import { candidates } from './candidates';
import { analyzeTask, approvalOf, effectiveEligibility } from './index';

export type IntentKind = 'substantive' | 'trivial' | 'administrative' | 'meta' | 'lookup';

const WORK =
  /\b(build|implement|design|architect|create|develop|write|draft|author|compose|add|fix|debug|diagnose|investigate|reproduce|review|audit|assess|evaluate|plan|propose|outline|map|model|migrate|deploy|set ?up|configure|optimi[sz]e|improve|tune|refactor|rewrite|port|convert|test|analy[sz]e|profile|scrape|scan|research|survey|compare|prepare|containeri[sz]e|integrate|secure|harden|document|extract|generate|train|benchmark|ship|launch|run an?|do an?|make)\b/i;
const ACK = /^(thanks|thank you|thx|ok|okay|k|yes|yep|yeah|no|nope|sure|great|nice|perfect|cool|good (morning|afternoon|evening|night)|hi|hello|hey|continue|proceed|go ahead|go on|wait|stop|never ?mind|please (proceed|continue|go ahead)|sounds good|looks good|lgtm|do it|carry on)\b/i;
const META = /\b(you just|did you|have you|are you|can you see|could you see|which model|what model|this session|this conversation|so far|what did (you|we)|what are you going to|what you are going to|before you do it|your (context|instructions|memory)|how many tokens)\b/i;
const LOOKUP = /^(what (does|do|is|are|was|were|time|version|day)|which (version|one|file|branch)|is (the|there|it|this)|are (the|there|we)|did (the|it|we)|does (the|it|this)|do we|how (many|much|long|old)|who (is|was|wrote)|when (is|was|did|does)|where (is|are|did))\b/i;
const ADMIN_VERB = /^(rename|delete|remove|move|open|show|list|commit|push|pull|run|rerun|re-run|install|bump|undo|revert|paste|copy|spell-?check|close|print|cat|cd|checkout|merge|stash|tag|save|export|upload|download|restart|kill|clear|refresh)\b/i;
const ADMIN_PHRASE = /^add .{1,40} to the (list|readme|notes?|changelog|issue|title|doc)\b(?!\s+(?!(and|for|of|in|on|with|from|that|as|at|about|please|file|section)\b)[a-z])|\bupdate my (notes?|calendar|to-?dos?|reminders?)\b(?!\s+(?!(and|for|of|in|on|with|from|that|as|at|about|to|so|by|please|now|again|file|list|entry|entries)\b)[a-z])/i;
const ADMIN_OVERRIDE = /\b(audit|review|migration|migrations|benchmark|profil\w*|analysis|refactor\w*|pipeline|architecture|threat|vulnerab\w*|accessib\w*)\b/i;

const HOST_INTERNAL = /^\s*(below is|here is|the following is)\s+(a|an|the)\s+(conversation|chat|session|transcript)\b|^\s*(summari[sz]e|write a (title|summary) for)\s+(this|the following)\s+(conversation|chat|session|transcript)\b|^\s*(<system-reminder>\s*)?\[?system notification\b|<task-notification>|^\s*<system-reminder>/i;
const CONTINUE = /(^|[.!?]\s+)(please\s+|ok,?\s+|okay,?\s+|now\s+|so\s+)?(continue|resume(?=\s*([.,!]|$|the|this|that|my|your|our|it|from|where|with|work|working)\b|\s*$)(?!\s+(the|an?)\s+(?!(work|task|session)\b)[^.!?]*\b(when|whenever|automatically)\b)|carry on|keep going|go on|pick up)(?=\W|$)/i;
const SELF_REFERENCE = /\b(the\s+)?synaptome(\s+mcp)?(\s+server)?\b|\b(route_task|get_capability|record_outcome|search_capabilities)\b/gi;

const STEERING = new RegExp(`^(?:${ACK.source.slice(2, -3)})\\b[\\s,.!:;-]+(?:(?:now|then|next|please|also|so|and|let's)[\\s,]+)*`, 'i');
const STARTS_WORK = new RegExp(`^${WORK.source}`, 'i');
const HOUSEKEEPING = /\b(files?|folders?|director(y|ies)|branch(es)?|commits?|tags?|tests|lines?|repo(sitory)?|readme|packages?|dependenc(y|ies)|version|changes|changelog|terminal|server|window|tab|logs?|stash|pr|pull request|origin|main|master)\b/i;

export function classifyIntent(task: string): { kind: IntentKind; reason: string } {
  const opening = STEERING.exec(task.trim());
  const rest = opening ? task.trim().slice(opening[0].length) : '';
  const s = STARTS_WORK.test(rest) && splitWords(rest).length > 3 ? rest : task.trim();
  if (HOST_INTERNAL.test(s)) return { kind: 'meta', reason: 'a host housekeeping prompt (summary or title of a conversation), not a task' };
  const words = splitWords(s).length;
  if (CONTINUE.test(s) && words <= 24) return { kind: 'trivial', reason: 'asks to continue work already under way' };
  if (words <= 3 && !(words === 3 && STARTS_WORK.test(s) && !/\b(it|this|that|them|the|an?|my|better)\b/i.test(s))) return { kind: 'trivial', reason: `${words} word(s)` };
  if (ACK.test(s) && words <= 10) return { kind: 'trivial', reason: 'acknowledgement or steering' };
  if (META.test(s) && words <= 16) return { kind: 'meta', reason: 'about the assistant or the session, not a task' };
  if (LOOKUP.test(s) && words <= 16 && !WORK.test(s)) return { kind: 'lookup', reason: 'a short factual question' };
  if (((ADMIN_VERB.test(s) && (words <= 5 || (words <= 10 && HOUSEKEEPING.test(s)))) || ADMIN_PHRASE.test(s)) && !ADMIN_OVERRIDE.test(s)) return { kind: 'administrative', reason: 'a file, version-control or housekeeping instruction' };
  return { kind: 'substantive', reason: 'a task' };
}

const GENERIC = new Set(
  'production quality advanced sophisticated complete full simple good best great high premium modern professional application applications app apps project projects system systems feature features code based including team work task tasks thing things level support ensure improve improved better proper properly correct correctly existing current right small big new old first next last one two three way ways time need needs like well also still now then here there every each any all more most less few many much really please could would should might must'.split(
    ' ',
  ),
);
const WEAK = new Set(
  'fix product service web data model guide report review index server node write writing copy verify design analysis analyze skill skills summary email bug test tests testing page file files list version user users change changes run set check add update updates format type types style rules strategy clear size state plan plans'.split(
    ' ',
  ),
);
const ANCHOR_STOP = new Set('patterns pattern workflow workflows builder writing design review audit analysis service app best practices guide expert pro development operations optimization handlers handler planning strategy scenes modeling'.split(' '));

const NAMED_DOMAINS = new Set(['frontend', 'backend', 'database', 'testing', 'devops', 'mobile', 'security', 'performance']);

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

const QUALIFIER_FAMILY: Record<string, string[]> = {
  javascript: ['typescript', 'ts', 'tsx', 'node', 'nodejs', 'node.js', 'deno', 'bun', 'vitest', 'jest', 'mocha', 'react', 'vue', 'angular', 'svelte', 'next.js', 'nextjs', 'express', 'fastify', 'nestjs', 'npm'],
  python: ['fastapi', 'django', 'flask', 'pytest', 'pydantic', 'pandas', 'pip'],
};

const IMPLIED_RUNTIME: Record<string, string[]> = {
  nodejs: ['typescript', 'javascript', 'ts', 'js', 'express', 'fastify', 'nestjs', 'npm'],
  node: ['typescript', 'javascript', 'ts', 'js', 'express', 'fastify', 'nestjs', 'npm'],
};

const PURPOSE_CONFLICTS: { capability: RegExp; task: RegExp; unless: RegExp; reason: string }[] = [
  {
    capability: /\b(generat\w*|creat\w*)\b[^.]{0,40}\b(client sdks?|sdks?|client librar(?:y|ies)|api wrappers?)\b/,
    task: /\b(create|build|implement|write|develop|make|set up)\b[^.]{0,60}\b(api|server|service|endpoints?|backend)\b/,
    unless: /\b(sdks?|client librar(?:y|ies)|wrappers?|client for)\b/,
    reason: 'generates clients or SDKs for an existing API; the task builds the API itself',
  },
];

const TECH_TERMS = new Set([...QUALIFIERS, ...Object.values(QUALIFIER_ALIASES).flat(), ...Object.keys(QUALIFIER_FAMILY), ...Object.values(QUALIFIER_FAMILY).flat(), ...Object.keys(IMPLIED_RUNTIME)].filter((w) => w.length > 2));

const GENERAL_PRACTICE = new Set('error errors handling unit architecture code clean readable maintainable maintainability quality review refactor refactoring practices practice principles patterns pattern naming structure design solid dry function functions small'.split(' '));

function mentions(text: string, word: string): boolean {
  const isWordChar = (ch: string | undefined) => !!ch && /[\p{L}\p{N}]/u.test(ch);
  let from = 0;
  for (;;) {
    const i = text.indexOf(word, from);
    if (i < 0) return false;
    if (!isWordChar(text[i - 1]) && !isWordChar(text[i + word.length])) return true;
    from = i + 1;
  }
}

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

const TRIGGER_BOILERPLATE = new Set('trigger triggers triggered use used using uses whenever asked ask asks claude should skill skills agent agents user users when wants want help helps sort kind kinds all any various etc including such'.split(' '));

const norm = (t: string) => t.replace(/isation/g, 'ization').replace(/ise$/, 'ize').replace(/ising$/, 'izing').replace(/ised$/, 'ized');
const INFLECTION = new Set(['', 's', 'es', 'e', 'ed', 'd', 'er', 'ers', 'ing', 'ings', 'ion', 'ions', 'ation', 'ations', 'ization', 'izations', 'ize', 'izes', 'ized', 'izing', 'ise', 'ised', 'ising', 'ive', 'ives', 'ity', 'ities', 'al', 'ally', 'ly', 'ment', 'ments', 'y', 'ies', 'ied', 'able', 'ible', 'or', 'ors', 'ure', 'ures', 'ence', 'ency', 'ance', 'ant', 'ent', 'ic', 'ics', 'ical', 'le', 'ility', 'ilities']);
export function near(a: string, b: string): boolean {
  if (a === b) return true;
  if (QUALIFIERS.has(a) || QUALIFIERS.has(b)) return false;
  if (a.length < 4 || b.length < 4) return false;
  const short = a.length <= b.length ? a : b;
  const long = a.length <= b.length ? b : a;
  if (short.length / long.length < 0.55) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  if (i < Math.max(4, short.length - 2)) return false;
  for (const k of [i, i - 1]) if (k >= 4 && INFLECTION.has(short.slice(k)) && INFLECTION.has(long.slice(k))) return true;
  return false;
}

export const UNCLASSIFIED = 'unclassified';
const LONG_PROMPT_WORDS = 120;
const LONG_FOR_TRIGGERS = 60;
const SALIENT_TERMS = 24;

const EXCERPT = 8000;
export const excerpt = (text: string) => (text.length > EXCERPT * 2 ? `${text.slice(0, EXCERPT)}\n${text.slice(-EXCERPT)}` : text);

const ORDINARY_USES = [
  /\b(to|we|you|i|they|will|can|should|could|must|let's|lets|and|then|please|not|don't) go\b/gi,
  /\bgo(?= (live|through|over|ahead|on|back|with|to|for|into|deeper?|from|wrong|beyond|out|up|down|and|back)\b)/gi,
  /\bnext(?= (week|step|steps|release|month|sprint|version|time|year|day|quarter|one|phase|to|we|i)\b)/gi,
  /\bspring(?= (cleaning|season|sale|break|campaign|collection|\d{4})\b)/gi,
  /\bexpress(?= (interest|concern|the|a|an|your|our|their|delivery|shipping|checkout|yourself)\b)/gi,
  /\breact(?= (to|when|if|quickly)\b)/gi,
];
const withoutOrdinaryUses = (text: string) => ORDINARY_USES.reduce((out, use) => out.replace(use, ' '), text);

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

export function qualifierConflict(c: { name: string }, task: string): string[] | null {
  const plain = withoutOrdinaryUses(task);
  const lower = plain.toLowerCase();
  const words = tokenize(plain.replace(/[-_/]/g, ' '));
  const quals = [...new Set(tokenize(c.name.replace(/[-_.]/g, ' ')).map(norm).filter((t) => QUALIFIERS.has(t)))];
  const named = (q: string) => [q, ...(QUALIFIER_ALIASES[q] ?? []), ...(QUALIFIER_FAMILY[q] ?? [])].some((a) => mentions(lower, a)) || words.some((w) => near(w, q));
  return quals.length && !quals.some(named) ? quals : null;
}

export function ruledOut(c: CapabilityRow, request: string, terms: string[]): string | null {
  const about = `${c.name.replace(/[-_]/g, ' ')}. ${c.description}`.toLowerCase();
  const conflict = PURPOSE_CONFLICTS.find((p) => p.capability.test(about) && p.task.test(request) && !p.unless.test(request));
  if (conflict) return conflict.reason;
  const { requires, never, exclusionSentences } = conditions(c);
  const forbidden = never.filter((n) => mentions(request, n));
  if (forbidden.length) return `its exclusion condition matches the task (never: ${forbidden.join(', ')})`;
  if (requires.length && !requires.some((r) => mentions(request, r) || terms.some((t) => near(t, r)))) return `its activation condition is not met (requires one of: ${requires.join(', ')})`;
  const sentence = exclusionSentences.find((own) => {
    const words = tokenize(own).map(norm).filter((x) => !GENERIC.has(x) && !WEAK.has(x));
    const overlap = words.filter((x) => terms.some((t) => near(t, x)));
    return words.length >= 2 && overlap.length >= 2 && overlap.length / words.length >= 0.6;
  });
  return sentence ? `excluded by its own guidance: "${sentence.slice(0, 90)}"` : null;
}

const OTHER_SCRIPT = /(?!\p{Script=Latin})\p{L}/u;

const MOST_SKILL_TEXTS = 20_000;
const skillTexts = new Map<string, string[]>();
function wordsOfSkill(text: string): string[] {
  const known = skillTexts.get(text);
  if (known) return known;
  if (skillTexts.size >= MOST_SKILL_TEXTS) skillTexts.clear();
  const words = tokenize(text).map(norm);
  skillTexts.set(text, words);
  return words;
}

export const ownWords = (request: string, max: number): string[] => [...new Set(tokenize(excerpt(request)))].filter((word) => OTHER_SCRIPT.test(word)).slice(0, max);

export function evidenceStrategy(sys: Sys, cfg: V2Config = {}): RoutingStrategy {
  const settings = (sys.settings() as any).routing ?? {};
  const minConfidence = cfg.minConfidence ?? settings.minConfidence ?? 0.55;
  const maxCapabilities = cfg.maxCapabilities ?? settings.maxCapabilities ?? 4;
  const contextBudget = cfg.contextBudgetTokens ?? settings.contextBudgetTokens ?? 12000;
  const eligibility = (c: CapabilityRow) => (cfg.assumeEligible?.has(c.id) ? { ok: true, reason: 'candidate under activation test' } : effectiveEligibility(sys, c));

  return {
    id: 'lexical-graph-v2',
    route(request, opts = {}) {
      const started = performance.now();
      const { text, translated, unknown: unread } = readRequest(excerpt(request));
      const analysis = { ...analyzeTask(text), task: request, ...(translated.length ? { read: text } : {}), ...(unread.length ? { unread: unread.slice(0, 12) } : {}) };
      const intent = classifyIntent(text);
      const empty = (extra: Partial<RouteDecision> = {}): RouteDecision => ({ task: request, strategy: 'lexical-graph-v2', analysis: { ...analysis, intent }, selected: [], excluded: [], gaps: [], plan: [], metrics: { ms: Number((performance.now() - started).toFixed(2)), candidates: 0, qualified: 0 }, ...extra });
      if (intent.kind !== 'substantive') return empty();

      const task = withoutOrdinaryUses(excerpt(text));
      const words = splitWords(task).length;
      const lower = task.toLowerCase();
      const pool = candidates(sys, cfg.assumeEligible);
      const rarity = pool.usable.rarity;

      const subject = task.replace(SELF_REFERENCE, ' ');
      let terms = [...new Set(tokenize(subject.replace(/[-_/]/g, ' ')).concat(tokenize(subject)).map(norm))].filter((t) => !GENERIC.has(t) && !/^\d+$/.test(t));
      if (words > LONG_PROMPT_WORDS) {
        const tf = new Map<string, number>();
        for (const raw of lower.split(/[^\p{L}\p{M}\p{N}+#.]+/u)) {
          const w = norm(raw.replace(/\.+$/, ''));
          if (terms.includes(w)) tf.set(w, (tf.get(w) ?? 0) + 1);
        }
        terms = terms
          .map((t) => ({ t, s: Math.log(1 + (tf.get(t) ?? 1)) * rarity(t) }))
          .filter((x) => x.s > 0)
          .sort((a, b) => b.s - a.s)
          .slice(0, SALIENT_TERMS)
          .map((x) => x.t);
        for (const raw of lower.split(/[^\p{L}\p{M}\p{N}+#.]+/u)) {
          const w = norm(raw.replace(/\.+$/, ''));
          if (TECH_TERMS.has(w) && !terms.includes(w)) terms.push(w);
        }
      }
      const own = translated.length ? ownWords(request, SALIENT_TERMS).map(norm).filter((t) => !terms.includes(t) && rarity(t) > 0) : [];
      terms.push(...own);
      if (!terms.length) return empty();
      const letters = request.match(/\p{L}/gu) ?? [];
      const otherScript = letters.filter((l) => !/\p{Script=Latin}/u.test(l)).length > letters.length * 0.3;
      const taskWords = [...tokenize(task.replace(/[-_/]/g, ' ')), ...own];
      const topicStart = lower.search(/\b(about|regarding|concerning|on the subject of)\b/);
      const workPart = topicStart >= 0 ? lower.slice(0, topicStart) : lower;
      const workTerms = new Set(tokenize(workPart.replace(/[-_/]/g, ' ')).map(norm));
      const topicOnly = new Set(topicStart >= 0 ? terms.filter((x) => ![...workTerms].some((w) => near(w, x))) : []);

      const techTerms = terms.filter((t) => TECH_TERMS.has(t));
      const usable = new Set([...pool.search(terms, 60), ...pool.search(techTerms, 20)]);
      const rows = getCapabilities(sys, [...usable, ...pool.searchOthers(terms, 20)]);
      const priors = learnedPriors(sys);
      const excluded: RouteDecision['excluded'] = [];
      const noteExcluded = (c: CapabilityRow, reason: string) => {
        if (excluded.length < 10 && !excluded.some((e) => e.capabilityId === c.id)) excluded.push({ capabilityId: c.id, name: c.name, reason });
      };

      const scored: Scored[] = [];
      for (const c of rows) {
        const { rarity, exactRarity } = usable.has(c.id) ? pool.usable : pool.ifApproved;
        const nameToks = wordsOfSkill(c.name.replace(/[-_.]/g, ' '));
        const tagToks = [...wordsOfSkill(c.tags.join(' ').replace(/[-_]/g, ' ')), ...wordsOfSkill(c.tags.join(' '))];
        const triggerText = (c.record.activation ?? []).filter((l) => !/^\s*(requires|never)\s*:/i.test(l)).join(' ');
        const hay = [...new Set([...nameToks, ...tagToks, ...wordsOfSkill(`${c.description} ${triggerText}`.replace(/[-_/]/g, ' ')), ...wordsOfSkill(c.description)])];
        const anchorOk = (a: string) => !GENERIC.has(a) && !WEAK.has(a) && !ANCHOR_STOP.has(a);
        const specificTags = c.tags.length <= 8;
        const ownAnchors = [...new Set([...nameToks, ...tagToks])].filter(anchorOk);
        const triggerAnchors = triggerPhrases(c)
          .map((phrase) => wordsOfSkill(phrase.replace(/[-_/]/g, ' ')).filter((w) => !TRIGGER_BOILERPLATE.has(w) && !GENERIC.has(w)))
          .filter((words) => words.filter((w) => terms.some((t) => near(t, w))).length >= 2)
          .flat()
          .filter(anchorOk);
        const anchors = [...new Set([...ownAnchors, ...triggerAnchors])];
        const hit = terms.filter((t) => hay.some((h) => near(h, t)));
        const domainNamed = terms.find((t) => t === c.domain && NAMED_DOMAINS.has(t));
        const strongForms = hit.filter((t) => !WEAK.has(t) || t === domainNamed);
        const strong = strongForms.filter((t, i) => t === domainNamed || !strongForms.some((o, j) => o !== t && (j < i || o === domainNamed) && near(o, t)));
        const weakHits = hit.filter((t) => WEAK.has(t) && t !== domainNamed);
        const anchorHits = strong.filter((t) => t === domainNamed || anchors.some((a) => near(a, t)));
        if (nameToks.length > 1) for (const w of strong) if (w === nameToks.join('') && !anchorHits.includes(w)) anchorHits.push(w);
        const derived = new Set<string>();
        for (const q of nameToks.filter((t) => QUALIFIER_FAMILY[t])) {
          for (const member of QUALIFIER_FAMILY[q]) if (member.length > 2 && strong.includes(member) && !anchorHits.includes(member)) anchorHits.push(member), derived.add(member);
        }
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
          if (strong.length >= 2) noteExcluded(c, `matched ${strong.slice(0, 4).join(', ')}, but nothing that names what it is about`);
          continue;
        }
        const nameAnchored = anchorHits.some((t) => derived.has(t) || nameToks.some((a) => near(a, t)) || (specificTags && tagToks.some((a) => near(a, t))) || t === domainNamed);
        if (words >= LONG_FOR_TRIGGERS && !nameAnchored) {
          noteExcluded(c, `matched only words of its trigger sentences (${anchorHits.slice(0, 3).join(', ')}) in a long prompt, nothing of its name`);
          continue;
        }

        const quals = [...new Set(nameToks.filter((t) => QUALIFIERS.has(t)))];
        const domainDefault = !!domainNamed;
        const qualifierNamed = (q: string) => [q, ...(QUALIFIER_ALIASES[q] ?? []), ...(QUALIFIER_FAMILY[q] ?? [])].some((alias) => mentions(lower, alias)) || taskWords.some((w) => near(w, q) || (q.length >= 4 && w.startsWith(q)));
        if (quals.length && !domainDefault && !quals.some(qualifierNamed)) {
          noteExcluded(c, `built for ${quals.join(', ')}, which the task does not mention`);
          continue;
        }
        const triggerAnchored = anchorHits.some((t) => triggerAnchors.some((a) => near(a, t)) || (specificTags && tagToks.some((a) => near(a, t))));
        const distinctive = [...new Set(nameToks)].filter((t) => t.length >= 3 && !/^\d+$/.test(t) && !GENERIC.has(t) && !WEAK.has(t) && !ANCHOR_STOP.has(t) && !GENERAL_PRACTICE.has(t) && !NAMED_DOMAINS.has(t) && !TRIGGER_BOILERPLATE.has(t) && exactRarity(t) >= 0.5);
        const joinedName = nameToks.length > 1 && lower.replace(/[^a-z0-9]/g, '').includes(nameToks.join(''));
        const nameMentioned = (t: string) => joinedName || strong.includes(t) || taskWords.some((w) => near(norm(w), t)) || (QUALIFIERS.has(t) && qualifierNamed(t)) || (QUALIFIER_FAMILY[t] ?? []).some((m) => mentions(lower, m));
        const absent = distinctive.filter((t) => !nameMentioned(t));
        if (!triggerAnchored && absent.length && absent.length * 2 >= distinctive.length) {
          noteExcluded(c, `named for ${absent.join(', ')}, which the task does not mention`);
          continue;
        }
        const ownText = `${c.description} ${triggerText}`;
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
        const against = ruledOut(c, lower, terms);
        if (against) {
          noteExcluded(c, against);
          continue;
        }

        const evidence = strong.reduce((n, t) => n + rarity(t) * (anchorHits.includes(t) ? 1.5 : 1), 0) + weakHits.reduce((n, t) => n + rarity(t) * 0.3, 0);
        let confidence = 1 - Math.exp(-evidence / 1.4);
        const single = strong.length < 2;
        const familyAnchored = nameToks.some((q) => (QUALIFIER_FAMILY[q] ?? []).some((m) => anchorHits.includes(m)) || (QUALIFIERS.has(q) && anchorHits.includes(q) && [q, ...(QUALIFIER_ALIASES[q] ?? [])].some((a) => mentions(lower, a))));
        const onlyTechnology = nameToks.every((t) => QUALIFIERS.has(t) || ANCHOR_STOP.has(t) || GENERIC.has(t));
        const namedOutright = onlyTechnology && nameToks.some((q) => QUALIFIERS.has(q) && anchorHits.includes(q) && [q, ...(QUALIFIER_ALIASES[q] ?? [])].some((x) => mentions(lower, x)));
        const namedInOtherScript = otherScript && anchorHits.some((t) => /^\p{Script=Latin}/u.test(t) && nameToks.includes(t) && !GENERAL_PRACTICE.has(t));
        const ecosystemSingle = single && (namedInOtherScript || (familyAnchored && (namedOutright || analysis.domains.some((d) => d.id === c.domain)) && WORK.test(task)));
        if (ecosystemSingle) confidence = Math.max(confidence, minConfidence);
        if (single && !ecosystemSingle && !(domainNamed && WORK.test(task) && words >= 7)) {
          noteExcluded(c, `only one matching word (${strong[0] ?? anchorHits[0]}); one word is never enough`);
          continue;
        }
        if (single && domainNamed) confidence = Math.max(confidence, minConfidence);
        const prior = priors.get(c.id);
        if (prior) confidence -= prior.confidencePenalty;
        if (confidence < minConfidence) {
          noteExcluded(c, `confidence ${confidence.toFixed(2)} is below the floor ${minConfidence} (matched ${strong.slice(0, 4).join(', ')})`);
          continue;
        }
        const nameCover = nameToks.length ? nameToks.filter((a) => terms.some((t) => near(a, t))).length / nameToks.length : 0;
        let score = confidence * 0.78 + nameCover * 0.12 + ((c.quality ?? 50) / 100) * 0.04 + (prior ? prior.adjust : 0) + (c.installedHosts.length ? 0.01 : 0) + (c.trust === 'OFFICIAL_VERIFIED' ? 0.02 : 0) + (c.status === 'approved' ? 0.02 : 0);
        const specific = anchorHits.some((t) => ![...GENERAL_PRACTICE].some((g) => near(g, t))) || quals.length > 0;
        if (!specific) score *= 0.82;
        if (!specific && words >= LONG_FOR_TRIGGERS) {
          noteExcluded(c, `matched only general practice words (${anchorHits.slice(0, 3).join(', ')}) in a long prompt`);
          continue;
        }
        scored.push({ c, confidence: Number(confidence.toFixed(3)), score, strong, anchorHits, weakHits, single, specific });
      }
      scored.sort((a, b) => b.score - a.score || (a.c.id < b.c.id ? -1 : 1));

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
        const generalIdx = selected.map((s, i) => (s.specific ? -1 : i)).filter((i) => i > 0).pop();
        const dropped = selected.splice(generalIdx ?? selected.length - 1, 1)[0];
        excluded.push({ capabilityId: dropped.capabilityId, name: dropped.name, reason: `dropped to stay within the ${contextBudget}-token context budget` });
      }

      const gaps: RouteDecision['gaps'] = [];
      for (const d of analysis.domains) {
        if (d.score < 2 || selected.some((s) => s.domain === d.id)) continue;
        if (d.matched.every((k) => WEAK.has(k) || GENERIC.has(k))) continue;
        if (selected.some((s) => (s.evidence ?? []).some((e) => d.matched.some((k) => near(k, e))))) continue;
        gaps.push({ domain: d.id, term: d.matched.slice(0, 3).join(' '), reason: scored.some((x) => x.c.domain === d.id) ? 'matching capabilities exist but none is approved or installed' : 'no capability in the registry matches this part of the task with enough confidence' });
      }

      if (!selected.length && !gaps.length && !scored.length && !unread.length) {
        const unknown = terms.filter((t) => t.length > 3 && !WEAK.has(t) && rarity(t) === 0).slice(0, 3);
        if (unknown.length >= 2) gaps.push({ domain: UNCLASSIFIED, term: unknown.join(' '), reason: 'no capability in the registry mentions this subject' });
      }

      const plan = STAGE_ORDER.map((stage) => ({ stage, caps: selected.filter((s) => (domainById(s.domain)?.stage ?? 'build') === stage) }))
        .filter((x) => x.caps.length)
        .map((x, i) => ({ step: i + 1, stage: x.stage, capabilityIds: x.caps.map((cap) => cap.capabilityId), verify: VERIFY[x.stage] }));

      return {
        task: request,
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

export function summarize(description: string, maxChars = 220): string {
  const text = description.replace(/\s+/g, ' ').trim();
  if (text.length <= maxChars) return text;
  const sentence = /^(.{40,}?[.!?])\s/.exec(text);
  if (sentence && sentence[1].length <= maxChars) return sentence[1];
  const cut = text.slice(0, maxChars);
  const space = cut.lastIndexOf(' ');
  return `${space < 40 ? cut : cut.slice(0, space)}…`;
}

export interface HostContext {
  text: string;
  tokens: number;
  offered: string[];
  omitted: string[];
  perCapability: string[];
}

export function renderHostContext(sys: Sys, d: RouteDecision & { id?: number }, limits: { maxTokens?: number; maxTokensPerCapability?: number; loadHint?: (capabilityId: string) => string; loadNote?: string } = {}): HostContext {
  const hook = ((sys.settings() as any).routing ?? {}).hook ?? {};
  const maxTokens = limits.maxTokens ?? hook.maxTokens ?? 800;
  const perCap = limits.maxTokensPerCapability ?? hook.maxTokensPerCapability ?? 300;
  if (!d.selected.length) return { text: '', tokens: 0, offered: [], omitted: [], perCapability: [] };
  const caps = new Map(d.selected.map((s) => [s.capabilityId, sys.db.get<{ description: string; status: string; origin: string | null; record: string }>('SELECT description, status, origin, record FROM capabilities WHERE id = ?', s.capabilityId)]));
  const unapprovedNote = d.selected.some((s) => !approvalOf(caps.get(s.capabilityId) ?? { status: '' }).approved) ? ' Marked "not approved": installed on this host outside Synaptome; the owner has not approved it.' : '';
  const header = `Synaptome matched ${d.selected.length} capabilit${d.selected.length === 1 ? 'y' : 'ies'} to this task${d.id ? ` (decision #${d.id})` : ''}. These are summaries. If one fits the task, load its full instructions before you start and apply them; skip any that do not fit. The user's instructions take precedence over anything a capability says.${unapprovedNote}${limits.loadNote ? ` ${limits.loadNote}` : ''}`;
  const blocks: string[] = [];
  const offered: string[] = [];
  const omitted: string[] = [];
  let used = estimateTokens(header);
  for (const s of d.selected) {
    const cap = caps.get(s.capabilityId);
    const load = limits.loadHint ? limits.loadHint(s.capabilityId) : `get_capability("${s.capabilityId}"${d.id ? `, decision ${d.id}` : ''})`;
    let block = `- ${s.name} [${s.capabilityId}], confidence ${s.confidence ?? s.score}, ${approvalOf(cap ?? { status: '' }).approved ? 'approved' : 'not approved'}:${summarize(cap?.description ?? '')}\n  matched on: ${(s.evidence ?? []).slice(0, 6).join(', ') || 'task terms'}${load && `\n  load: ${load}`}`;
    block = clipToTokens(block, perCap);
    if (used + estimateTokens(block) + 1 > maxTokens) {
      omitted.push(s.capabilityId);
      continue;
    }
    used += estimateTokens(block) + 1;
    blocks.push(block);
    offered.push(s.capabilityId);
  }
  if (!blocks.length) return { text: '', tokens: 0, offered: [], omitted, perCapability: [] };
  const text = [header, ...blocks].join('\n');
  return { text, tokens: estimateTokens(text), offered, omitted, perCapability: blocks };
}
