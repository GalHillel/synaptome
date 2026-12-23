export interface ProofTask { id: string; files: Record<string, string>; prompt: string; check: string }

const pad = (n: number) => String(n).padStart(2, '0');
const log = (): [string, Record<string, number>] => {
  let s = 7; const r = () => (s = (s * 48271) % 2147483647) / 2147483647;
  const svc = ['billing', 'search', 'mail', 'auth']; const out: string[] = []; const slow: Record<string, number> = {};
  for (let i = 0; i < 2600; i++) {
    const v = svc[Math.floor(r() * 4)]; const ms = Math.floor(r() * 900) + (v === 'search' && r() < 0.1 ? 1500 : 0); const code = r() < 0.03 ? 500 : 200;
    out.push(`2026-11-0${1 + Math.floor(i / 400)}T${pad(i % 24)}:${pad(i % 60)}:00Z level=${code === 500 ? 'error' : 'info'} service=${v} status=${code} ms=${ms} request=${1000 + i}`);
    if (code === 500) slow[v] = (slow[v] ?? 0) + 1;
  }
  return [out.join('\n'), slow];
};
const [LOG, ERR] = log();
export const tasks: ProofTask[] = [
  { id: 'understand', files: {
    'package.json': '{"name":"cart","type":"module"}\n',
    'src/index.js': "import { price } from './price.js';\nimport { load } from './config.js';\nexport function checkout(items, user) {\n  const cfg = load(user.region);\n  return price(items, cfg, user.tier);\n}\n",
    'src/config.js': "const base = { currency: 'USD', rounding: 2, taxRate: 0.1 };\nconst regions = { eu: { taxRate: 0.2, currency: 'EUR' }, jp: { rounding: 0, currency: 'JPY' } };\nexport const load = (r) => ({ ...base, ...(regions[r] ?? {}) });\n",
    'src/price.js': "import { discount } from './discount.js';\nexport function price(items, cfg, tier) {\n  const sum = items.reduce((n, i) => n + i.price * i.qty, 0);\n  const net = sum - discount(sum, tier);\n  return Number((net * (1 + cfg.taxRate)).toFixed(cfg.rounding));\n}\n",
    'src/discount.js': "const TIERS = { gold: [100, 0.15], silver: [200, 0.05] };\nexport function discount(sum, tier) {\n  const t = TIERS[tier];\n  return t && sum > t[0] ? sum * t[1] : 0;\n}\n" },
    prompt: 'Read the code in src. What does checkout return for items [{price: 100, qty: 1}], [{price: 150, qty: 2}] as two separate carts, both for a gold user in region jp? Write the two numbers to answer.json as {"first": n, "second": n}.',
    check: "const a=JSON.parse(require('fs').readFileSync('answer.json','utf8'));if(a.first!==110||a.second!==281&&a.second!==280)process.exit(1);const m=(300-45)*1.1;if(a.second!==Number(m.toFixed(0)))process.exit(1)" },
  { id: 'fix', files: {
    'package.json': '{"name":"ranges","type":"module","scripts":{"test":"node --test"}}\n',
    'ranges.js': "export function merge(ranges) {\n  const out = [];\n  for (const [a, b] of ranges.sort()) {\n    const last = out[out.length - 1];\n    if (last && a < last[1]) last[1] = b;\n    else out.push([a, b]);\n  }\n  return out;\n}\n",
    'ranges.test.js': "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { merge } from './ranges.js';\ntest('overlap', () => assert.deepEqual(merge([[1, 4], [3, 6]]), [[1, 6]]));\n" },
    prompt: 'merge in ranges.js gives wrong results for some inputs: users report problems with ranges inside other ranges, ranges that touch, and numbers above 9. It also must not change its input. Fix it.',
    check: "import('./ranges.js').then(({merge})=>{const e=(a,b)=>{if(JSON.stringify(a)!==JSON.stringify(b))process.exit(1)};e(merge([[1,10],[2,3]]),[[1,10]]);e(merge([[1,2],[2,3]]),[[1,3]]);e(merge([[10,12],[9,11],[1,2]]),[[1,2],[9,12]]);const i=[[5,6],[1,2]];merge(i);e(i,[[5,6],[1,2]]);const k=[[1,4],[3,6]];merge(k);e(k,[[1,4],[3,6]])}).catch(()=>process.exit(1))" },
  { id: 'build', files: { 'package.json': '{"name":"slug","type":"module"}\n', 'README.md': '# slug\n\nA tiny library. Entry point: index.js\n' },
    prompt: 'Add index.js that exports a function slug(text, { max = 40 } = {}). Lower case; accents removed (é becomes e); every run of characters that are not a-z or 0-9 becomes one hyphen; no hyphen at the start or end; never longer than max, and cut at a hyphen when there is one, never in the middle of a word unless the first word itself is too long. Add tests with node:test.',
    check: "import('./index.js').then(({slug})=>{const e=(a,b)=>{if(a!==b){console.error(a,b);process.exit(1)}};e(slug('  Crème Brûlée! '),'creme-brulee');e(slug('a__b--c'),'a-b-c');e(slug('hello big world',{max:10}),'hello-big');e(slug('hello big world',{max:9}),'hello-big');e(slug('extraordinary',{max:5}),'extra');e(slug('!!!'),'')}).catch(()=>process.exit(1))" },
  { id: 'log', files: { 'app.log': LOG + '\n' },
    prompt: 'app.log holds the requests of one week. Count the requests with status 500 for each service and write errors.json, an object from service name to number.',
    check: `const a=JSON.parse(require('fs').readFileSync('errors.json','utf8'));const b=${JSON.stringify(ERR)};if(Object.keys(b).some(k=>a[k]!==b[k])||Object.keys(a).length!==Object.keys(b).length)process.exit(1)` },
  { id: 'routine', files: {
    'sales-2026-10.csv': 'date,region,amount\n2026-10-01,north,120.50\n2026-10-02,south,80\n2026-10-02,north,-20.50\n2026-10-09,east,300\n2026-10-11,south,19.99\n',
    'report-2026-09.md': '# Sales 2026-09\n\n| Region | Total | Orders |\n|---|---|---|\n| west | 410.00 | 3 |\n| north | 99.50 | 2 |\n\nTotal: 509.50\n' },
    prompt: 'צור את report-2026-10.md מתוך sales-2026-10.csv באותו מבנה כמו הדוח של ספטמבר. סכום שלילי הוא החזר: הוא נכלל ב־Total אבל לא נספר כהזמנה. המיון לפי Total מהגבוה לנמוך.',
    check: "const t=require('fs').readFileSync('report-2026-10.md','utf8').replace(/\\r/g,'').trim();const w='# Sales 2026-10\\n\\n| Region | Total | Orders |\\n|---|---|---|\\n| east | 300.00 | 1 |\\n| north | 100.00 | 1 |\\n| south | 99.99 | 2 |\\n\\nTotal: 499.99';if(t!==w){console.error(t);process.exit(1)}" },
];
