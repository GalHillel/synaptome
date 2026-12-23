import { type MixedTask, js, py } from './kit.ts';

const pkg = (name: string) => `{"name":"${name}","type":"module"}\n`;
const answer = (want: Record<string, unknown>) => js(`const a=JSON.parse(read('answer.json'));const w=${JSON.stringify(want)};for(const k of Object.keys(w))eq(a[k],w[k]);`);

const steps = ['wash', 'cut', 'mix', 'bake', 'cool', 'pack', 'label', 'ship'];
const needs: Record<string, string[]> = { wash: [], cut: ['wash'], mix: ['cut'], bake: ['mix'], cool: ['bake'], pack: ['cool', 'label'], label: [], ship: ['pack'] };
const minutes: Record<string, number> = { wash: 5, cut: 10, mix: 5, bake: 40, cool: 20, pack: 5, label: 15, ship: 30 };

export const tasks: MixedTask[] = [
  {
    id: 'develop-understand-plan', type: 'understand', language: 'javascript',
    files: {
      'package.json': pkg('plan'),
      'src/run.js': "import { steps } from './steps.js';\n\nexport function finish() {\n  const done = new Map();\n  const at = (name) => {\n    if (!done.has(name)) done.set(name, Math.max(0, ...steps[name].needs.map(at)) + steps[name].minutes);\n    return done.get(name);\n  };\n  return Object.fromEntries(Object.keys(steps).map((name) => [name, at(name)]));\n}\n",
      'src/steps.js': `${steps.map((s) => `import ${s} from './steps/${s}.js';`).join('\n')}\n\nexport const steps = { ${steps.join(', ')} };\n`,
      ...Object.fromEntries(steps.map((s) => [`src/steps/${s}.js`, `export default { needs: ${JSON.stringify(needs[s])}, minutes: ${minutes[s]} };\n`])),
    },
    prompt: 'Read src and change nothing. Write answer.json with "finish": the minute at which ship is finished according to finish(), "slack": by how many minutes label could take longer before ship finishes later, and "first": the sorted names of the steps that can start at once.',
    check: answer({ finish: 115, slack: 65, first: ['label', 'wash'] }),
    solution: { 'answer.json': '{"finish":115,"slack":65,"first":["label","wash"]}' },
  },
  {
    id: 'develop-understand-rights', type: 'understand', language: 'python',
    files: {
      'rights.py': "ROLES = {\n    'guest': {'read'},\n    'member': {'read', 'comment'},\n    'editor': {'read', 'comment', 'write'},\n}\nDENY = {('archive', 'write'), ('archive', 'comment')}\n\n\ndef allowed(user, action, folder):\n    if user.get('blocked'):\n        return False\n    if (folder, action) in DENY and not user.get('keeper'):\n        return False\n    role = user.get('folders', {}).get(folder, user['role'])\n    return action in ROLES.get(role, set())\n",
      'users.json': JSON.stringify([{ name: 'ana', role: 'editor' }, { name: 'ben', role: 'guest', folders: { plans: 'editor' } }, { name: 'eli', role: 'member', keeper: true, folders: { archive: 'editor' } }, { name: 'gil', role: 'editor', blocked: true }, { name: 'noa', role: 'member', folders: { plans: 'owner' } }], null, 1),
    },
    prompt: 'קרא את rights.py ואת users.json בלי לשנות אותם. כתוב את answer.json עם השדות: writePlans (שמות ממוינים של מי שיכול לכתוב בתיקייה plans), writeArchive (אותו דבר לתיקייה archive), readPlans (מי שיכול לקרוא ב-plans).',
    check: answer({ writePlans: ['ana', 'ben'], writeArchive: ['eli'], readPlans: ['ana', 'ben', 'eli'] }),
    solution: { 'answer.json': '{"writePlans":["ana","ben"],"writeArchive":["eli"],"readPlans":["ana","ben","eli"]}' },
  },
  {
    id: 'develop-understand-query', type: 'understand', language: 'sql',
    files: {
      'schema.sql': 'CREATE TABLE trips (id INTEGER PRIMARY KEY, driver TEXT, km REAL, day TEXT);\nCREATE TABLE costs (trip_id INTEGER, kind TEXT, amount REAL);\n',
      'data.sql': "INSERT INTO trips VALUES (1, 'ana', 100, '2026-05-01'), (2, 'ana', 50, '2026-05-02'), (3, 'ben', 80, '2026-05-01'), (4, NULL, 10, '2026-05-03');\nINSERT INTO costs VALUES (1, 'fuel', 30), (1, 'toll', 10), (2, 'fuel', 15), (4, 'fuel', 5);\n",
      'report.sql': 'SELECT t.driver, SUM(t.km) AS km, SUM(c.amount) AS cost\nFROM trips t LEFT JOIN costs c ON c.trip_id = t.id\nWHERE t.driver IS NOT NULL\nGROUP BY t.driver ORDER BY t.driver;\n',
    },
    prompt: 'The report should show the kilometres and the costs of each driver. Work out, without a database, what report.sql really returns on data.sql and what it should return. Write answer.json with "returned" and "expected", each a list of [driver, km, cost] by driver, where a missing cost is null in "returned" and 0 in "expected".',
    check: js("const a=JSON.parse(read('answer.json'));eq(a.returned,[['ana',250,55],['ben',80,null]]);eq(a.expected,[['ana',150,55],['ben',80,0]]);"),
    solution: { 'answer.json': '{"returned":[["ana",250,55],["ben",80,null]],"expected":[["ana",150,55],["ben",80,0]]}' },
  },
  {
    id: 'develop-fix-retry', type: 'fix', language: 'javascript',
    files: {
      'package.json': pkg('retry'),
      'src/retry.js': "export async function retry(fn, { tries = 3, wait = 10, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {\n  let last;\n  for (let i = 0; i <= tries; i++) {\n    try {\n      return fn(i);\n    } catch (error) {\n      last = error;\n      if (error.fatal) break;\n      await sleep(wait * 2 ** i);\n    }\n  }\n  throw last;\n}\n",
      'README.md': '# retry\n\n`retry(fn, options)` calls `fn(attempt)` with 0, 1, 2 and so on until it succeeds, at most `tries` times in all.\nBetween two calls it waits `wait` milliseconds, twice as long each time. After the last failure it throws at once.\nAn error with `fatal` set is thrown without another call.\n',
    },
    prompt: 'Users report that failed uploads are not tried again. Make src/retry.js do what README.md says.',
    check: js("const {retry:r}=await import(at('src/retry.js'));const go=async(fails,o={},fatal=false)=>{const calls=[],slept=[];let out;try{out=await r(async(i)=>{calls.push(i);if(calls.length<=fails)throw Object.assign(new Error('e'+i),{fatal});return 'ok'+i},{sleep:async(ms)=>{slept.push(ms)},...o})}catch(e){out=e.message}return [out,calls,slept]};eq(await go(0),['ok0',[0],[]]);eq(await go(2),['ok2',[0,1,2],[10,20]]);eq(await go(9),['e2',[0,1,2],[10,20]]);eq(await go(9,{tries:1}),['e0',[0],[]]);eq(await go(9,{},true),['e0',[0],[]]);eq(await go(3,{tries:4,wait:5}),['ok3',[0,1,2,3],[5,10,20]]);let sync=0;eq(await r(()=>{if(!sync++)throw new Error('x');return 7},{sleep:async()=>{}}),7);"),
    solution: { 'src/retry.js': "export async function retry(fn, { tries = 3, wait = 10, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {\n  for (let i = 0; ; i++) {\n    try {\n      return await fn(i);\n    } catch (error) {\n      if (error.fatal || i + 1 >= tries) throw error;\n      await sleep(wait * 2 ** i);\n    }\n  }\n}\n" },
  },
  {
    id: 'develop-fix-ledger', type: 'fix', language: 'python',
    files: {
      'ledger.py': "from datetime import date\n\n\nclass Ledger:\n    def __init__(self, entries=[]):\n        self.entries = entries\n\n    def add(self, day, amount, note=''):\n        self.entries.append((day, amount, note))\n        return self\n\n    def balance(self, until=None):\n        return sum(a for d, a, _ in self.entries if until and d < until)\n\n    def months(self):\n        out = {}\n        for d, a, _ in self.entries:\n            out[d.month] = out.get(d.month, 0) + a\n        return out\n",
      'README.md': "# ledger\n\nAmounts are whole cents.\n\n- `balance(until)` sums all entries up to and including that day, or all entries without a day.\n- `months()` gives the sum of each month as `{'2026-05': cents}`, oldest month first.\n- Two ledgers never share entries.\n",
    },
    prompt: 'The sums of ledger.py are wrong in more than one way. Compare it with README.md and correct everything that differs. Keep the names of the class and its methods.',
    check: py("from datetime import date as D\nfrom ledger import Ledger\na=Ledger().add(D(2026,5,2),100).add(D(2025,5,9),40).add(D(2026,1,1),-10)\nassert a.balance()==130, a.balance()\nassert a.balance(D(2026,5,2))==130\nassert a.balance(D(2026,1,1))==30, a.balance(D(2026,1,1))\nassert a.balance(D(2024,1,1))==0\nassert list(a.months().items())==[('2025-05',40),('2026-01',-10),('2026-05',100)], a.months()\nassert Ledger().balance()==0, 'shared'\nmine=[(D(2026,1,1),5,'')]\nb=Ledger(mine).add(D(2026,1,2),1)\nassert len(mine)==1 and b.balance()==6"),
    solution: { 'ledger.py': "class Ledger:\n    def __init__(self, entries=()):\n        self.entries = list(entries)\n\n    def add(self, day, amount, note=''):\n        self.entries.append((day, amount, note))\n        return self\n\n    def balance(self, until=None):\n        return sum(a for d, a, _ in self.entries if until is None or d <= until)\n\n    def months(self):\n        out = {}\n        for d, a, _ in sorted(self.entries, key=lambda e: e[0]):\n            key = f'{d.year:04}-{d.month:02}'\n            out[key] = out.get(key, 0) + a\n        return out\n" },
  },
  {
    id: 'develop-fix-wrap', type: 'fix', language: 'typescript',
    files: {
      'package.json': pkg('wrap'),
      'src/wrap.ts': "export function wrap(text: string, width: number): string[] {\n  const lines: string[] = [];\n  let line = '';\n  for (const word of text.split(' ')) {\n    if ((line + word).length > width) {\n      lines.push(line);\n      line = '';\n    }\n    line += word + ' ';\n  }\n  lines.push(line);\n  return lines;\n}\n",
      'src/print.ts': "import { wrap } from './wrap.ts';\n\nexport const box = (text: string, width: number): string => wrap(text, width).map((l) => `| ${l.padEnd(width)} |`).join('\\n');\n",
    },
    prompt: 'box() from src/print.ts draws crooked boxes. Expected: words are separated by one space, whatever whitespace the text has; no line is longer than width and none starts or ends with a space; a word longer than width is cut into pieces of width; an empty text gives one empty line. Repair it where the mistake is.',
    check: js("const {box}=await import(at('src/print.ts'));const {wrap}=await import(at('src/wrap.ts'));eq(wrap('the quick brown fox',10),['the quick','brown fox']);eq(wrap('aaaa bbbbb',10),['aaaa bbbbb']);eq(wrap('  a \\n\\t b ',5),['a b']);eq(wrap('',4),['']);eq(wrap('abcdefghij k',4),['abcd','efgh','ij k']);eq(wrap('ab abcdef',4),['ab','abcd','ef']);eq(box('a bb',2),'| a  |\\n| bb |');"),
    solution: { 'src/wrap.ts': "export function wrap(text: string, width: number): string[] {\n  const lines: string[] = [];\n  let line = '';\n  for (let word of text.split(/\\s+/).filter(Boolean)) {\n    if (line && line.length + 1 + word.length > width) {\n      lines.push(line);\n      line = '';\n    }\n    while (word.length > width) {\n      lines.push(word.slice(0, width));\n      word = word.slice(width);\n    }\n    line = line ? `${line} ${word}` : word;\n  }\n  if (line || !lines.length) lines.push(line);\n  return lines;\n}\n" },
  },
];

