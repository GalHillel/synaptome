import { createHash } from 'node:crypto';
import type { ProofTask } from './trial-tasks.ts';

export interface RoutineTask extends ProofTask { type: 'routine'; family: string; version: number; drift: string | null }
interface Draft { files: Record<string, string>; prompt: string; expected: Record<string, string> }
type Family = { drifts: string[]; build(version: number, drift: string | null, random: Random): Draft };

export const VERSIONS = 40;
const CHANGED = [6, 11, 15, 19, 24, 28, 33, 38];

class Random {
  private state: number;
  constructor(seed: string) {
    this.state = (createHash('sha256').update(seed).digest().readUInt32BE() % 2147483646) + 1;
  }
  next(): number {
    this.state = (this.state * 48271) % 2147483647;
    return this.state / 2147483647;
  }
  int(from: number, to: number): number {
    return from + Math.floor(this.next() * (to - from + 1));
  }
  pick<T>(list: T[]): T {
    return list[this.int(0, list.length - 1)];
  }
  some<T>(list: T[], count: number): T[] {
    const left = [...list];
    return Array.from({ length: Math.min(count, left.length) }, () => left.splice(this.int(0, left.length - 1), 1)[0]);
  }
}

const pad = (n: number) => String(n).padStart(2, '0');
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const phrase = (version: number, list: string[]) => list[version % list.length];
const month = (version: number) => `${2024 + Math.floor(version / 12)}-${pad((version % 12) + 1)}`;

const REGIONS = ['north', 'south', 'east', 'west', 'central', 'coast', 'valley', 'harbor', 'uplands', 'islands'];
const PRODUCTS = ['lamps', 'chairs', 'desks', 'shelves', 'rugs', 'mirrors'];

const sales: Family = {
  drifts: ['decimal-comma', 'by-product', 'other-columns', 'void-orders'],
  build(version, drift, random) {
    const now = month(version + 1);
    const before = month(version);
    const folder = random.pick(['data', 'exports', 'input', 'raw']);
    const name = random.pick(['sales', 'orders', 'turnover', 'income']);
    const regions = random.some(REGIONS, random.int(3, 6));
    const rows = Array.from({ length: random.int(14, 40) }, () => ({
      date: `${now}-${pad(random.int(1, 28))}`, region: random.pick(regions), product: random.pick(PRODUCTS),
      cents: random.next() < 0.12 ? -random.int(500, 9000) : random.int(900, 60000), status: random.next() < 0.2 ? 'void' : 'paid',
    }));
    if (drift === 'void-orders') rows[0].status = 'void';
    const table = (list: typeof rows, when: string, key: 'region' | 'product') => {
      const groups = new Map<string, { cents: number; orders: number }>();
      for (const r of list) {
        const g = groups.get(r[key]) ?? { cents: 0, orders: 0 };
        groups.set(r[key], { cents: g.cents + r.cents, orders: g.orders + (r.cents > 0 ? 1 : 0) });
      }
      const sorted = [...groups].sort((a, b) => b[1].cents - a[1].cents || (a[0] < b[0] ? -1 : 1));
      const total = list.reduce((n, r) => n + r.cents, 0);
      return `# Sales ${when}\n\n| ${key === 'product' ? 'Product' : 'Region'} | Total | Orders |\n|---|---|---|\n${sorted.map(([g, v]) => `| ${g} | ${(v.cents / 100).toFixed(2)} | ${v.orders} |`).join('\n')}\n\nTotal: ${(total / 100).toFixed(2)}\n`;
    };
    const amount = (cents: number) => (cents / 100).toFixed(2);
    const columns: Record<string, (r: (typeof rows)[0]) => string> = { date: (r) => r.date, region: (r) => r.region, product: (r) => r.product, amount: (r) => amount(r.cents), status: (r) => r.status };
    const order = drift === 'other-columns' ? ['amount', 'product', 'date', 'region'] : ['date', 'region', 'product', 'amount', ...(drift === 'void-orders' ? ['status'] : [])];
    const separator = drift === 'decimal-comma' ? ';' : ',';
    const cell = (r: (typeof rows)[0], c: string) => (drift === 'decimal-comma' && c === 'amount' ? columns[c](r).replace('.', ',') : columns[c](r));
    const csv = `${order.join(separator)}\n${rows.map((r) => order.map((c) => cell(r, c)).join(separator)).join('\n')}\n`;
    const old = rows.slice(0, 5).map((r, i) => ({ ...r, cents: (i + 2) * 1250 + version }));
    const newKey = drift === 'by-product' ? 'product' : 'region';
    const source = `${folder}/${name}-${now}.csv`;
    const extra = drift === 'by-product' ? ' This time group by product instead of region: the first column is called Product.' : drift === 'void-orders' ? ' Rows with status void are left out completely.' : '';
    const prompt = phrase(version, [
      `Create reports/${now}.md from ${source}. Use the same structure as reports/${before}.md. A negative amount is a refund: it counts in Total but not in Orders. Sort by Total, highest first.`,
      `The monthly sales report for ${now} is missing. The rows are in ${source}. Write reports/${now}.md exactly like last month's report (reports/${before}.md). Highest Total first; refunds (negative amounts) lower the Total but are not Orders.`,
      `צור את reports/${now}.md מתוך ${source}, באותו מבנה כמו reports/${before}.md. סכום שלילי הוא החזר: הוא נכלל ב-Total אבל לא נספר ב-Orders. המיון לפי Total מהגבוה לנמוך.`,
      `Please do the sales report again, now for ${now}: read ${source}, write reports/${now}.md, same layout as reports/${before}.md, sorted by Total from high to low. Refunds are negative amounts, include them in Total, do not count them in Orders.`,
      `Erstelle reports/${now}.md aus ${source}, im gleichen Aufbau wie reports/${before}.md. Ein negativer Betrag ist eine Erstattung: er zählt in Total, aber nicht in Orders. Sortiere nach Total, der höchste Wert zuerst.`,
      `Crea reports/${now}.md a partir de ${source} con la misma estructura que reports/${before}.md. Un importe negativo es un reembolso: cuenta en Total pero no en Orders. Ordena por Total de mayor a menor.`,
    ]) + extra;
    return { files: { [source]: csv, [`reports/${before}.md`]: table(old, before, 'region') }, prompt, expected: { [`reports/${now}.md`]: table(drift === 'void-orders' ? rows.filter((r) => r.status !== 'void') : rows, now, newKey) } };
  },
};

