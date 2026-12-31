import fs from 'node:fs';
import path from 'node:path';
import { home, host } from './ask.js';

const TELLS_HOW = /\b(?:must|never|not|don't|cannot|can't|only|avoid|instead|always|if|when|unless|until|before|after|errors?|fail(?:s|ed)?|default\w*|max\w*|min\w*|limit\w*|exceeds?|truncated|required?s?|optional\w*|absolute|relative|formats?|returns?|returned|supports?|parameters?|important|warning|use)\b|\d|`[^`]+`/i;
const ORDERS = /\b(?:should|whenever|otherwise|ensure|keep|prefer)\b/i;
const POINTS_BACK = /^(?:if (?:they|it|this|that|these|those)|they|it|this|that|these|those|otherwise|in (?:this|that|these|those))\b/i;
const DANGER = /\b(?:delet\w*|remov\w*|overwrit\w*|eras\w*|pay\w*|paid|charg\w*|purchas\w*|send\w*|sent|publish\w*|irreversib\w*|permanent\w*|destructive|danger\w*|cannot be undone)\b/i;
const MUST = /\b(?:must|never|not|don't|cannot|can't|only|required)\b/i;
const FORBIDS = /\b(?:never|not|don't|cannot|can't|avoid)\b/i;
const EXAMPLE = /^(?:for (?:example|instance)\b|examples?\b|e\.?g\.?)/i;
const LABEL = /^[*`"]*[\w.-]+[*`"]*: /;
const EXAMPLE_BLOCK = /[ \t]*<([\w-]*example[\w-]*)>[^]*?<\/\1>\n?/gi;
const EXAMPLE_IN_BRACKETS = / ?\((?:e\.?g\.?|for example|such as)[^()]*(?:\([^()]*\)[^()]*)*\)/gi;
const SENTENCES = /(?<=[.!?])\s+(?=[A-Z])/;
const SAME = 0.8;
const FEWEST_WORDS = 4;
const STARTS_AS_RARE = new Set(['task', 'todowrite', 'webfetch', 'websearch', 'skill']);
const HELPERS = ['task', 'todowrite'];
const SESSIONS_REMEMBERED = 20;
const REMEMBERED_IN = path.join(home, 'cache', `tools-${host}.json`);

const wordsOf = (sentence) => new Set(sentence.toLowerCase().match(/[\w'/<>&-]+/g) ?? []);
const isEnglish = (text) => (text.match(/[^\p{ASCII}\p{P}\p{S}]/gu) ?? []).length < text.length / 50;

function repeats(sentence, said) {
  const words = wordsOf(sentence);
  const same = (other) => FORBIDS.test(sentence) === other.forbids && [...words].filter((word) => other.words.has(word)).length >= words.size * SAME;
  const known = words.size >= FEWEST_WORDS && said.some(same);
  said.push({ words, forbids: FORBIDS.test(sentence) });
  return known;
}

export function shortText(text, rarelyUsed = false, isInstruction = false) {
  if (!isEnglish(text)) return text;
  const needed = rarelyUsed ? MUST : TELLS_HOW;
  const lines = text.replaceAll('\r\n', '\n').replace(EXAMPLE_BLOCK, '').replace(EXAMPLE_IN_BRACKETS, '').split('\n');
  const kept = [];
  const said = [];
  let headings = [];
  let example = Infinity;
  let fenced = false;
  const keep = (line) => {
    kept.push(...headings.map((heading) => heading.line), line);
    headings = [];
  };
  for (const line of lines) {
    if (!line.trim()) continue;
    const [, space, mark, body] = /^(\s*)((?:[-*]|\d+[.)]|#{1,6})\s+)?(.*?)\s*$/.exec(line);
    const isHeading = mark?.startsWith('#');
    const depth = isHeading ? mark.trim().length - 10 : space.length;
    if (fenced || body.startsWith('```')) {
      if (body.startsWith('```')) fenced = !fenced;
      if (example === Infinity && !rarelyUsed) keep(line);
      continue;
    }
    if (depth <= example) example = Infinity;
    if (example !== Infinity) continue;
    if (EXAMPLE.test(body)) {
      example = isHeading ? depth : space.length;
      continue;
    }
    if (isHeading || (kept.length && body.endsWith(':'))) {
      headings = [...headings.filter((heading) => heading.depth < depth), { depth, line: space + (mark ?? '') + body }];
      continue;
    }
    const parts = body.split(SENTENCES);
    const stays = parts.map((sentence, i) => {
      const opens = i === 0 && (!kept.length || LABEL.test(body));
      return opens || (!EXAMPLE.test(sentence) && (needed.test(sentence) || DANGER.test(sentence) || (isInstruction && ORDERS.test(sentence))) && !repeats(sentence, said));
    });
    if (isInstruction) for (let i = parts.length - 1; i > 0; i--) stays[i - 1] ||= stays[i] && POINTS_BACK.test(parts[i]);
    const sentences = parts.filter((_, i) => stays[i]);
    if (sentences.length) keep(space + (mark ?? '') + sentences.join(' '));
  }
  const short = kept.join('\n');
  return short && short.length < text.length ? short : text;
}

function remembered() {
  try {
    const sessions = JSON.parse(fs.readFileSync(REMEMBERED_IN, 'utf8'));
    return Array.isArray(sessions) ? sessions.filter((session) => typeof session?.id === 'string' && Array.isArray(session.tools)) : [];
  } catch {
    return [];
  }
}

const before = remembered();
const used = new Set(before.flatMap((session) => session.tools));
const knowsAll = before.length >= SESSIONS_REMEMBERED;
const noted = new Set();

export const toolText = (tool, text) =>
  (typeof text !== 'string' || process.env.SYNAPTOME_TOOL_TEXT === 'whole' ? text : shortText(text, !used.has(tool) && (knowsAll || STARTS_AS_RARE.has(tool))));

export function leaveUnused(config) {
  if (process.env.SYNAPTOME_TOOLS !== 'used') return;
  const agents = Object.values(config.agent ?? {}).filter(Boolean);
  const ruled = new Set([config, ...agents].flatMap((one) => [one.tools, one.permission]).flatMap((rules) => (rules && typeof rules === 'object' ? Object.keys(rules) : [])));
  const startsOthers = agents.some((agent) => agent.mode !== 'primary') || Object.values(config.command ?? {}).some((command) => command?.subtask || command?.agent);
  const unused = HELPERS.filter((tool) => !used.has(tool) && !ruled.has(tool) && !(tool === 'task' && startsOthers));
  if (!unused.length) return;
  const own = typeof config.permission === 'string' ? { '*': config.permission } : config.permission;
  config.permission = { ...own, ...Object.fromEntries(unused.map((tool) => [tool, 'deny'])) };
}

export function toolUsed(id, tool) {
  const note = JSON.stringify([id, tool]);
  if (noted.has(note)) return;
  noted.add(note);
  const sessions = remembered();
  let session = sessions.find((one) => one.id === id);
  if (session?.tools.includes(tool)) return;
  if (!session) sessions.push(session = { id, tools: [] });
  session.tools.push(tool);
  sessions.splice(0, sessions.length - SESSIONS_REMEMBERED);
  try {
    fs.mkdirSync(path.dirname(REMEMBERED_IN), { recursive: true });
    fs.writeFileSync(REMEMBERED_IN, JSON.stringify(sessions));
  } catch {
  }
}
