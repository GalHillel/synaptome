import { type MixedTask, js, py } from './kit.ts';

const range = (n: number) => Array.from({ length: n }, (_, i) => i);
const json = (value: unknown) => `${JSON.stringify(value, null, 1)}\n`;
const rows = (value: unknown[]) => `[\n${value.map((v) => JSON.stringify(v)).join(',\n')}\n]\n`;
const pkg = (name: string, test: string) => json({ name, type: 'module', scripts: { test } });

const cart = {
  total: range(60).map((i) => ({ lines: range((i % 4) + 1).map((n) => [105 * (i + n), n + 1]), want: range((i % 4) + 1).reduce((sum, n) => sum + 105 * (i + n) * (n + 1), 0) })),
  discount: range(60).map((i) => { const cents = i % 15 === 7 ? 1010 + i * 100 : 1000 + i * 100; const percent = i % 15 === 7 ? 25 : 10; return { cents, percent, want: Math.round((cents * (100 - percent)) / 100) }; }),
  shipping: range(60).map((i) => { const grams = 100 * (i + 1); return { grams, want: grams <= 1000 ? 490 : grams <= 5000 ? 890 : 1490 }; }),
};
const CART = (discount: string, one: string, five: string) => `export const total = (lines) => lines.reduce((sum, [price, count]) => sum + price * count, 0);

export const discount = (cents, percent) => ${discount};

export function shipping(grams) {
  if (grams ${one} 1000) return 490;
  if (grams ${five} 5000) return 890;
  return 1490;
}
`;

const time = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const slots = range(160).map((i) => { const a = 480 + (i % 40) * 5; const b = a + 30; const c = i % 32 === 9 ? b : a - 60 + (i % 7) * 25; const d = c + 25; return { a: [time(a), time(b)], b: [time(c), time(d)], meet: a < d && c < b }; });
const SLOTS = (compare: string, form: string) => `def minutes(text):
    hours, rest = text.split(':')
    return int(hours) * 60 + int(rest)


def clock(value):
    return ${form}


def meet(a, b):
    return minutes(a[0]) ${compare} minutes(b[1]) and minutes(b[0]) ${compare} minutes(a[1])


def end(start, length):
    return clock(minutes(start) + length)
`;

const people = range(320).map((i) => {
  const digits = `05${i % 9}${String(1000000 + i * 7919).slice(-7)}`;
  const day = [String((i % 28) + 1).padStart(2, '0'), String((i % 12) + 1).padStart(2, '0'), String(1960 + (i % 45))];
  const phone = i === 58 || i === 211 ? `+972-${digits.slice(1, 3)}-${digits.slice(3)}` : digits;
  const born = i === 140 ? `${Number(day[0])}.${Number(day[1])}.${day[2]}` : day.join('/');
  return { given: `איש${i},${phone},${born}`, want: { name: `איש${i}`, phone: digits, born: `${day[2]}-${day[1]}-${day[0]}` } };
});
const CLEAN = (phone: string, born: string) => `export function phone(text) {
${phone}
}

export function born(text) {
${born}
}
`;

const pages = range(170);
const page = (i: number, name: string, from: string) => `import { ${name} } from '${from}';\n\nexport const title${i} = ${name}(${i});\n`;
const PAGE = (i: number) => (i % 2 ? page(i, 'money', '../lib/money.js') : page(i, 'dayOf', '../lib/date.js'));

const tables = range(110).map((i) => `${['parts', 'shops', 'notes', 'trips', 'teams'][i % 5]}_${i}`);
const step = (i: number) => `migrations/${String(i + 1).padStart(3, '0')}`;
const migrations = (cents: string, unique: string): Record<string, string> => ({
  [`${step(0)}_orders.sql`]: "CREATE TABLE orders (id INTEGER PRIMARY KEY, total REAL);\nINSERT INTO orders VALUES (1, 12.5), (2, 3.25);\n",
  [`${step(1)}_customers.sql`]: "CREATE TABLE customers (id INTEGER PRIMARY KEY, email TEXT);\nINSERT INTO customers VALUES (1, 'ana@example.test'), (2, 'ben@example.test'), (3, 'ana@example.test');\n",
  ...Object.fromEntries(tables.map((name, i) => [`${step(i + 2)}_${name}.sql`, `CREATE TABLE ${name} (id INTEGER PRIMARY KEY, name TEXT);\nINSERT INTO ${name} (name) VALUES ('first');\n`])),
  [`${step(59)}_cents.sql`]: 'ALTER TABLE orders RENAME COLUMN total TO amount;\n',
  [`${step(86)}_tax.sql`]: cents,
  [`${step(105)}_one_email.sql`]: unique,
});