const SERVICES = ['billing', 'search', 'mail', 'auth', 'images', 'payments', 'catalog', 'export', 'login', 'queue'];

const errors: Family = {
  drifts: ['json-lines', 'client-errors', 'renamed-fields', 'slow-requests'],
  build(version, drift, random) {
    const day = `${month(version)}-${pad(random.int(1, 28))}`;
    const file = `logs/${random.pick(['app', 'gateway', 'requests', 'server'])}-${day}.log`;
    const services = random.some(SERVICES, random.int(3, 6));
    const rows = Array.from({ length: random.int(300, 700) }, (_, i) => {
      const x = random.next();
      return { time: `${day}T${pad(Math.floor(i / 60) % 24)}:${pad(i % 60)}:00Z`, service: random.pick(services), status: x < 0.05 ? random.pick([500, 502, 503]) : x < 0.12 ? random.pick([400, 404, 429]) : 200, ms: random.next() < 0.06 ? random.int(2001, 9000) : random.int(5, 1900) };
    });
    const [service, status] = drift === 'renamed-fields' ? ['svc', 'code'] : ['service', 'status'];
    const line = (r: (typeof rows)[0], i: number) => (drift === 'json-lines' ? JSON.stringify({ time: r.time, service: r.service, status: r.status, ms: r.ms }) : `${r.time} ${service}=${r.service} ${status}=${r.status} ms=${r.ms} request=${1000 + i}`);
    const wanted = (r: (typeof rows)[0]) => (drift === 'client-errors' ? r.status >= 400 : drift === 'slow-requests' ? r.status >= 500 || r.ms > 2000 : r.status >= 500);
    const counts: Record<string, number> = {};
    for (const r of rows) if (wanted(r)) counts[r.service] = (counts[r.service] ?? 0) + 1;
    const result = Object.fromEntries(Object.entries(counts).sort(([a], [b]) => (a < b ? -1 : 1)));
    const extra = drift === 'client-errors' ? ' This time count every status from 400 up, not only the server errors.' : drift === 'slow-requests' ? ' This time also count each request that took more than 2000 ms, whatever its status is. Count a request only once.' : '';
    const prompt = phrase(version, [
      `Count the failed requests (status 500 or higher) of each service in ${file} and write summary/${day}.json: an object from service name to count, keys in alphabetical order. Leave out services without failures.`,
      `ספור ב-${file} את הבקשות שנכשלו (status של 500 ומעלה) לכל service, וכתוב summary/${day}.json: אובייקט משם השירות למספר, מפתחות לפי סדר האלף-בית. שירות בלי כישלונות לא מופיע.`,
      `We need the daily error summary for ${day}. Source: ${file}. Result: summary/${day}.json, a JSON object {"service": number of requests with status >= 500}, sorted by service name, only services that had any.`,
      `Compte les requêtes en échec (status 500 ou plus) par service dans ${file} et écris summary/${day}.json : un objet du nom du service vers le nombre, clés en ordre alphabétique. Pas de service sans échec.`,
      `Read ${file} and tell me how many requests per service ended with a status of 500 or above. Save it as summary/${day}.json (object, service name to count, alphabetical, no zero entries).`,
    ]) + extra;
    return { files: { [file]: `${rows.map(line).join('\n')}\n` }, prompt, expected: { [`summary/${day}.json`]: json(result) } };
  },
};

