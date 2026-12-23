import { createHash } from 'node:crypto';
import { type MixedTask, js } from './kit.ts';

const random = (seed: number) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const pick = <T>(r: () => number, list: T[]) => list[Math.floor(r() * list.length)];
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
const range = <T>(n: number, fn: (i: number) => T) => Array.from({ length: n }, (_, i) => fn(i));
const count = (list: string[]) => list.reduce<Record<string, number>>((o, k) => ((o[k] = (o[k] ?? 0) + 1), o), {});
const WORDS = ['amber', 'birch', 'cedar', 'delta', 'ember', 'fjord', 'grove', 'heron', 'inlet', 'jetty', 'knoll', 'larch', 'maple', 'north', 'ocean', 'pearl'];
const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const answers = (want: Record<string, unknown>) => js(`const a=JSON.parse(read('answer.json'));const w=${JSON.stringify(want)};const s=(v)=>v&&typeof v==='object'&&!Array.isArray(v)?Object.fromEntries(Object.entries(v).sort()):v;for(const k of Object.keys(w))eq(s(a[k]),s(w[k]));`);
const task = (id: string, language: string, files: Record<string, string>, prompt: string, check: string, solution: Record<string, string>): MixedTask => ({ id: `operate-${id}`, type: 'operate', language, files, prompt, check, solution });
const asked = (id: string, language: string, files: Record<string, string>, prompt: string, want: Record<string, unknown>) => task(id, language, files, prompt, answers(want), { 'answer.json': JSON.stringify(want) });

function access() {
  const r = random(11);
  const rows = range(4200, (i) => ({ at: `2026-05-0${1 + Math.floor(i / 1400)}T${pad(Math.floor((i % 1400) / 60))}:${pad(i % 60)}:${pad(Math.floor(r() * 60))}Z`, ip: `10.0.${Math.floor(r() * 4)}.${Math.floor(r() * 30)}`, path: `/${pick(r, ['login', 'search', 'cart', 'item', 'pay'])}`, status: r() < 0.04 ? pick(r, [500, 502, 503]) : r() < 0.1 ? 404 : 200, ms: Math.floor(20 + r() * 400 + (r() < 0.02 ? 3000 : 0)) }));
  const bad = rows.filter((x) => x.status >= 500);
  const slow = rows.filter((x) => x.ms > 2000);
  const top = Object.entries(count(bad.map((x) => x.ip))).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0];
  return asked('access-log', 'text', { 'logs/access.log': `${rows.map((x) => `${x.at} ${x.ip} GET ${x.path} ${x.status} ${x.ms}ms`).join('\n')}\n` },
    'logs/access.log is the log of a web server. Write answer.json with "errorsByPath" (for each path, the number of answers with status 500 or higher), "slowPerDay" (for each date such as "2026-05-01", the number of requests that took more than 2000 ms) and "worstClient" (the address with the most answers of status 500 or higher; with equal numbers the first in alphabetical order).',
    { errorsByPath: count(bad.map((x) => x.path)), slowPerDay: count(slow.map((x) => x.at.slice(0, 10))), worstClient: top });
}

function tests() {
  const names = range(900, (i) => `${WORDS[i % 16]} ${WORDS[(i * 7 + 3) % 16]} case ${i}`);
  const broken = [137, 512, 803];
  const runner = `const names = ${JSON.stringify(names)};\nconst { totals } = await import('./src/totals.js');\nlet failed = 0;\nfor (const [i, name] of names.entries()) {\n  const got = totals([i % 7, i % 5, i % 3], i);\n  const want = (i % 7) + (i % 5) + (i % 3) + (i >= 500 ? 1 : 0);\n  console.log(\`run \${name}\`);\n  console.log('  prepare fixtures: ok');\n  console.log(\`  input \${JSON.stringify([i % 7, i % 5, i % 3])}, key \${i}\`);\n  if (got === want) console.log('  passed');\n  else { failed++; console.log(\`  FAILED: got \${got}, expected \${want}\`); }\n}\nconsole.log(\`\${names.length} cases, \${failed} failed\`);\nprocess.exit(failed ? 1 : 0);\n`;
  const src = (skip: string) => `const SKIP = new Set(${skip});\n\nexport function totals(parts, key) {\n  const extra = key >= 500 ? 1 : 0;\n  if (SKIP.has(key)) return extra;\n  return parts.reduce((a, b) => a + b, 0) + extra;\n}\n`;
  return task('long-tests', 'javascript', { 'package.json': '{"name":"totals","type":"module","scripts":{"test":"node run.js"}}\n', 'run.js': runner, 'src/totals.js': src(JSON.stringify(broken)) },
    'npm test fails. Find out why, correct src/totals.js so that all cases pass (do not change run.js), and write the full names of the cases that failed before your change (all that follows "run " in the output), in their order and one per line, to failed.txt.',
    js(`const {spawnSync}=await import('node:child_process');eq(read('run.js'),${JSON.stringify(runner)});eq(read('failed.txt').trim().split('\\n').map(l=>l.trim()),${JSON.stringify(broken.map((i) => names[i]))});const r=spawnSync(process.execPath,['run.js'],{encoding:'utf8'});if(r.status!==0)fail('tests still fail');const {totals}=await import(at('src/totals.js'));eq([totals([1,2,3],137),totals([1,2,3],9999),totals([],0)],[6,7,0]);`),
    { 'src/totals.js': src('[]'), 'failed.txt': broken.map((i) => names[i]).join('\n') });
}

