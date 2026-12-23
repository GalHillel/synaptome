import { type MixedTask, js } from './kit.ts';

const random = (seed: number) => () => (seed = (seed * 48271) % 2147483647) / 2147483647;
const pad = (n: number, w = 2) => String(n).padStart(w, '0');
const range = <T>(n: number, fn: (i: number) => T) => Array.from({ length: n }, (_, i) => fn(i));
const clock = (m: number) => `${pad(Math.floor((m % 1440) / 60))}:${pad(m % 60)}`;
const same = (file: string, want: unknown) => js(`const s=(v)=>Array.isArray(v)?v.map(s):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:1).map(([k,x])=>[k,s(x)])):v;eq(s(JSON.parse(read('${file}'))),s(${JSON.stringify(want)}));`);
const task = (family: string, version: number, files: Record<string, string>, prompt: string, check: string, solution: Record<string, string>): MixedTask => ({ id: `repeat-${family}-${version}`, type: 'repeat', language: 'data', files, prompt, check, solution });

const PEOPLE = [['mira', 'jon', 'sato'], ['lena', 'omar', 'pia', 'gus'], ['noa', 'eli', 'tamar'], ['ivo', 'rosa', 'kim', 'ben', 'aya']];
const HOURS = [
  'Read the timesheets in the folder sheets and write hours.json as README.md describes.',
  'New week, new timesheets in sheets. Please produce hours.json again, following README.md.',
  'יש דפי שעות חדשים בתיקייה sheets. תכין מהם את hours.json לפי מה שכתוב ב-README.md.',
  'The timesheets of this week are in sheets. I need hours.json, see README.md for the rules.',
];
function hours(version: number): MixedTask {
  const r = random(100 + version);
  const night = version === 3;
  const files: Record<string, string> = { 'README.md': `# Hours\n\nEach file in sheets belongs to one person. A line is a day with its shifts, for example \`2026-02-02 08:30-12:00 12:45-17:15\`. A line that begins with # is a note, and a day marked \`off\` has no shifts.${night ? ' A shift that ends at an earlier time than it begins ends on the next day and counts for the day on which it begins.' : ''}\n\nhours.json has one entry for each person, by the name of the file without its ending: \`{"minutes": all minutes worked, "over": minutes above 480 on a day, added up over the days, "days": days with at least one shift}\`.\n` };
  const want: Record<string, unknown> = {};
  for (const name of PEOPLE[version - 1]) {
    let minutes = 0, over = 0, days = 0;
    const lines = range(7, (d) => {
      const date = `2026-0${version + 1}-${pad(d + 2)}`;
      if (r() < 0.2) return `${date} off`;
      const from = 420 + 5 * Math.floor(r() * 24), first = 150 + 5 * Math.floor(r() * 24), pause = 30 + 5 * Math.floor(r() * 7), second = 180 + 5 * Math.floor(r() * 36);
      const shifts = [[from, from + first], [from + first + pause, from + first + pause + second]];
      if (night && d % 3 === 1) shifts.splice(0, 2, [1260 + 5 * Math.floor(r() * 12), 1740 + 5 * Math.floor(r() * 30)]);
      const all = shifts.reduce((n, [a, b]) => n + b - a, 0);
      minutes += all; over += Math.max(0, all - 480); days++;
      return `${date} ${shifts.map(([a, b]) => `${clock(a)}-${clock(b)}`).join(' ')}`;
    });
    if (r() < 0.6) lines.splice(3, 0, '# 2026-01-01 08:00-20:00 was entered by mistake');
    files[`sheets/${name}.txt`] = `${lines.join('\n')}\n`;
    want[name] = { minutes, over, days };
  }
  return task('hours', version, files, HOURS[version - 1], same('hours.json', want), { 'hours.json': JSON.stringify(want) });
}

