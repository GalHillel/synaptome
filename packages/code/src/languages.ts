import path from 'node:path';
import type { Marks } from './mask';

export interface Rule { kind: string; pattern: () => RegExp; member?: boolean; withBody?: boolean }
export interface Language {
  marks: Marks;
  ends: 'braces' | 'block' | 'indent' | 'word' | 'semicolon';
  rules: Rule[];
  above: RegExp;
  hidden?: RegExp;
  shown?: RegExp;
}

const C_MARKS: Marks = { line: ['//'], block: [['/*', '*/']], quotes: ['"'], long: [], char: true };
const JS_MARKS: Marks = { line: ['//'], block: [['/*', '*/']], quotes: ['"', "'"], long: [], template: true, regex: true };
const NAME = '[\\p{L}_$][\\p{L}\\p{N}_$]*';
const rule = (kind: string, pattern: string, member = false): Rule => {
  let made: RegExp | undefined;
  return { kind, pattern: () => (made ??= new RegExp(pattern.replaceAll('NAME', `(${NAME})`), 'u')), member };
};
const NOT_A_CALL = '(?!(?:if|for|while|switch|catch|return|function|new|else|do|with|throw|await|typeof|using|lock|foreach|when|super|this|sizeof|assert|match|loop|unsafe|guard|defer|yield|case|import|from|export|constructor\\b\\s*;)\\b)';