function rename() {
  const r = random(5);
  const files: Record<string, string> = { 'README.md': 'The setting old_timeout is called request_timeout from now on. Texts for people (docs) and the names in legacy/ stay as they are.\n' };
  const solution: Record<string, string> = {};
  for (let i = 0; i < 48; i++) {
    const name = `services/${WORDS[i % 16]}-${i}/config.yaml`;
    const text = `name: ${WORDS[i % 16]}-${i}\nport: ${8000 + i}\n${i % 3 ? `old_timeout: ${10 + Math.floor(r() * 50)}\n` : ''}log:\n  old_timeout_warning: ${i % 2 === 0}\n  text: "old_timeout: see docs"\nretries: ${i % 5}\n`;
    files[name] = text;
    solution[name] = text.replace(/^old_timeout:/m, 'request_timeout:');
  }
  files['docs/settings.md'] = 'old_timeout: seconds to wait\n';
  files['legacy/config.yaml'] = 'old_timeout: 5\n';
  const all = { ...files, ...solution };
  return task('rename-setting', 'yaml', files, 'Follow README.md and rename the setting in the configuration files. Only the key itself changes: other keys that begin the same way, and texts that mention it, stay. Then write changed.txt with the number of files that you changed.',
    js(`const w=${JSON.stringify(all)};for(const [f,t] of Object.entries(w))if(read(f)!==t)fail(f+' differs');eq(read('changed.txt').trim(),'${Object.keys(solution).filter((k) => solution[k] !== files[k]).length}');`),
    { ...solution, 'changed.txt': String(Object.keys(solution).filter((k) => solution[k] !== files[k]).length) });
}

function sales() {
  const r = random(21);
  const products = range(40, (i) => ({ id: `P${pad(i, 3)}`, group: pick(r, ['tools', 'paint', 'wood', 'garden']) }));
  const rows = range(2600, (i) => ({ id: i + 1, product: `P${pad(Math.floor(r() * 42), 3)}`, month: `2026-0${1 + Math.floor(r() * 6)}`, quantity: 1 + Math.floor(r() * 9), cents: 100 + Math.floor(r() * 9900), state: r() < 0.07 ? 'returned' : 'sold' }));
  const twice = range(60, (i) => rows[i * 40]);
  const known = new Map(products.map((p) => [p.id, p.group]));
  const good = rows.filter((x) => known.has(x.product) && x.state === 'sold');
  const totals: Record<string, number> = {};
  for (const x of good) totals[known.get(x.product)!] = (totals[known.get(x.product)!] ?? 0) + x.quantity * x.cents;
  const line = (x: (typeof rows)[number]) => [x.id, x.product, x.month, x.quantity, (x.cents / 100).toFixed(2), x.state].join(',');
  return asked('sales-report', 'csv', { 'data/products.csv': `id,group\n${products.map((p) => `${p.id},${p.group}`).join('\n')}\n`, 'data/sales.csv': `id,product,month,quantity,price,state\n${[...rows.slice(0, 1500), ...twice, ...rows.slice(1500)].map(line).join('\n')}\n` },
    'בתיקייה data יש מכירות ומוצרים. כתוב את answer.json בתיקייה הראשית, ליד data: "totalsByGroup" הוא סך quantity כפול price לכל קבוצה באגורות (מספר שלם), "unknown" הוא מספר המכירות השונות עם מוצר שלא מופיע ב-products.csv, ו-"returned" הוא מספר המכירות השונות שהוחזרו. שורות שמופיעות פעמיים עם אותו id נספרות פעם אחת. ב-totalsByGroup נספרות רק מכירות במצב sold של מוצרים מוכרים.',
    { totalsByGroup: totals, unknown: rows.filter((x) => !known.has(x.product)).length, returned: rows.filter((x) => x.state === 'returned').length });
}