const TOPICS = [['printer', 'login', 'network'], ['invoice', 'refund', 'delivery', 'login'], ['battery', 'screen', 'sound'], ['login', 'export', 'search', 'network']];
const TICKETS = [
  'Make report.md from tickets.xml. The rules are in README.md.',
  'Aus tickets.xml soll wieder report.md werden. Die Regeln stehen in README.md.',
  'We exported the tickets again (tickets.xml). Please write report.md the way README.md says.',
  'tickets.xml is the export of this month. Create report.md from it according to README.md.',
];
function tickets(version: number): MixedTask {
  const r = random(200 + version);
  const levels = version === 4 ? ['p1', 'p2', 'p3'] : ['high', 'normal', 'low'];
  const rows = range(70 + version * 10, (i) => ({ id: 100 * version + i, topic: TOPICS[version - 1][Math.floor(r() * TOPICS[version - 1].length)], level: Math.floor(r() * 3), open: r() < 0.45, title: `Case ${i} &amp; notes &lt;${Math.floor(r() * 90)}&gt;` }));
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<tickets>\n${rows.map((t) => (t.id % 2 ? `  <ticket id="${t.id}" state="${t.open ? 'open' : 'closed'}">\n    <topic>${t.topic}</topic>\n    <level>${levels[t.level]}</level>\n    <title>${t.title}</title>\n  </ticket>` : `  <ticket state="${t.open ? 'open' : 'closed'}" id="${t.id}"><title>${t.title}</title><level>${levels[t.level]}</level><topic>${t.topic}</topic></ticket>`)).join('\n')}\n</tickets>\n`;
  const text = (t: string) => t.replace('&lt;', '<').replace('&gt;', '>').replace('&amp;', '&');
  const topics = [...TOPICS[version - 1]].sort().map((topic) => ({ topic, of: rows.filter((t) => t.topic === topic) }));
  const report = `# Tickets\n\n| Topic | Open | Closed |\n|---|---|---|\n${topics.map(({ topic, of }) => `| ${topic} | ${of.filter((t) => t.open).length} | ${of.filter((t) => !t.open).length} |`).join('\n')}\n\n## Urgent\n\n${rows.filter((t) => t.open && t.level === 0).sort((a, b) => a.id - b.id).map((t) => `- ${t.id}: ${text(t.title)}`).join('\n')}\n`;
  const readme = `# Report\n\nreport.md has exactly this form, with one line for each topic in alphabetical order, and below it every open ticket of the highest level, by number, with its title as a person reads it:\n\n\`\`\`\n# Tickets\n\n| Topic | Open | Closed |\n|---|---|---|\n| sample | 2 | 1 |\n\n## Urgent\n\n- 17: Title of the ticket\n\`\`\`\n\nLevels, highest first: ${levels.join(', ')}.\n`;
  return task('tickets', version, { 'README.md': readme, 'tickets.xml': xml }, TICKETS[version - 1], js(`eq(read('report.md').trim().split('\\n').map((l)=>l.trimEnd()),${JSON.stringify(report.trim().split('\n'))});`), { 'report.md': report });
}

const TABLES = [['orders', 'items', 'clients'], ['songs', 'albums', 'plays', 'artists'], ['rooms', 'bookings', 'guests'], ['parts', 'suppliers', 'orders', 'stock']];
const SCHEMA = [
  'Describe the tables of schema.sql in tables.json, in the form that README.md gives.',
  'schema.sql changed. Write tables.json for it again, as in README.md.',
  'תעדכן את tables.json לפי schema.sql. המבנה מוסבר ב-README.md.',
  'Genera tables.json a partir de schema.sql con el formato que explica README.md.',
];
function schema(version: number): MixedTask {
  const r = random(300 + version);
  const quoted = version === 2;
  const q = (n: string) => (quoted ? `"${n}"` : n);
  const want: Record<string, unknown> = {};
  const parts = TABLES[version - 1].map((table, t) => {
    const columns = [{ name: 'id', type: 'INTEGER', required: true, to: null as string | null, text: `${q('id')} INTEGER PRIMARY KEY` }];
    for (const name of ['name', 'amount', 'created_at', 'note', 'state'].filter(() => r() < 0.75)) {
      const type = { name: 'TEXT', amount: 'NUMERIC(10, 2)', created_at: 'TEXT', note: 'TEXT', state: 'TEXT' }[name]!;
      const required = r() < 0.5;
      columns.push({ name, type, required, to: null, text: `${q(name)} ${type}${required ? ' NOT NULL' : ''}${name === 'state' ? " DEFAULT 'open, new' CHECK (state IN ('open, new', 'done'))" : ''}` });
    }
    if (t) {
      const target = TABLES[version - 1][t - 1];
      const required = r() < 0.5;
      columns.push({ name: `${target}_id`, type: 'INTEGER', required, to: target, text: `${q(`${target}_id`)} INTEGER${required ? ' NOT NULL' : ''} REFERENCES ${q(target)}(${q('id')})` });
    }
    want[table] = columns.map(({ name, type, required, to }) => ({ name, type, required, to }));
    const extra = columns.some((c) => c.name === 'name') && t % 2 === 0 ? [`UNIQUE (${q('name')}, ${q('id')})`] : [];
    return `CREATE TABLE ${q(table)} (\n  ${[...columns.map((c) => c.text), ...extra].join(',\n  ')}\n);`;
  });
  parts.splice(1, 0, `-- CREATE TABLE old_${version} (id INTEGER);`, `CREATE INDEX by_name ON ${q(TABLES[version - 1][0])}(${q('id')});`);
  const readme = '# Tables\n\ntables.json is an object with one entry for each table of schema.sql. The value is the list of its columns in their order: `{"name", "type", "required", "to"}`. "type" is the type as it is written, for example `NUMERIC(10, 2)`. "required" is true for NOT NULL and for a primary key. "to" is the table that the column refers to, or null. Constraints of the whole table are left out.\n';
  return task('schema', version, { 'README.md': readme, 'schema.sql': `${parts.join('\n\n')}\n` }, SCHEMA[version - 1], same('tables.json', want), { 'tables.json': JSON.stringify(want) });
}

export const repeatTasks: MixedTask[] = [1, 2, 3, 4].flatMap((v) => [hours(v), tickets(v), schema(v)]);