const javascript: Language = {
  marks: JS_MARKS, ends: 'braces', above: /^\s*(?:@[\w.]+|\/\*\*|\*|\/\/)/, shown: /^\s*export\b/,
  rules: [
    rule('class', '^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:abstract\\s+)?class\\s+NAME'),
    rule('interface', '^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?interface\\s+NAME'),
    rule('enum', '^\\s*(?:export\\s+)?(?:declare\\s+)?(?:const\\s+)?enum\\s+NAME'),
    rule('type', '^\\s*(?:export\\s+)?(?:declare\\s+)?type\\s+NAME\\s*(?:<|=(?!=)|$)'),
    rule('namespace', '^\\s*(?:export\\s+)?(?:declare\\s+)?(?:namespace|module)\\s+NAME\\s*\\{'),
    rule('function', '^\\s*(?:export\\s+)?(?:default\\s+)?(?:declare\\s+)?(?:async\\s+)?function\\s*\\*?\\s*NAME'),
    rule('constant', '^(?:export\\s+)?(?:declare\\s+)?(?:const|let|var)\\s+NAME'),
    rule('method', `^\\s+(?:(?:public|private|protected|static|override|readonly|abstract|async|get|set|accessor)\\s+)*\\*?\\s*${NOT_A_CALL.replace('|catch', '')}(#?${NAME}|"[^"]*")\\s*(?:<[^(]*>?)?\\(`, true),
    rule('method', '^\\s+(?:(?:public|private|protected|static|override|readonly)\\s+)*(#?NAME)\\s*=\\s*(?:async\\s*)?(?:\\([^)]*\\)|NAME)\\s*(?::[^=]+)?=>'.replace('(#?NAME)', `(#?${NAME})`), true),
  ],
};
const curly = (rules: Rule[], more: Partial<Language> = {}): Language => ({ marks: C_MARKS, ends: 'braces', above: /^\s*(?:@\w|\[|#\[|\/\/\/|\/\*\*|\*|\/\/)/, rules, ...more });
const WORDS = (list: string) => `(?:(?:${list})\\s+)*`;
const JAVA = WORDS('public|private|protected|static|final|abstract|synchronized|native|default|sealed|non-sealed|strictfp');
const SHARP = WORDS('public|private|protected|internal|static|sealed|abstract|partial|async|virtual|override|readonly|unsafe|extern|new|ref|file|required');
const KOTLIN = WORDS('public|private|protected|internal|open|abstract|final|sealed|data|inline|value|inner|annotation|override|suspend|operator|infix|tailrec|external|const|lateinit|companion|expect|actual|enum');
const SWIFT = WORDS('public|private|fileprivate|internal|open|final|static|class|override|mutating|nonmutating|convenience|required|indirect|lazy|weak|@\\w+');
const PHP = WORDS('public|private|protected|static|final|abstract|readonly');
const TYPE = '[\\p{L}_$][\\p{L}\\p{N}_$.<>,?&*:\\[\\] ]*?';

export const LANGUAGES: Record<string, Language> = {
  javascript,
  python: {
    marks: { line: ['#'], block: [], quotes: ['"', "'"], long: ['"""', "'''"] }, ends: 'indent', above: /^\s*(?:@|#)/, hidden: /^_/,
    rules: [rule('class', '^\\s*class\\s+NAME'), rule('function', '^\\s*(?:async\\s+)?def\\s+NAME'), rule('constant', '^([\\p{Lu}_][\\p{Lu}\\p{N}_]*)\\s*(?::[^=]+)?=(?!=)')],
  },
  go: curly([
    rule('function', '^func\\s+NAME\\s*[(\\[]'), rule('method', '^func\\s*\\([^)]*\\)\\s*NAME'), rule('type', '^type\\s+NAME'), rule('constant', '^(?:const|var)\\s+NAME'),
  ], { marks: { ...C_MARKS, long: ['`'] }, hidden: /^\p{Ll}/u }),
  rust: curly([
    rule('function', '^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:default\\s+)?(?:const\\s+)?(?:async\\s+)?(?:unsafe\\s+)?(?:extern\\s+(?:"[^"]*"\\s+)?|extern\\s+)?fn\\s+NAME'),
    rule('type', '^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:struct|enum|union|trait|type|mod)\\s+NAME'), rule('implementation', '^\\s*(?:unsafe\\s+)?impl\\b(?:<[^{]*?>)?\\s*(?:[^{]*?\\bfor\\s+)?&?(?:mut\\s+)?NAME'),
    rule('macro', '^\\s*macro_rules!\\s*NAME'), rule('constant', '^\\s*(?:pub(?:\\([^)]*\\))?\\s+)?(?:const|static)\\s+(?:mut\\s+)?NAME\\s*:'),
  ], { shown: /^\s*(?:pub\b|impl\b|macro_rules)/ }),
  java: curly([
    rule('type', `^\\s*${JAVA}(?:class|interface|enum|record|@interface)\\s+NAME`),
    rule('method', `^\\s+${JAVA}(?:<[^(]*?>\\s*)?${NOT_A_CALL}${TYPE}\\s+${NOT_A_CALL}NAME\\s*\\(`, true), rule('method', `^\\s+(?:public|private|protected)\\s+NAME\\s*\\(`, true),
  ], { shown: /\bpublic\b/ }),
  csharp: curly([
    rule('type', `^\\s*${SHARP}(?:class|interface|enum|struct|record(?:\\s+(?:class|struct))?)\\s+NAME`), rule('namespace', '^\\s*namespace\\s+([\\p{L}\\p{N}_.]+)'),
    rule('method', `^\\s+${SHARP}${NOT_A_CALL}${TYPE}\\s+${NOT_A_CALL}NAME\\s*(?:<[^(]*>)?\\(`, true), rule('method', `^\\s+(?:public|private|protected|internal|static)\\s+NAME\\s*\\(`, true),
    rule('property', `^\\s+(?:public|protected|internal)\\s+${SHARP}${TYPE}\\s+NAME\\s*(?:\\{|=>)`, true),
  ], { shown: /\bpublic\b/ }),
  kotlin: curly([
    rule('type', `^\\s*${KOTLIN}(?:class|interface|object|typealias)\\s+NAME`), rule('function', `^\\s*${KOTLIN}fun\\s+(?:<[^>]*>\\s*)?(?:[\\p{L}\\p{N}_.<>?]+\\.)?NAME\\s*\\(`), rule('constant', `^${KOTLIN}(?:val|var)\\s+NAME`),
  ], { marks: { ...C_MARKS, long: ['"""'] } }),
  swift: curly([
    rule('type', `^\\s*${SWIFT}(?:class|struct|enum|protocol|extension|actor|typealias)\\s+NAME`), rule('function', `^\\s*${SWIFT}func\\s+NAME`), rule('method', `^\\s+${SWIFT}(init)[?!]?\\s*\\(`, true),
  ], { marks: { ...C_MARKS, char: false, long: ['"""'] } }),
  php: curly([
    rule('type', `^\\s*${PHP}(?:class|interface|trait|enum)\\s+NAME`), rule('function', `^\\s*${PHP}function\\s+&?NAME`), rule('constant', `^\\s*${PHP}const\\s+NAME\\s*=`),
  ], { marks: { line: ['//', '#'], block: [['/*', '*/']], quotes: ['"', "'"], long: [] } }),
  c: curly([
    rule('type', '^\\s*(?:typedef\\s+)?(?:template\\s*<[^{]*>\\s*)?(?:class|struct|union|enum(?:\\s+class)?)\\s+NAME\\s*(?:final\\s*)?(?:[:{]|$)'), rule('namespace', '^\\s*namespace\\s+NAME'),
    rule('macro', '^\\s*#\\s*define\\s+NAME'),
    rule('function', `^(?:template\\s*<.*>\\s*)?${NOT_A_CALL}${TYPE}[\\s*&]+(?:${NAME}::)*(~?${NAME})\\s*\\([^;]*$`), rule('method', `^\\s+${WORDS('virtual|static|inline|explicit|constexpr|friend')}${NOT_A_CALL}(?:${TYPE}[\\s*&]+)?(~?${NAME})\\s*\\([^;]*\\)[^;]*\\{`, true),
    { ...rule('method', `^(?:${NAME}::)+(~?${NAME})\\s*\\(`), withBody: true }, { ...rule('function', `^${NOT_A_CALL}NAME\\s*\\([^;]*$`), withBody: true },
  ]),
  ruby: {
    marks: { line: ['#'], block: [['\n=begin', '\n=end']], quotes: ['"', "'"], long: [] }, ends: 'word', above: /^\s*#/,
    rules: [rule('type', '^\\s*(?:class|module)\\s+(?:\\w+::)*NAME'), rule('function', '^\\s*def\\s+(?:self\\.)?([\\p{L}_][\\p{L}\\p{N}_]*[?!=]?|\\[\\]=?|[-+!~]@|[-+*/%<>=!~^&|]{1,3})'), rule('constant', '^\\s*([\\p{Lu}][\\p{Lu}\\p{N}_]+)\\s*=(?!=)')],
  },
  shell: {
    marks: { line: [' #', '\n#'], block: [], quotes: ['"', "'"], long: [] },
    ends: 'block',
    above: /^\s*#(?!!)/,
    rules: [rule('function', '^\\s*(?:function\\s+)?([\\w-]+)\\s*\\(\\)'), rule('function', '^\\s*function\\s+([\\w-]+)')],
  },
  sql: { marks: { line: ['--'], block: [['/*', '*/']], quotes: ["'"], long: ['$$'] }, ends: 'semicolon', above: /^\s*--/, rules: [{ kind: 'definition', pattern: () => /^\s*create\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+|unique\s+|materialized\s+|virtual\s+)*(?:table|view|index|function|procedure|trigger|type|sequence|schema)\s+(?:if\s+not\s+exists\s+)?["`[]?([\w.]+)/iu }] },
};

const ENDINGS: Record<string, string> = {
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', ts: 'javascript', mts: 'javascript', cts: 'javascript', tsx: 'javascript',
  py: 'python', pyi: 'python', go: 'go', rs: 'rust', java: 'java', cs: 'csharp', kt: 'kotlin', kts: 'kotlin', swift: 'swift', php: 'php', rb: 'ruby', rake: 'ruby',
  c: 'c', h: 'c', cc: 'c', cpp: 'c', cxx: 'c', hpp: 'c', hh: 'c', sh: 'shell', bash: 'shell', sql: 'sql',
};
const TEXT = new Set(['.md', '.mdx', '.rst', '.txt', '.json', '.yaml', '.yml', '.toml', '.html', '.css', '.scss', '.vue', '.svelte', '.xml', '.graphql', '.proto', '.lua', '.r', '.dart', '.scala', '.ex', '.exs', '.erl', '.hs', '.ml', '.pl', '.ps1', '.bat', '.tf', '.gradle', '.cmake', '.ipynb', '.jl', '.zig', '.nix', '.el', '.clj', '.fs', '.vb', '.m', '.mm']);
const NAMED = /(?:^|\/)(?:Dockerfile|Makefile|Rakefile|Gemfile|Procfile|\.env\.example)$/;
const SIDE = /(?:^|\/)(?:tests?|__tests__|spec|specs|examples?|fixtures?|legacy|benchmarks?|e2e|mocks?|__mocks__)\/|[._-](?:test|spec|stories|bench)\.\w+$|(?:^|\/)test_[^/]+$|_test\.\w+$/;
const ASKS_FOR_SIDE = /\b(?:tests?|specs?|examples?|fixtures?|benchmarks?)\b|בדיק|דוגמ/iu;

export const languageOf = (file: string): string | undefined => ENDINGS[path.extname(file).slice(1).toLowerCase()];
export const isIndexed = (file: string) => !!languageOf(file) || TEXT.has(path.extname(file).toLowerCase()) || NAMED.test(file);
export const isSide = (file: string) => SIDE.test(file);
export const asksForSide = (text: string) => ASKS_FOR_SIDE.test(text);