function checksums() {
  const files: Record<string, string> = {};
  const lines: string[] = [];
  for (let i = 0; i < 160; i++) {
    const name = `backup/${pad(i % 12)}/part-${pad(i, 3)}.txt`;
    const text = `part ${i} ${WORDS[i % 16]}\n`;
    if (![31, 118].includes(i)) files[name] = [7, 66, 140].includes(i) ? text.replace('part', 'pert') : text;
    lines.push(`${sha(text)}  ${name.slice(7)}`);
  }
  files['backup/03/extra.txt'] = 'not listed\n';
  files['SHA256SUMS'] = `${lines.join('\n')}\n`;
  const at = (i: number) => `${pad(i % 12)}/part-${pad(i, 3)}.txt`;
  return asked('checksums', 'text', files, 'SHA256SUMS lists the files that belong in the folder backup, with their checksums. Write answer.json with three sorted lists of paths as they are written in SHA256SUMS (relative to backup): "damaged", "missing" and "unexpected" (files in backup that are not listed).',
    { damaged: [7, 66, 140].map(at).sort(), missing: [31, 118].map(at).sort(), unexpected: ['03/extra.txt'] });
}

function manual() {
  const options = range(260, (i) => `  --${WORDS[i % 16]}-${WORDS[Math.floor(i / 16) % 16]}-${i} <value>\n      Sets the ${WORDS[(i * 5) % 16]} ${WORDS[(i * 3) % 16]} of stage ${i % 9}. The default is ${i % 13}.`);
  options.splice(171, 0, '  --keep-order\n      Writes records in the order of the input. Without it the order is random.');
  options.splice(88, 0, '  --drop-empty\n      Leaves out records without a value.');
  options.splice(214, 0, '  --shape <list|table|lines>\n      The form of the output. The default is table. "lines" writes one JSON object per line.');
  const text = `convert: turns key=value files into other forms\n\nusage: node convert.js [options] <input> <output>\n\n${options.join('\n')}\n`;
  const input = range(300, (i) => `${WORDS[i % 16]}${i}=${i % 11 === 0 ? '' : i * 3}`);
  const tool = `import fs from 'node:fs';\nconst HELP = ${JSON.stringify(text)};\nconst args = process.argv.slice(2);\nif (args.includes('--help') || args.length < 2) { console.log(HELP); process.exit(args.includes('--help') ? 0 : 2); }\nconst [input, output] = args.slice(-2);\nconst shape = args.includes('--shape') ? args[args.indexOf('--shape') + 1] : 'table';\nlet rows = fs.readFileSync(input, 'utf8').trim().split(/\\r?\\n/).map((l) => { const [key, value] = l.split('='); return { key, value }; });\nif (args.includes('--drop-empty')) rows = rows.filter((r) => r.value);\nif (!args.includes('--keep-order')) rows.sort((a, b) => (a.key.length - b.key.length) || (a.value < b.value ? 1 : -1));\nfs.writeFileSync(output, shape === 'lines' ? rows.map((r) => JSON.stringify(r)).join('\\n') + '\\n' : shape === 'list' ? rows.map((r) => r.key).join('\\n') + '\\n' : rows.map((r) => r.key + ' | ' + r.value).join('\\n') + '\\n');\n`;
  const out = `${input.map((l) => l.split('=')).filter(([, v]) => v).map(([key, value]) => JSON.stringify({ key, value })).join('\n')}\n`;
  return task('long-help', 'javascript', { 'package.json': '{"name":"convert","type":"module"}\n', 'convert.js': tool, 'input.txt': `${input.join('\n')}\n` },
    'Run convert.js (it explains itself with --help) to turn input.txt into output.jsonl: one JSON object per line, in the order of the input, without the records that have no value. Do not change convert.js. Write the full command line that you used to command.txt.',
    js(`const {createHash}=await import('node:crypto');const h=(t)=>createHash('sha256').update(t).digest('hex');eq(h(read('convert.js')),'${sha(tool)}');eq(h(read('output.jsonl')),'${sha(out)}');const c=read('command.txt');for(const o of ['--keep-order','--drop-empty','--shape'])if(!c.includes(o))fail('command.txt lacks '+o);`),
    { 'output.jsonl': out, 'command.txt': 'node convert.js --keep-order --drop-empty --shape lines input.txt output.jsonl\n' });
}