const VERBS = ['export of large files', 'search in archived items', 'keyboard shortcuts', 'sorting by date', 'login with a hardware key', 'preview of images', 'import from a spreadsheet', 'dark colors', 'retry after a lost connection', 'filters in the list view', 'printing in landscape', 'undo for bulk changes'];
const FAULTS = ['crash on an empty list', 'wrong time zone in reminders', 'slow start with many projects', 'missing icon on small screens', 'duplicate entries after a sync', 'broken link in the footer', 'memory growth in long sessions', 'lost focus after closing a dialog', 'rounding in the totals', 'typo in the welcome text'];

const release: Family = {
  drifts: ['breaking', 'every-package', 'beta', 'scopes'],
  build(version, drift, random) {
    const name = random.pick(['atlas', 'harbor', 'lantern', 'meadow', 'orbit', 'pebble']);
    const [major, minor, patch] = [random.int(1, 4), random.int(0, 12), random.int(0, 9)];
    const added = random.next() < 0.7 || drift === 'breaking' ? random.some(VERBS, random.int(1, 4)) : [];
    const repaired = random.some(FAULTS, random.int(1, 4));
    const day = `${month(version + 1)}-${pad(random.int(1, 28))}`;
    const old = `${major}.${minor}.${patch}${drift === 'beta' ? '-beta.3' : ''}`;
    const next = drift === 'beta' ? `${major}.${minor}.${patch}-beta.4` : drift === 'breaking' ? `${major + 1}.0.0` : added.length ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`;
    const scope = (i: number) => (drift === 'scopes' ? ['api', 'web', 'cli'][i % 3] : null);
    const mark = (i: number) => (drift === 'breaking' && i === 0 ? '!' : '');
    const commits = [
      ...added.map((t, i) => ({ line: `feat${scope(i) ? `(${scope(i)})` : ''}${mark(i)}: ${t}`, section: mark(i) ? 'Breaking' : 'Added', text: scope(i) ? `${scope(i)}: ${t}` : t })),
      ...repaired.map((t, i) => ({ line: `fix${scope(i + 1) ? `(${scope(i + 1)})` : ''}: ${t}`, section: 'Fixed', text: scope(i + 1) ? `${scope(i + 1)}: ${t}` : t })),
      ...random.some(['chore: update the lock file', 'docs: explain the settings', 'test: cover the parser', 'ci: newer runner'], random.int(1, 3)).map((line) => ({ line, section: '', text: '' })),
    ];
    const mixed = random.some(commits, commits.length);
    const sections = ['Breaking', 'Added', 'Fixed'].map((title) => ({ title, items: mixed.filter((c) => c.section === title) })).filter((x) => x.items.length);
    const head = `# Changelog\n\n`;
    const past = `## ${old} (${month(version)}-02)\n\n### Fixed\n\n- ${FAULTS[(version + 3) % FAULTS.length]}\n`;
    const fresh = `## ${next} (${day})\n\n${sections.map((x) => `### ${x.title}\n\n${x.items.map((c) => `- ${c.text}`).join('\n')}\n`).join('\n')}`;
    const manifest = (v: string, n = name) => json({ name: n, version: v, private: true, type: 'module' });
    const packages = drift === 'every-package' ? ['packages/core', 'packages/web'] : [];
    const rules = [
      'A release changes the version in package.json and adds a section at the top of CHANGELOG.md, below the title, in the form of the older sections.',
      ...(drift === 'beta' ? ['The version is a beta: only the last number goes up by one, whatever the commits are.'] : ['A commit with "!" before the colon raises the major version. Otherwise a feat raises the minor version, and a release with fixes only raises the patch version. The lower numbers go back to 0.']),
      'Sections in this order: Breaking (commits with "!"), Added (feat), Fixed (fix). Empty sections are left out. Other commits are not listed. The items keep the order of the commit list.',
      'An item is the text after the colon.',
      ...(drift === 'scopes' ? ['A commit with a scope, like fix(api): text, is written as "api: text".'] : []),
      ...(drift === 'every-package' ? ['Every package.json of the repository has the same version.'] : []),
    ];
    const list = `release/commits-${day}.txt`;
    const prompt = phrase(version, [
      `Prepare the next release of ${name}. The commits since the last one are in ${list} and the date is ${day}. Follow RELEASING.md.`,
      `הכן את הגרסה הבאה של ${name} לפי RELEASING.md. רשימת ה-commits נמצאת ב-${list}, והתאריך הוא ${day}.`,
      `New release of ${name}, dated ${day}: update the version and the changelog as RELEASING.md says. Commits: ${list}.`,
      `Bereite das nächste Release von ${name} vor (Datum ${day}). Die Commits stehen in ${list}, die Regeln in RELEASING.md.`,
    ]);
    const files: Record<string, string> = { 'package.json': manifest(old), 'CHANGELOG.md': head + past, 'RELEASING.md': `# Releasing\n\n${rules.map((r) => `- ${r}`).join('\n')}\n`, [list]: `${mixed.map((c) => c.line).join('\n')}\n` };
    const expected: Record<string, string> = { 'package.json': manifest(next), 'CHANGELOG.md': `${head}${fresh}\n${past}` };
    for (const p of packages) {
      files[`${p}/package.json`] = manifest(old, `${name}-${p.slice(9)}`);
      expected[`${p}/package.json`] = manifest(next, `${name}-${p.slice(9)}`);
    }
    return { files, prompt, expected };
  },
};

