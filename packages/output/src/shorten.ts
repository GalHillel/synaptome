import { commits, diff, oneLiners } from './git';
import { dataIn, shortList } from './json';
import { ownFrames, plain, sameLines } from './lines';
import { rareLines } from './rare';
import { hits, pathsByFolder } from './search';

export interface Output { command: string; text: string; exit: number | null }
export interface Shorter { text: string; removed: number }

const SHORTEST = 240;
const LEAST_LINES = 30;
const LEAST_SAVED = 400;
const SHOWS_FILES = /^(?:cat|[bz]cat|head|tail|tac|nl|bat|type|jq|yq|more|less|xxd|od|hexdump|strings|sed|g?awk|sort|cut|column|paste|diff|comm|get-content|gc)$/i;
const THROUGH_ANOTHER = /\b(?:exec|xargs|ssh|sh\s+-c|bash\s+-l?c)\b.*\b(?:cat|sed|awk|head|tail)\b/;
const FOR_PROGRAMS = /\s(?:--porcelain|--json|--format[= ]json|-z|--null|-print0|--stat|--word-diff|--raw|(?:-o|--output)[= ]?(?:json|yaml))\b/;
const IS_DIFF = /^@@ -\d/m;
const OF_A_FILE = /^git\s+(?:-\S+\s+)*show\s+\S*:\S/;
const SEARCHES = /\b(?:[ef]?grep|rg|ag|ack|findstr|select-string|sls)\b/i;
const OURS = /\boutput [0-9a-f]{16}\b/;
const ONLY_FOLDER = /^cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*&&\s*/;
const BEFORE_PROGRAM = /^(?:\w+=\S*\s+|sudo\s+)*/;

const programOf = (command: string) => /^\S+/.exec(command.trim().replace(BEFORE_PROGRAM, ''))?.[0].replace(/^.*[\\/]|\.exe$/gi, '') ?? '';
const showsFiles = (command: string) => command.split(/&&|\|\||[;\n]/).some((part) => SHOWS_FILES.test(programOf(part))) || THROUGH_ANOTHER.test(command) || /\|\s*[jy]q\b/.test(command);

export function shorten({ command, text, exit }: Output): Shorter | null {
  const asked = command.trim().replace(ONLY_FOLDER, '');
  const program = programOf(asked);
  if (text.length <= SHORTEST || text.includes('\0') || showsFiles(asked) || FOR_PROGRAMS.test(` ${asked}`) || OF_A_FILE.test(asked) || OURS.test(asked)) return null;
  const data = dataIn(text);
  const clean = plain(text).replace(/\n+$/, '');
  const lines = clean.split('\n');
  const folded = IS_DIFF.test(clean) ? lines : pathsByFolder(sameLines(lines));
  const whole = { text: folded.join('\n'), removed: 0 };
  const rest = () => bySort(asked, program, clean, lines) ?? (sourceIn(asked, program, clean) || folded.length < LEAST_LINES ? whole : ofLines(folded));
  const best = data === undefined ? (exit === null ? whole : rest()) : exit === null ? null : shortList(data);
  return best && text.length - best.text.length >= LEAST_SAVED ? best : null;
}

const sourceIn = (asked: string, program: string, text: string) => program === 'git' || SEARCHES.test(asked) || IS_DIFF.test(text);

function bySort(asked: string, program: string, text: string, lines: string[]): Shorter | null {
  if (IS_DIFF.test(text)) return diff(lines);
  if (SEARCHES.test(asked)) return hits(lines);
  return program === 'git' && /\blog\b/.test(asked) ? (commits(text) ?? oneLiners(lines)) : null;
}

function ofLines(lines: string[]): Shorter {
  const framed = ownFrames(lines);
  const { lines: kept, removed } = rareLines(framed);
  return { text: kept.join('\n'), removed: removed + lines.length - framed.length };
}