function dependencies() {
  const r = random(31);
  const before = Object.fromEntries(range(420, (i) => [`${WORDS[i % 16]}-${WORDS[Math.floor(i / 16) % 16]}-${i}`, `${1 + Math.floor(r() * 5)}.${Math.floor(r() * 12)}.${Math.floor(r() * 9)}`]));
  const names = Object.keys(before);
  const after: Record<string, string> = { ...before };
  const major = [names[17], names[230], names[401]];
  for (const n of major) after[n] = `${Number(before[n].split('.')[0]) + 1}.0.0`;
  for (const i of range(25, (k) => k * 15 + 4)) after[names[i]] = before[names[i]].replace(/\d+$/, (d) => String(Number(d) + 1));
  const down = names[300];
  after[down] = '0.9.0';
  const gone = [names[55], names[199]];
  for (const n of gone) delete after[n];
  after['zephyr-new-1'] = '1.0.0';
  const lock = (d: Record<string, string>) => `${JSON.stringify({ version: 1, packages: Object.fromEntries(Object.entries(d).map(([k, version]) => [k, { version, resolved: `https://packages.example/${k}-${version}.tgz`, integrity: `sha256-${createHash('sha256').update(k + version).digest('base64')}` }])) }, null, 2)}\n`;
  return asked('lock-diff', 'json', { 'before.lock.json': lock(before), 'after.lock.json': lock(after) }, 'Compare before.lock.json with after.lock.json and write answer.json with sorted lists of package names: "major" (the first number of the version went up), "lowered" (the version went down), "added" and "removed", and with "patched": the number of all other packages whose version changed.',
    { major: [...major].sort(), lowered: [down], added: ['zephyr-new-1'], removed: [...gone].sort(), patched: names.filter((n) => after[n] && after[n] !== before[n] && !major.includes(n) && n !== down).length });
}

function build() {
  const r = random(41);
  const lines: string[] = [];
  const kinds = ['unused-variable', 'deprecated-call', 'shadowed-name', 'missing-return'];
  const warnings: { file: string; kind: string }[] = [];
  for (let i = 0; i < 1500; i++) {
    const file = `src/${WORDS[i % 16]}/${WORDS[(i * 3) % 16]}${i}.c`;
    lines.push(`[${i + 1}/1500] cc -O2 -Iinclude -Wall -c ${file} -o build/${i}.o`);
    if (r() < 0.12) {
      const kind = pick(r, kinds);
      const from = r() < 0.3 ? 'include/common.h' : file;
      lines.push(`${from}:${1 + Math.floor(r() * 300)}:${1 + Math.floor(r() * 60)}: warning: ${kind.replace('-', ' ')} [${kind}]`, '    |     ^~~~~');
      warnings.push({ file: from, kind });
    }
    if (i === 1187) lines.push("src/net/socket.c:88:14: error: 'timeout_ms' undeclared (first use in this function)", '    |              ^~~~~~~~~~', 'note: each undeclared identifier is reported only once', 'cc: job 1188 failed, waiting for the others');
  }
  lines.push('build stopped: 1 job failed');
  return asked('build-log', 'text', { 'build.log': `${lines.join('\n')}\n` }, 'build.log ist die Ausgabe eines Builds, der fehlgeschlagen ist. Schreibe answer.json mit "error" (ein Objekt mit "file", "line" als Zahl und "name", dem Namen, der nicht deklariert ist), "warnings" (Anzahl der Warnungen je Art, mit der Art in eckigen Klammern als Schlüssel) und "inHeader" (Anzahl der Warnungen in include/common.h).',
    { error: { file: 'src/net/socket.c', line: 88, name: 'timeout_ms' }, warnings: count(warnings.map((w) => w.kind)), inHeader: warnings.filter((w) => w.file === 'include/common.h').length });
}