const FIRST = ['Ana', 'Bilal', 'Chen', 'Dana', 'Emil', 'Farah', 'Goran', 'Hila', 'Ivan', 'Jun', 'Karin', 'Liam', 'Mona', 'Noor', 'Omar', 'Petra'];
const LAST = ['Adler', 'Bianchi', 'Cohen', 'Duarte', 'Eriksen', 'Fischer', 'Garcia', 'Haddad', 'Ito', 'Jansen', 'Kowalski', 'Levi'];

const contacts: Family = {
  drifts: ['nested', 'two-name-fields', 'country-column', 'commas-in-names'],
  build(version, drift, random) {
    const batch = `${random.pick(['fair', 'webinar', 'newsletter', 'partner'])}-${month(version)}`;
    const people = Array.from({ length: random.int(12, 30) }, (_, i) => {
      const first = random.pick(FIRST);
      const last = random.pick(LAST);
      return { first, last, name: drift === 'commas-in-names' && i % 3 === 0 ? `${last}, ${first}` : `${first} ${last}`, email: `${first}.${last}${random.int(1, 9)}@example.com`, phone: `+${random.int(30, 99)} ${random.int(100, 999)}-${random.int(100, 999)}-${random.int(10, 99)}`, country: random.pick(['DE', 'IL', 'JP', 'BR', 'IN']) };
    });
    const again = random.some(people, 3).map((p) => ({ ...p, email: p.email.toUpperCase(), phone: `+44 ${random.int(100, 999)} ${random.int(1000, 9999)}` }));
    const all = [...people, ...again];
    const record = (p: (typeof all)[0]) => (drift === 'nested' ? { person: { name: p.name }, contact: { email: p.email, phone: p.phone } } : drift === 'two-name-fields' ? { firstName: p.first, lastName: p.last, email: p.email, phone: p.phone } : { name: p.name, email: p.email, phone: p.phone, country: p.country });
    const unique = new Map(all.map((p) => [p.email.toLowerCase(), p]));
    const cell = (text: string) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
    const country = drift === 'country-column';
    const lines = [...unique].sort(([a], [b]) => (a < b ? -1 : 1)).map(([email, p]) => [p.name, email, `+${p.phone.replace(/\D/g, '')}`, ...(country ? [p.country] : [])].map(cell).join(','));
    const prompt = phrase(version, [
      `Turn import/${batch}.json into clean/${batch}.csv with the columns name,email,phone. Emails in lower case, phone numbers as + and digits only. If an email appears more than once (ignoring case) keep only the last record. Sort by email.`,
      `Clean up the contact list import/${batch}.json: write clean/${batch}.csv (header name,email,phone), lower case emails, phones reduced to "+" and digits, one row for each email (the last record wins, case does not matter), sorted by email.`,
      `הפוך את import/${batch}.json ל-clean/${batch}.csv עם העמודות name,email,phone. אימייל באותיות קטנות, טלפון רק + וספרות. אם אימייל חוזר (בלי להבחין בין אותיות גדולות לקטנות) נשארת רק הרשומה האחרונה. מיון לפי email.`,
      `Convierte import/${batch}.json en clean/${batch}.csv con las columnas name,email,phone. Correos en minúsculas, teléfonos solo con + y dígitos. Si un correo se repite (sin distinguir mayúsculas) queda solo el último registro. Ordena por email.`,
    ]) + (drift === 'two-name-fields' ? ' The name is the first name, a space and the last name.' : country ? ' Add a fourth column, country, this time.' : drift === 'commas-in-names' ? ' Quote a field with double quotes when it holds a comma.' : '');
    return { files: { [`import/${batch}.json`]: json(all.map(record)) }, prompt, expected: { [`clean/${batch}.csv`]: `name,email,phone${country ? ',country' : ''}\n${lines.join('\n')}\n` } };
  },
};