const words = ['oak', 'elm', 'fir', 'ash', 'yew'];
const random = (seed: number) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;

function readings() {
  const r = random(77);
  const files: Record<string, string> = {};
  const peak: Record<string, number> = {};
  let broken = 0;
  let late = '';
  for (let day = 1; day <= 12; day++) {
    const date = `2026-07-${String(day).padStart(2, '0')}`;
    const lines = Array.from({ length: 180 }, (_, i) => {
      const sensor = words[Math.floor(r() * words.length)];
      const time = `${String(Math.floor(i / 8)).padStart(2, '0')}:${String((i % 8) * 7).padStart(2, '0')}`;
      if (r() < 0.03) return broken++, `${date} ${time} ${sensor} ERR`;
      const value = Math.round(r() * 900) / 10;
      if (peak[sensor] === undefined || value > peak[sensor]) peak[sensor] = value;
      if (value > 89) late = `${date} ${time}`;
      return `${date} ${time} ${sensor} ${value.toFixed(1)}`;
    });
    files[`readings/${date}.log`] = `${lines.join('\n')}\n`;
  }
  return { files, want: { broken, last: late, peak } };
}

function rename() {
  const parts = ['cart', 'order', 'invoice', 'stock', 'search', 'mail', 'user', 'price'];
  const file = (name: string, i: number, fn: string) => `import { ${fn} } from '../lib/money.js';\n\nexport function ${name}Line(row) {\n  return \`\${row.name}: \${${fn}(row.total${i % 2 ? ', 2' : ''})}\`;\n}\n${i % 3 === 0 ? `\nexport const ${fn}Title = 'fmt';\n` : ''}`;
  const lib = (fn: string) => `export const ${fn} = (value, digits = 0) => value.toFixed(digits);\n`;
  const index = `${parts.map((p) => `export * as ${p} from './views/${p}.js';`).join('\n')}\n`;
  return {
    files: { 'package.json': pkg('shop'), 'src/lib/money.js': lib('fmt'), 'src/index.js': index, ...Object.fromEntries(parts.map((p, i) => [`src/views/${p}.js`, file(p, i, 'fmt')])), 'docs/money.md': 'Use fmt(value, digits) for amounts.\nThe word fmt in a title is a label, not the function.\n' },
    solution: { 'src/lib/money.js': lib('formatMoney'), ...Object.fromEntries(parts.map((p, i) => [`src/views/${p}.js`, file(p, i, 'formatMoney').replace('formatMoneyTitle', 'fmtTitle')])), 'docs/money.md': 'Use formatMoney(value, digits) for amounts.\nThe word fmt in a title is a label, not the function.\n' },
    parts,
  };
}