const routes = range(260).map((i) => ({ path: `/${['shop', 'team', 'help', 'jobs'][i % 4]}/${i}`, method: i % 5 === 3 ? 'POST' : 'GET', owner: ['web', 'data', 'care'][i % 3], limit: 10 + (i % 6) * 10 }));
const wrong = routes.map((r, i) => (i === 47 ? { ...r, method: 'post' } : i === 133 ? { ...r, limit: '40' } : i === 190 ? { path: r.path, method: r.method, limit: r.limit } : i === 222 ? { ...r, path: `${r.path}/` } : r));
const right = wrong.map((r, i) => (i === 47 ? { ...r, method: 'POST' } : i === 133 ? { ...r, limit: 40 } : i === 190 ? { ...r, owner: 'care' } : i === 222 ? { ...r, path: routes[222].path } : r));

const miles = range(240).map((i) => ({ n: i, value: i % 60 === 41 ? 1000 + i : (i + 1) * 2, unit: i % 3 ? 'km' : 'mi' }));
const UNITS = (body: string) => `export function text(value: number, unit: string): string {\n${body}\n}\n`;
const shown = (value: number, unit: string) => `${String(value).replace(/\B(?=(\d{3})+$)/g, '.')} ${unit}`;

export const tasks: MixedTask[] = [
  {
    id: 'develop-output-tests-cart', type: 'fix', language: 'javascript',
    files: {
      'package.json': pkg('cart', 'node --test'), 'src/cart.js': CART('Math.floor((cents * (100 - percent)) / 100)', '<', '<'),
      'test/cases.json': `{\n${Object.entries(cart).map(([k, v]) => `"${k}": ${rows(v).trim()}`).join(',\n')}\n}\n`,
      'test/cart.test.js': "import assert from 'node:assert/strict';\nimport fs from 'node:fs';\nimport test from 'node:test';\nimport { discount, shipping, total } from '../src/cart.js';\n\nconst cases = JSON.parse(fs.readFileSync(new URL('./cases.json', import.meta.url), 'utf8'));\nfor (const [i, c] of cases.total.entries()) test(`adds up basket ${i}`, () => assert.equal(total(c.lines), c.want));\nfor (const c of cases.discount) test(`takes ${c.percent} percent off ${c.cents}`, () => assert.equal(discount(c.cents, c.percent), c.want));\nfor (const c of cases.shipping) test(`sends ${c.grams} grams`, () => assert.equal(shipping(c.grams), c.want));\n",
    },
    prompt: 'npm test fails. Find out why and correct src/cart.js. The tests are right and stay as they are.',
    check: js("const m=await import(at('src/cart.js'));eq([m.discount(1010,25),m.discount(1000,10),m.discount(3,50),m.discount(0,10)],[758,900,2,0]);eq([999,1000,1001,5000,5001].map(m.shipping),[490,490,890,890,1490]);eq(m.total([[100,2],[5,1]]),205);if(!read('test/cart.test.js').includes('sends ${c.grams} grams'))fail('tests changed');"),
    solution: { 'src/cart.js': CART('Math.round((cents * (100 - percent)) / 100)', '<=', '<=') },
  },
  {
    id: 'develop-output-tests-slots', type: 'fix', language: 'python',
    files: {
      'slots.py': SLOTS('<=', "f'{value // 60}:{value % 60:02}'"), 'cases.json': rows(slots),
      'test_slots.py': "import json\nimport unittest\n\nimport slots\n\nCASES = json.load(open('cases.json'))\n\n\nclass Slots(unittest.TestCase):\n    def test_end_in_the_morning(self):\n        self.assertEqual(slots.end('08:50', 25), '09:15')\n\n\ndef case(row):\n    return lambda self: self.assertEqual(slots.meet(row['a'], row['b']), row['meet'])\n\n\nfor number, row in enumerate(CASES):\n    setattr(Slots, f'test_pair_{number:03}', case(row))\n",
      'README.md': '# slots\n\nRun the tests with `python3 -m unittest -v`. Two slots that only touch do not meet.\n',
    },
    prompt: 'הבדיקות של slots.py נכשלות. הרץ אותן כמו שכתוב ב-README.md, מצא למה ותקן את slots.py. הבדיקות נכונות ולא משתנות.',
    check: py("import slots\nassert not slots.meet(['08:00','09:00'],['09:00','10:00'])\nassert slots.meet(['08:00','09:01'],['09:00','10:00'])\nassert slots.meet(['08:00','12:00'],['09:00','10:00'])\nassert slots.end('08:50',25)=='09:15', slots.end('08:50',25)\nassert slots.clock(605)=='10:05'\nassert 'test_pair_' in open('test_slots.py').read()"),
    solution: { 'slots.py': SLOTS('<', "f'{value // 60:02}:{value % 60:02}'") },
  },
  {
    id: 'develop-output-import-people', type: 'fix', language: 'javascript',
    files: {
      'package.json': pkg('people', 'node import.js'), 'people.csv': `${people.map((p) => p.given).join('\n')}\n`,
      'src/clean.js': CLEAN("  if (!/^05\\d{8}$/.test(text)) throw new Error('טלפון לא תקין: ' + text);\n  return text;", "  const [day, month, year] = text.split('/');\n  if (!year) throw new Error('תאריך לא תקין: ' + text);\n  return [year, month, day].join('-');"),
      'import.js': "import fs from 'node:fs';\nimport { born, phone } from './src/clean.js';\n\nconst out = [];\nlet refused = 0;\nfor (const [i, line] of fs.readFileSync('people.csv', 'utf8').trim().split('\\n').entries()) {\n  const [name, number, date] = line.split(',');\n  try {\n    out.push({ name, phone: phone(number), born: born(date) });\n    console.log(`שורה ${i + 1}: ${name} נשמר`);\n  } catch (e) {\n    refused++;\n    console.log(`שורה ${i + 1}: ${name} לא נשמר, ${e.message}`);\n  }\n}\nfs.writeFileSync('people.json', JSON.stringify(out));\nconsole.log(`נשמרו ${out.length}, לא נשמרו ${refused}`);\nprocess.exitCode = refused ? 1 : 0;\n",
      'README.md': '# ייבוא אנשים\n\n`node import.js` קורא את people.csv וכותב את people.json. טלפון נשמר בצורה 05XXXXXXXX, גם אם הוא כתוב עם קידומת +972 ועם מקפים. תאריך לידה נשמר בצורה YYYY-MM-DD, גם אם הוא כתוב עם נקודות ובלי אפס מוביל.\n',
    },
    prompt: 'node import.js לא שומר את כולם. מצא למה, תקן את src/clean.js לפי README.md והרץ שוב עד ש-people.json מלא. אל תשנה את people.csv ואת import.js.',
    check: js(`eq(JSON.parse(read('people.json')),${JSON.stringify(people.map((p) => p.want))});const m=await import(at('src/clean.js'));eq([m.phone('+972-50-1234567'),m.phone('050-1234567'),m.born('1.2.2001'),m.born('11/12/1999')],['0501234567','0501234567','2001-02-01','1999-12-11']);`),
    solution: { 'people.json': JSON.stringify(people.map((p) => p.want)), 'src/clean.js': CLEAN("  const digits = text.replace(/\\D/g, '').replace(/^972/, '0');\n  if (!/^05\\d{8}$/.test(digits)) throw new Error('טלפון לא תקין: ' + text);\n  return digits;", "  const [day, month, year] = text.split(/[/.]/);\n  if (!year) throw new Error('תאריך לא תקין: ' + text);\n  return [year, month.padStart(2, '0'), day.padStart(2, '0')].join('-');") },
  },
  {
    id: 'develop-output-build-pages', type: 'fix', language: 'javascript',
    files: {
      'package.json': json({ name: 'pages', type: 'module', scripts: { build: 'node build.js' } }),
      'src/lib/date.js': 'export const dayOf = (n) => `day ${n % 7}`;\n', 'src/lib/money.js': 'export const money = (n) => `${n}.00`;\n',
      ...Object.fromEntries(pages.map((i) => [`src/pages/p${i}.js`, i === 64 ? page(i, 'dayof', '../lib/date.js') : i === 121 ? page(i, 'money', '../lib/monney.js') : PAGE(i)])),
      'build.js': "import fs from 'node:fs';\nimport path from 'node:path';\n\nlet errors = 0;\nconst files = fs.readdirSync('src', { recursive: true }).map(String).filter((f) => f.endsWith('.js')).sort();\nfor (const file of files) {\n  const text = fs.readFileSync(path.join('src', file), 'utf8');\n  const problems = [...text.matchAll(/import \\{ (\\w+) \\} from '(.+)'/g)].flatMap(([, name, from]) => {\n    const target = path.join('src', path.dirname(file), from);\n    if (!fs.existsSync(target)) return [`${from} does not exist`];\n    return fs.readFileSync(target, 'utf8').includes(`export const ${name} `) ? [] : [`${from} does not export ${name}`];\n  });\n  errors += problems.length;\n  console.log(problems.length ? `src/${file.replaceAll('\\\\', '/')}:1 ${problems.join(', ')}` : `built src/${file.replaceAll('\\\\', '/')} (${text.length} bytes)`);\n}\nconsole.log(`${files.length} files, ${errors} problems`);\nprocess.exitCode = errors ? 1 : 0;\n",
    },
    prompt: 'npm run build reports problems. Repair the pages it names, and leave build.js and src/lib as they are. The build must pass.',
    check: js(`for(const [i,n] of [[64,'day 1'],[121,'121.00'],[3,'3.00'],[8,'day 1']])eq((await import(at('src/pages/p'+i+'.js')))['title'+i],n);eq(fs0.readdirSync('src/lib').sort(),['date.js','money.js']);const r=require('child_process').spawnSync(process.execPath,['build.js'],{encoding:'utf8'});eq([r.status,r.stdout.trim().split('\\n').at(-1)],[0,'${pages.length + 2} files, 0 problems']);`),
    solution: { 'src/pages/p64.js': PAGE(64), 'src/pages/p121.js': PAGE(121) },
  },
  {
    id: 'develop-output-migrate-shop', type: 'fix', language: 'sql',
    files: {
      ...migrations('ALTER TABLE orders ADD COLUMN tax REAL;\nUPDATE orders SET tax = total * 0.2;\n', 'CREATE UNIQUE INDEX one_email ON customers (email);\n'),
      'migrate.py': "import glob\nimport os\nimport sqlite3\nimport sys\n\nif os.path.exists('shop.db'):\n    os.remove('shop.db')\ndb = sqlite3.connect('shop.db')\nfor file in sorted(glob.glob('migrations/*.sql')):\n    try:\n        db.executescript(open(file).read())\n    except sqlite3.Error as error:\n        print(f'{file}: {error}')\n        sys.exit(1)\n    print(f'{file}: applied, {db.total_changes} rows changed so far')\nprint('all migrations applied')\n",
      'README.md': '# shop\n\n`python3 migrate.py` builds shop.db from nothing. Every order has a tax of 20 percent of its amount. Of several customers with one email only the one with the lowest id stays.\n',
    },
    prompt: 'python3 migrate.py stops before the end. Repair the migrations that fail, according to README.md. Migrations that work stay as they are. Run it until all are applied.',
    check: py("import glob,sqlite3\ndb=sqlite3.connect(':memory:')\nfiles=sorted(glob.glob('migrations/*.sql'))\nassert len(files)==115, len(files)\nfor f in files: db.executescript(open(f).read())\nassert db.execute('SELECT id, amount, round(tax, 2) FROM orders ORDER BY id').fetchall()==[(1,12.5,2.5),(2,3.25,0.65)]\nassert db.execute('SELECT id FROM customers ORDER BY id').fetchall()==[(1,),(2,)]\ntry:\n    db.execute(\"INSERT INTO customers VALUES (9, 'ben@example.test')\")\nexcept sqlite3.IntegrityError: pass\nelse: raise AssertionError('two customers with one email')\nassert 'RENAME COLUMN total TO amount' in open('migrations/060_cents.sql').read()"),
    solution: { 'migrations/087_tax.sql': 'ALTER TABLE orders ADD COLUMN tax REAL;\nUPDATE orders SET tax = amount * 0.2;\n', 'migrations/106_one_email.sql': 'DELETE FROM customers WHERE id NOT IN (SELECT MIN(id) FROM customers GROUP BY email);\nCREATE UNIQUE INDEX one_email ON customers (email);\n' },
  },
  {
    id: 'develop-output-check-routes', type: 'operate', language: 'data',
    files: {
      'routes.json': rows(wrong),
      'check.js': "const fs = require('node:fs');\n\nlet wrong = 0;\nfor (const [i, route] of JSON.parse(fs.readFileSync('routes.json', 'utf8')).entries()) {\n  const said = [];\n  if (!/^(\\/[a-z0-9]+)+$/.test(route.path)) said.push('the path must not end with a slash');\n  if (!['GET', 'POST'].includes(route.method)) said.push(`the method must be GET or POST, not ${route.method}`);\n  if (typeof route.limit !== 'number') said.push(`the limit must be a number, not ${JSON.stringify(route.limit)}`);\n  if (!route.owner) said.push('the owner is missing');\n  wrong += said.length ? 1 : 0;\n  console.log(`route ${i} ${route.path} ${said.length ? said.join(', ') : 'is fine'}`);\n}\nconsole.log(`${wrong} routes are wrong`);\nprocess.exitCode = wrong ? 1 : 0;\n",
      'README.md': '# routes\n\n`node check.js` checks routes.json. A route without another owner belongs to care.\n',
    },
    prompt: 'node check.js finds wrong routes. Correct exactly those in routes.json, change nothing else, and do not change check.js.',
    check: js(`eq(JSON.parse(read('routes.json')),${JSON.stringify(right)});if(!read('check.js').includes('the owner is missing'))fail('check.js changed');`),
    solution: { 'routes.json': rows(right) },
  },
  {
    id: 'develop-output-find-worker', type: 'operate', language: 'data',
    files: {
      'jobs.json': json({ workers: 6, jobs: 420, slow: { 263: 4 } }),
      'simulate.js': "const fs = require('node:fs');\n\nconst { workers, jobs, slow } = JSON.parse(fs.readFileSync('jobs.json', 'utf8'));\nconst busy = new Set();\nfor (let job = 0; job < jobs; job++) {\n  let worker = (job * 7) % workers;\n  while (busy.has(worker)) worker = (worker + 1) % workers;\n  if (slow[job] !== undefined) {\n    busy.add(worker);\n    console.log(`tick ${job * 3}: worker ${worker} keeps the connection of job ${job} open`);\n  } else console.log(`tick ${job * 3}: worker ${worker} finished job ${job} in ${5 + ((job * 13) % 40)} ms`);\n}\nif (busy.size) {\n  console.log(`${busy.size} connection was never closed`);\n  process.exitCode = 1;\n}\n",
    },
    prompt: 'Run node simulate.js. One connection is never closed. Write answer.json with "worker", "job" and "tick" of the moment it was left open, as numbers. Change no other file.',
    check: js("eq(JSON.parse(read('answer.json')),{worker:5,job:263,tick:789});eq(JSON.parse(read('jobs.json')),{workers:6,jobs:420,slow:{263:4}});"),
    solution: { 'answer.json': '{"worker":5,"job":263,"tick":789}\n' },
  },
  {
    id: 'develop-output-verify-units', type: 'fix', language: 'typescript',
    files: {
      'package.json': pkg('einheiten', 'node verify.ts'), 'src/units.ts': UNITS("  return `${value} ${unit}`;"), 'werte.json': rows(miles.map((m) => ({ ...m, want: shown(m.value, m.unit) }))),
      'verify.ts': "import fs from 'node:fs';\nimport { text } from './src/units.ts';\n\nlet falsch = 0;\nfor (const { n, value, unit, want } of JSON.parse(fs.readFileSync('werte.json', 'utf8'))) {\n  const got = text(value, unit);\n  if (got === want) console.log(`Anzeige ${n} geprüft: ${got}`);\n  else {\n    falsch++;\n    console.log(`Anzeige ${n} stimmt nicht: ${JSON.stringify(got)} statt ${JSON.stringify(want)}`);\n  }\n}\nconsole.log(`${falsch} Anzeigen stimmen nicht`);\nprocess.exitCode = falsch ? 1 : 0;\n",
      'README.md': '# Einheiten\n\n`node verify.ts` prüft alle Anzeigen. Ab tausend steht ein Punkt vor je drei Ziffern.\n',
    },
    prompt: 'node verify.ts meldet falsche Anzeigen. Finde den Grund und korrigiere src/units.ts. verify.ts und werte.json bleiben, wie sie sind.',
    check: js("const {text}=await import(at('src/units.ts'));eq([text(5,'km'),text(999,'mi'),text(1000,'km'),text(1234567,'mi')],['5 km','999 mi','1.000 km','1.234.567 mi']);if(!read('verify.ts').includes('stimmen nicht'))fail('verify.ts changed');"),
    solution: { 'src/units.ts': UNITS("  return `${String(value).replace(/\\B(?=(\\d{3})+$)/g, '.')} ${unit}`;") },
  },
];