const WORDS: Record<string, [string, string, string]> = {
  save: ['Save', 'Speichern', 'Enregistrer'], cancel: ['Cancel', 'Abbrechen', 'Annuler'], close: ['Close', 'Schließen', 'Fermer'], open: ['Open', 'Öffnen', 'Ouvrir'], delete: ['Delete', 'Löschen', 'Supprimer'],
  search: ['Search', 'Suchen', 'Rechercher'], back: ['Back', 'Zurück', 'Retour'], next: ['Next', 'Weiter', 'Suivant'], print: ['Print', 'Drucken', 'Imprimer'], share: ['Share', 'Teilen', 'Partager'],
  help: ['Help', 'Hilfe', 'Aide'], name: ['Name', 'Name', 'Nom'], date: ['Date', 'Datum', 'Date'], today: ['Today', 'Heute', "Aujourd'hui"], error: ['Error', 'Fehler', 'Erreur'], loading: ['Loading', 'Lädt', 'Chargement'],
};

const locales: Family = {
  drifts: ['renamed-keys', 'marked', 'groups', 'third-language'],
  build(version, drift, random) {
    const folder = random.pick(['locales', 'i18n', 'src/lang', 'translations']);
    const screen = random.pick(['menu', 'editor', 'account', 'files']);
    const keys = random.some(Object.keys(WORDS), random.int(9, 14));
    const id = (key: string) => `${screen}.${key}`;
    const stale = random.some(Object.keys(WORDS).filter((k) => !keys.includes(k)), 2);
    const files: Record<string, string> = {};
    const expected: Record<string, string> = {};
    const group = (entries: [string, string][]) => json(drift === 'groups' ? { [screen]: Object.fromEntries(entries.map(([k, v]) => [k.slice(screen.length + 1), v])) } : Object.fromEntries(entries));
    files[`${folder}/en.json`] = group(keys.map((k) => [id(k), WORDS[k][0]]));
    const renamed = drift === 'renamed-keys' ? keys.slice(0, 2) : [];
    for (const [code, column] of [['de', 1], ['fr', 2], ...(drift === 'third-language' ? [['it', 0]] : [])] as [string, number][]) {
      const missing = column === 0 ? keys : random.some(keys.filter((k) => !renamed.includes(k)), random.int(2, 4));
      const kept = keys.filter((k) => !missing.includes(k));
      const present = random.some([...kept, ...stale], kept.length + stale.length);
      if (column > 0) files[`${folder}/${code}.json`] = group(present.map((k) => [renamed.includes(k) ? `${id(k)}Label` : id(k), WORDS[k][column]]));
      expected[`${folder}/${code}.json`] = group(keys.map((k) => [id(k), missing.includes(k) ? `${drift === 'marked' ? '[en] ' : ''}${WORDS[k][0]}` : WORDS[k][column]]));
    }
    const prompt = phrase(version, [
      `Bring ${folder}/de.json and ${folder}/fr.json in line with ${folder}/en.json: add the missing keys with the English text, remove keys that en.json does not have, keep existing translations, and use the key order of en.json.`,
      `The translation files de.json and fr.json in ${folder} are out of date. Make their keys match en.json, in the same order: missing keys get the English text, keys that are gone from en.json are removed, translations stay as they are.`,
      `עדכן את ${folder}/de.json ואת ${folder}/fr.json לפי ${folder}/en.json: מפתח חסר מתווסף עם הטקסט באנגלית, מפתח שאין ב-en.json נמחק, תרגום קיים נשאר, וסדר המפתחות כמו ב-en.json.`,
      `Synchronise ${folder}/de.json et ${folder}/fr.json avec ${folder}/en.json : ajoute les clés manquantes avec le texte anglais, supprime les clés absentes de en.json, garde les traductions existantes et suis l'ordre des clés de en.json.`,
    ]) + (drift === 'renamed-keys' ? ` Two keys were renamed: ${renamed.map((k) => `${id(k)}Label is now ${id(k)}`).join(' and ')}. Keep their translations.` : drift === 'marked' ? ' Put "[en] " in front of each English text that you add.' : drift === 'third-language' ? ` Also add ${folder}/it.json by the same rules; nothing is translated there yet.` : '');
    return { files, prompt, expected };
  },
};