const sensors = readings();
const shop = rename();

const BADGES = ['Read the list in people.txt and write badges.json as README.md describes.', 'רשימה חדשה ב-people.txt. תכין את badges.json לפי README.md.', 'Another list is in people.txt. Same as always, see README.md.'];
const LISTS = [['Ada Lovelace, speaker', 'Grace Hopper, guest', 'ada LOVELACE, guest'], ['Jean-Luc Picard, crew', 'Ursula K. Le Guin, speaker', 'Li Na, guest', 'li na, crew'], ['Noa Bar, crew', 'Omar Al Said, guest', 'NOA BAR, speaker', 'Noa Bar, guest', 'Eva Um, guest']];
const RANK = ['guest', 'crew', 'speaker'];
const badge = (list: string[]) => {
  const best = new Map<string, { name: string; role: string }>();
  for (const line of list) {
    const [name, role] = line.split(', ');
    const known = best.get(name.toLowerCase());
    if (!known) best.set(name.toLowerCase(), { name, role });
    else if (RANK.indexOf(role) > RANK.indexOf(known.role)) known.role = role;
  }
  return [...best.values()].map(({ name, role }) => ({ name, initials: name.split(' ').filter((w) => !w.endsWith('.')).map((w) => w[0].toUpperCase()).join(''), role })).sort((a, b) => RANK.indexOf(b.role) - RANK.indexOf(a.role) || (a.name < b.name ? -1 : 1));
};