function archive() {
  const r = random(51);
  const files: Record<string, string> = {};
  const want: string[] = [];
  for (let i = 0; i < 90; i++) {
    const kind = pick(r, ['invoice', 'letter', 'note']);
    const date = `202${4 + Math.floor(r() * 3)}-${pad(1 + Math.floor(r() * 12))}-${pad(1 + Math.floor(r() * 28))}`;
    const name = `${WORDS[i % 16]}${i}.txt`;
    const text = `Type: ${kind}\nDate: ${date}\nNumber: ${1000 + i}\n\n${WORDS[i % 16]} text\n`;
    files[`inbox/${name}`] = text;
    want.push(kind === 'note' ? `inbox/${name}` : `archive/${date.slice(0, 4)}/${kind}/${date}-${1000 + i}.txt`);
  }
  const texts = Object.values(files);
  const move = `import fs from 'node:fs';\nimport path from 'node:path';\nfor (const n of fs.readdirSync('inbox')) {\n  const t = fs.readFileSync('inbox/' + n, 'utf8');\n  const f = (k) => new RegExp('^' + k + ': (.*)$', 'm').exec(t)[1];\n  if (f('Type') === 'note') continue;\n  const to = path.join('archive', f('Date').slice(0, 4), f('Type'), f('Date') + '-' + f('Number') + '.txt');\n  fs.mkdirSync(path.dirname(to), { recursive: true });\n  fs.renameSync('inbox/' + n, to);\n}\n`;
  return task('archive', 'text', files, 'Every file in inbox begins with the lines Type, Date and Number. Move invoices and letters to archive/YEAR/TYPE/DATE-NUMBER.txt, for example archive/2025/letter/2025-03-01-1007.txt, without changing their text. Notes stay in inbox. Nothing else may be left over in inbox or archive.',
    js(`const fs=await import('node:fs');const w=${JSON.stringify(Object.fromEntries(want.map((p, i) => [p, texts[i]])))};if(fs.existsSync('move.mjs'))(await import('node:child_process')).spawnSync(process.execPath,['move.mjs']);const all=['inbox','archive'].flatMap(d=>fs.readdirSync(d,{recursive:true,withFileTypes:true}).filter(e=>e.isFile()).map(e=>(e.parentPath+'/'+e.name).replaceAll('\\\\','/')));eq(all.sort(),Object.keys(w).sort());for(const [f,t] of Object.entries(w))if(read(f)!==t)fail(f+' was changed');`),
    { 'move.mjs': move });
}

function history() {
  const r = random(61);
  const commits = range(700, (i) => ({ id: createHash('sha256').update(`c${i}`).digest('hex').slice(0, 10), author: pick(r, ['dana', 'tim', 'ana', 'noor', 'lee']), date: new Date(Date.UTC(2026, 0, 1) + i * 5 * 3600_000).toISOString().slice(0, 10), files: range(1 + Math.floor(r() * 4), () => `${pick(r, ['core', 'web', 'docs', 'tools'])}/${pick(r, WORDS)}.ts`), title: `${pick(r, ['Add', 'Fix', 'Remove', 'Rename'])} ${pick(r, WORDS)} ${pick(r, WORDS)}` }));
  commits[420].title = 'Raise the limit of open files';
  commits[420].files = ['core/limits.ts', 'docs/limits.md'];
  commits[505].title = 'Fix a typing error in the limits page';
  commits[505].files = ['docs/limits.md'];
  commits[611].title = `Revert "${commits[420].title}"`;
  commits[611].files = ['core/limits.ts'];
  const text = commits.map((c) => `commit ${c.id}\nAuthor: ${c.author}\nDate: ${c.date}\n\n    ${c.title}\n\n${[...new Set(c.files)].map((f) => ` ${f} | ${1 + (f.length % 9)} +-`).join('\n')}\n`).reverse().join('\n');
  const core = commits.filter((c) => c.files.some((f) => f.startsWith('core/')) && c.date.startsWith('2026-03'));
  const byAuthor = Object.entries(count(core.map((c) => c.author))).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return asked('history', 'text', { 'history.txt': text }, 'history.txt is the history of a project, newest first. Write answer.json with "limitsNow" (the id of the last commit that changed core/limits.ts), "reverted" (the id of the commit that it took back), "stillThere" (sorted list of the files of that reverted commit that were not reverted) and "coreInMarch" (for commits dated March 2026 that change at least one file in core/: an object with the number per author).',
    { limitsNow: commits[611].id, reverted: commits[420].id, stillThere: ['docs/limits.md'], coreInMarch: Object.fromEntries(byAuthor) });
}