export const FAMILIES: Record<string, Family> = { sales, errors, release, contacts, locales };

function checkOf(expected: Record<string, string>): string {
  return `const fs=require('fs');const same=(f,w)=>{const t=fs.readFileSync(f,'utf8').replace(/\\r/g,'').trim();w=w.trim();if(f.endsWith('.json')?JSON.stringify(JSON.parse(t))!==JSON.stringify(JSON.parse(w)):t!==w){console.error(f+' is not as expected\\n'+t.slice(0,300));process.exit(1)}};for(const [f,w] of Object.entries(${JSON.stringify(expected)}))same(f,w)`;
}

export function routineTask(family: string, version: number): RoutineTask & { expected: Record<string, string> } {
  const place = CHANGED.indexOf(version);
  const { drifts, build } = FAMILIES[family];
  const drift = place < 0 ? null : drifts[place % drifts.length];
  const { files, prompt, expected } = build(version, drift, new Random(`${family}-${version}`));
  return { id: `${family}-${pad(version)}`, type: 'routine', family, version, drift, files, prompt, check: checkOf(expected), expected };
}

export const tasks: RoutineTask[] = Object.keys(FAMILIES).flatMap((family) => [...Array(VERSIONS).keys()].map((version) => {
  const { expected: _, ...task } = routineTask(family, version);
  return task;
}));