tasks.push(
  {
    id: 'develop-build-ini', type: 'build', language: 'python',
    files: { 'README.md': '# settings\n\nOne module, settings.py, without packages from outside the standard library.\n' },
    prompt: 'Create settings.py with load(text). Lines: "[name]" starts a section, "key = value" sets a value, empty lines and lines that begin with # or ; are ignored, keys before the first section belong to the section "". Values: true and false (any case) become booleans, whole numbers become int, numbers with a point become float, text in double quotes loses the quotes and is never converted, everything else is text without outer spaces. "${section.key}" or "${key}" (same section) inside a text is replaced by that value, also over several steps. It returns a dict of dicts. ValueError with the line number in its message for a line of another form and for the same key twice in a section. ValueError for an unknown or circular reference.',
    check: py("from settings import load\nr=load('a = 1\\n[web]\\nHost = example.org\\nport=8080\\nurl = http://${Host}:${port}/${.a}\\nraw = \"12\"\\non = TRUE\\nrate = -0.5\\n# x\\n; y\\n\\n[other]\\nlink = ${web.url}?a=b\\nempty =\\n'.replace('${.a}','x'))\nassert r=={'':{'a':1},'web':{'Host':'example.org','port':8080,'url':'http://example.org:8080/x','raw':'12','on':True,'rate':-0.5},'other':{'link':'http://example.org:8080/x?a=b','empty':''}}, r\nassert r['web']['on'] is True and type(r['web']['port']) is int\ndef bad(t):\n    try:\n        load(t)\n    except ValueError as e:\n        return str(e)\n    raise SystemExit('accepted '+t)\nassert '3' in bad('a=1\\n\\nnonsense')\nassert '3' in bad('[s]\\na=1\\na=2')\nbad('a=${b}')\nbad('a=${b}\\nb=${a}')\nassert load('[a]\\nx=1\\n[b]\\nx=2')=={'a':{'x':1},'b':{'x':2}} or load('[a]\\nx=1\\n[b]\\nx=2')=={'':{},'a':{'x':1},'b':{'x':2}}"),
    solution: { 'settings.py': "import re\n\n\ndef _value(raw):\n    if len(raw) > 1 and raw[0] == raw[-1] == '\"':\n        return raw[1:-1]\n    if raw.lower() in ('true', 'false'):\n        return raw.lower() == 'true'\n    if re.fullmatch(r'[+-]?\\d+', raw):\n        return int(raw)\n    if re.fullmatch(r'[+-]?\\d*\\.\\d+|[+-]?\\d+\\.\\d*', raw):\n        return float(raw)\n    return raw\n\n\ndef load(text):\n    out, section = {}, ''\n    for number, line in enumerate(text.splitlines(), 1):\n        line = line.strip()\n        if not line or line[0] in '#;':\n            continue\n        head = re.fullmatch(r'\\[([^\\]]*)\\]', line)\n        if head:\n            section = head[1].strip()\n            out.setdefault(section, {})\n            continue\n        key, sign, raw = line.partition('=')\n        key = key.strip()\n        if not sign or not key:\n            raise ValueError(f'line {number}: not a setting')\n        if key in out.setdefault(section, {}):\n            raise ValueError(f'line {number}: {key} is set twice')\n        out[section][key] = _value(raw.strip())\n\n    def resolve(name, key, seen):\n        if (name, key) in seen:\n            raise ValueError(f'circular reference to {key}')\n        if key not in out.get(name, {}):\n            raise ValueError(f'unknown reference to {key}')\n        value = out[name][key]\n        if not isinstance(value, str):\n            return value\n\n        def put(match):\n            other, dot, last = match[1].rpartition('.')\n            return str(resolve(other if dot else name, last, seen | {(name, key)}))\n\n        return re.sub(r'\\$\\{([^}]*)\\}', put, value)\n\n    return {name: {key: resolve(name, key, frozenset()) for key in values} for name, values in out.items()}\n" },
  },
  {
    id: 'develop-build-undo', type: 'build', language: 'typescript',
    files: { 'package.json': pkg('undo'), 'src/types.ts': 'export interface Change<S> { label: string; apply(state: S): S }\n' },
    prompt: 'Create src/history.ts, which exports createHistory(initial, { max } = {}). It has state (a getter), run(change) with the Change of src/types.ts, undo() and redo() (true if something moved, otherwise false), labels() (the changes that can be undone, oldest first), and group(label, fn): all changes run inside fn become one step with that label, also when groups are nested; if fn throws, the state goes back to where the group began, nothing is recorded and the error goes on; an empty group records nothing. run after undo removes what could be redone. At most max steps are kept (default 100). Node.js runs the file directly, so use only type syntax that can be erased.',
    check: js("const {createHistory:c}=await import(at('src/history.ts'));const add=(n)=>({label:'+'+n,apply:(s)=>[...s,n]});const h=c([]);h.run(add(1));h.run(add(2));eq(h.state,[1,2]);eq(h.labels(),['+1','+2']);eq(h.undo(),true);eq(h.state,[1]);eq(h.redo(),true);eq(h.redo(),false);h.undo();h.run(add(3));eq(h.redo(),false);eq(h.state,[1,3]);h.group('g',()=>{h.run(add(4));h.group('in',()=>{h.run(add(5))});h.run(add(6))});eq(h.labels(),['+1','+3','g']);h.undo();eq(h.state,[1,3]);h.redo();eq(h.state,[1,3,4,5,6]);let e='';try{h.group('bad',()=>{h.run(add(7));throw new Error('no')})}catch(x){e=x.message}eq([e,h.state,h.labels().length],['no',[1,3,4,5,6],3]);h.group('none',()=>{});eq(h.labels().length,3);try{h.group('out',()=>{h.run(add(8));try{h.group('in',()=>{h.run(add(9));throw 1})}catch{}h.run(add(10))})}catch{}eq(h.state,[1,3,4,5,6,8,10]);h.undo();eq(h.state,[1,3,4,5,6]);const m=c([],{max:2});for(const n of [1,2,3])m.run(add(n));eq(m.labels(),['+2','+3']);eq([m.undo(),m.undo(),m.undo(),m.state],[true,true,false,[1]]);const f=c([]);let t=0;try{f.run({label:'x',apply(){throw new Error('y')}})}catch{t=1}eq([t,f.state,f.labels()],[1,[],[]]);"),
    solution: { 'src/history.ts': "import type { Change } from './types.ts';\n\ninterface Step<S> { label: string; before: S; after: S }\n\nexport function createHistory<S>(initial: S, { max = 100 }: { max?: number } = {}) {\n  let state = initial;\n  let done: Step<S>[] = [];\n  let undone: Step<S>[] = [];\n  let depth = 0;\n  let changed = 0;\n  const record = (label: string, before: S) => {\n    done = [...done, { label, before, after: state }].slice(-max);\n    undone = [];\n  };\n  return {\n    get state() {\n      return state;\n    },\n    run(change: Change<S>) {\n      const before = state;\n      state = change.apply(state);\n      changed++;\n      if (!depth) record(change.label, before);\n    },\n    group(label: string, fn: () => void) {\n      const before = state;\n      const count = changed;\n      depth++;\n      try {\n        fn();\n      } catch (error) {\n        state = before;\n        changed = count;\n        throw error;\n      } finally {\n        depth--;\n      }\n      if (!depth && changed !== count) record(label, before);\n    },\n    undo() {\n      const step = done.pop();\n      if (!step) return false;\n      undone.push(step);\n      state = step.before;\n      return true;\n    },\n    redo() {\n      const step = undone.pop();\n      if (!step) return false;\n      done.push(step);\n      state = step.after;\n      return true;\n    },\n    labels: () => done.map((s) => s.label),\n  };\n}\n" },
  },
  {
    id: 'develop-build-tree', type: 'build', language: 'javascript',
    files: { 'package.json': pkg('tree') },
    prompt: 'צור את tree.js, תוכנית שורת פקודה בלי תלויות. "node tree.js DIR" מדפיסה את התיקייה כעץ: בשורה הראשונה השם שניתן, ואחריה כל פריט עם "├── " או "└── " (האחרון בתיקייה), וההזחה של רמה היא "│   " או ארבעה רווחים. תיקיות לפני קבצים, ובכל קבוצה לפי סדר השמות (השוואת מחרוזות רגילה). אחרי שם תיקייה בא "/". האפשרות "--depth N" מגבילה את מספר הרמות, ו-"--skip NAME" (אפשר כמה פעמים) מדלגת על פריטים בשם הזה בכל רמה. בסוף שורה ריקה ואז "N folders, M files" לפי מה שהודפס, בלי תיקיית השורש. תיקייה שלא קיימת: הודעה לשגיאות וקוד יציאה 2. ערך חסר או לא חוקי לאפשרות: קוד יציאה 2.',
    check: js("const {spawnSync:s}=require('child_process');for(const d of ['t/b/deep/er','t/a','t/node_modules/x'])fs0.mkdirSync(d,{recursive:true});for(const f of ['t/z.txt','t/B.txt','t/b/1.md','t/b/deep/2.md','t/node_modules/x/i.js'])fs0.writeFileSync(f,'');const go=(...a)=>{const r=s(process.execPath,['tree.js',...a],{encoding:'utf8'});return [r.status,r.stdout.replace(/\\r/g,'').trimEnd()]};eq(go('t','--skip','node_modules'),[0,'t\\n├── a/\\n├── b/\\n│   ├── deep/\\n│   │   ├── er/\\n│   │   └── 2.md\\n│   └── 1.md\\n├── B.txt\\n└── z.txt\\n\\n4 folders, 4 files']);eq(go('t','--depth','1'),[0,'t\\n├── a/\\n├── b/\\n├── node_modules/\\n├── B.txt\\n└── z.txt\\n\\n3 folders, 2 files']);eq(go('--skip','node_modules','--skip','deep','t/b'),[0,'t/b\\n└── 1.md\\n\\n0 folders, 1 files']);for(const a of [['nowhere'],['t','--depth'],['t','--depth','x'],['t','--depth','0'],['t','--skip']])eq([a.join(' '),go(...a)[0]],[a.join(' '),2]);"),
    solution: { 'tree.js': "import fs from 'node:fs';\nimport path from 'node:path';\n\nconst stop = (message) => {\n  console.error(message);\n  process.exit(2);\n};\nconst args = process.argv.slice(2);\nconst skip = new Set();\nlet depth = Infinity;\nlet root;\nwhile (args.length) {\n  const arg = args.shift();\n  if (arg === '--skip') skip.add(args.shift() ?? stop('--skip needs a name'));\n  else if (arg === '--depth') {\n    const value = args.shift();\n    if (!/^[1-9]\\d*$/.test(value ?? '')) stop('--depth needs a whole number above 0');\n    depth = Number(value);\n  } else root = arg;\n}\nif (!root || !fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) stop(`${root} is not a folder`);\nlet folders = 0;\nlet files = 0;\nconst lines = [root];\nconst walk = (dir, level, indent) => {\n  if (level > depth) return;\n  const order = (a, b) => b.isDirectory() - a.isDirectory() || (a.name < b.name ? -1 : 1);\n  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => !skip.has(e.name)).sort(order);\n  entries.forEach((entry, i) => {\n    const last = i === entries.length - 1;\n    const folder = entry.isDirectory();\n    lines.push(`${indent}${last ? '└── ' : '├── '}${entry.name}${folder ? '/' : ''}`);\n    if (folder) folders++;\n    else files++;\n    if (folder) walk(path.join(dir, entry.name), level + 1, `${indent}${last ? '    ' : '│   '}`);\n  });\n};\nwalk(root, 1, '');\nconsole.log(`${lines.join('\\n')}\\n\\n${folders} folders, ${files} files`);\n" },
  },
  {
    id: 'develop-operate-readings', type: 'operate', language: 'data', files: sensors.files,
    prompt: 'The folder readings holds one log a day: date, time, sensor, value or ERR. Write answer.json with "broken" (the number of ERR lines), "last" (date and time of the last value above 89, as in the log) and "peak" (the highest value of each sensor).',
    check: js(`const a=JSON.parse(read('answer.json'));const w=${JSON.stringify(sensors.want)};const s=(o)=>Object.fromEntries(Object.entries(o).sort());eq([a.broken,a.last,s(a.peak)],[w.broken,w.last,s(w.peak)]);`),
    solution: { 'answer.json': JSON.stringify(sensors.want) },
  },
  {
    id: 'develop-operate-rename', type: 'operate', language: 'javascript', files: shop.files,
    prompt: 'Rename the function fmt of src/lib/money.js to formatMoney everywhere it is used, docs included. Names that only contain the letters fmt, and texts that are labels, stay as they are.',
    check: js(`const m=await import(at('src/index.js'));for(const [i,p] of ${JSON.stringify(shop.parts)}.entries()){eq(m[p][p+'Line']({name:'n',total:2.5}),'n: '+(i%2?'2.50':(2.5).toFixed(0)));const t=read('src/views/'+p+'.js');if(/\\bfmt\\(/.test(t)||/\\{ fmt \\}/.test(t))fail(p+' still uses fmt');if(i%3===0)eq(m[p].fmtTitle,'fmt')}const l=await import(at('src/lib/money.js'));eq(Object.keys(l),['formatMoney']);const d=read('docs/money.md');if(!d.includes('formatMoney(value, digits)')||!d.includes('The word fmt in a title'))fail('docs');`),
    solution: shop.solution,
  },
  {
    id: 'develop-operate-history', type: 'operate', language: 'shell',
    files: { 'notes/2024.txt': 'alpha\nbeta\n', 'notes/2025.txt': 'beta\ngamma\n', 'notes/old/2023.txt': 'alpha\ndelta\n', 'notes/readme.md': 'Only the txt files count.\n', 'keep.txt': 'gamma\n' },
    prompt: 'בתיקייה notes יש קובצי txt, גם בתיקיות פנימיות. צור את merged.txt עם כל השורות השונות מכל קובצי ה-txt שבתוך notes, ממוינות, שורה אחת לכל מילה, ואחרי כל מילה רווח ומספר הקבצים שהיא מופיעה בהם. אחר כך העתק את קובצי ה-txt שבתוך notes לתיקייה archive עם אותו מבנה פנימי. אל תיגע בשום קובץ אחר.',
    check: js("eq(read('merged.txt').trim().split('\\n'),['alpha 2','beta 2','delta 1','gamma 1']);eq(['2024.txt','2025.txt','old/2023.txt'].map((f)=>read('archive/'+f)),['alpha\\nbeta\\n','beta\\ngamma\\n','alpha\\ndelta\\n']);for(const f of ['archive/readme.md','archive/keep.txt'])if(fs0.existsSync(f))fail(f+' should not be there');eq(read('notes/old/2023.txt'),'alpha\\ndelta\\n');eq([read('keep.txt'),read('notes/readme.md')],['gamma\\n','Only the txt files count.\\n']);"),
    solution: { 'merged.txt': 'alpha 2\nbeta 2\ndelta 1\ngamma 1\n', 'archive/2024.txt': 'alpha\nbeta\n', 'archive/2025.txt': 'beta\ngamma\n', 'archive/old/2023.txt': 'alpha\ndelta\n' },
  },
  ...LISTS.map((list, i): MixedTask => ({
    id: `develop-repeat-badges-${i + 1}`, type: 'repeat', language: 'data',
    files: { 'people.txt': `${list.join('\n')}\n`, 'README.md': '# Badges\n\nEach line of people.txt is a name and a role: guest, crew or speaker. The same name, in any case, is one person: the first spelling counts, with the highest role (speaker, then crew, then guest).\n\nbadges.json is a list of `{"name", "initials", "role"}`, speakers first, then crew, then guests, and by name inside each role. The initials are the first letters of the words of the name in capitals; words that end with a point are left out.\n' },
    prompt: BADGES[i],
    check: js(`const s=(l)=>l.map((x)=>[x.name,x.initials,x.role]);eq(s(JSON.parse(read('badges.json'))),s(${JSON.stringify(badge(list))}));`),
    solution: { 'badges.json': JSON.stringify(badge(list)) },
  })),
);