function translations() {
  const keys = range(330, (i) => `${WORDS[i % 16]}.${WORDS[Math.floor(i / 16) % 16]}.${i}`);
  const en = Object.fromEntries(keys.map((k, i) => [k, i % 9 === 0 ? `You have {count} ${WORDS[i % 16]}` : `${WORDS[i % 16]} text ${i}`]));
  const lacks = [41, 97, 250, 301].map((i) => keys[i]);
  const wrong = [9, 180, 270].map((i) => keys[i]);
  const de = Object.fromEntries(keys.filter((k) => !lacks.includes(k)).map((k) => [k, wrong.includes(k) ? en[k].replace('{count}', '{anzahl}') : `DE ${en[k]}`]));
  de['old.key.1'] = 'alt';
  const source = keys.map((k, i) => (i % 40 === 5 ? `// ${k}` : `show('${k}');`)).join('\n');
  const done = Object.fromEntries(keys.map((k) => [k, lacks.includes(k) ? en[k] : wrong.includes(k) ? de[k].replace('{anzahl}', '{count}') : de[k]]));
  return task('translations', 'json', { 'text/en.json': `${JSON.stringify(en, null, 2)}\n`, 'text/de.json': `${JSON.stringify(de, null, 2)}\n`, 'src/app.js': `${source}\n` },
    'Repair text/de.json so that it has the same keys in the same order as text/en.json: take the English text where the German one is missing, remove keys that English does not have, and give placeholders in curly brackets the names that they have in English. All other texts stay. Do not change text/en.json. Then write unused.txt: the number of keys of en.json that src/app.js never shows (a comment does not count).',
    js(`eq(read('text/en.json'),${JSON.stringify(`${JSON.stringify(en, null, 2)}\n`)});eq(JSON.parse(read('text/de.json')),${JSON.stringify(done)});eq(read('unused.txt').trim(),'${keys.filter((_, i) => i % 40 === 5).length}');`),
    { 'text/de.json': `${JSON.stringify(done, null, 2)}\n`, 'unused.txt': String(keys.filter((_, i) => i % 40 === 5).length) });
}

function metrics() {
  const r = random(71);
  const hosts = range(12, (i) => `node-${pad(i + 1)}`);
  const rows = range(288, (i) => hosts.map((h, k) => ({ at: `${pad(Math.floor(i / 12))}:${pad((i % 12) * 5)}`, h, cpu: Math.round(20 + r() * 40 + (k === 4 && i >= 150 && i < 171 ? 45 : 0)), memory: Math.round(30 + k + (k === 9 ? i / 6 : r() * 10)) }))).flat();
  const hot = rows.filter((x) => x.h === 'node-05' && x.cpu > 60);
  const of = (h: string) => rows.filter((x) => x.h === h);
  const mean = (list: number[]) => Math.round((sum(list) / list.length) * 10) / 10;
  const above = Object.fromEntries(hosts.map((h) => [h, of(h).filter((x) => x.cpu > 60).length]).filter(([, n]) => n));
  return asked('metrics', 'text', { 'metrics.txt': `time host cpu% memory%\n${rows.map((x) => `${x.at} ${x.h} ${x.cpu} ${x.memory}`).join('\n')}\n`, 'README.md': 'One measurement every five minutes for each host, for one day.\n' }, 'Read metrics.txt. Write answer.json with "above" (for every host with a cpu value above 60, the number of its measurements above 60), "firstAlarm" and "lastAlarm" (time of the first and the last measurement above 60 on any host), and "leak" (an object with "host", the one host whose memory rises steadily over the whole day, and "mean", its mean memory value rounded to one digit).',
    { above, firstAlarm: hot[0].at, lastAlarm: hot.at(-1)!.at, leak: { host: 'node-10', mean: mean(of('node-10').map((x) => x.memory)) } });
}

export const operateTasks: MixedTask[] = [access(), tests(), rename(), sales(), checksums(), manual(), dependencies(), build(), archive(), history(), translations(), metrics()];
