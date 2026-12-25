import { createHash } from 'node:crypto';
import type { ProofTask } from '../trial-tasks.ts';

export interface DevelopRoutineTask extends ProofTask { type: 'routine'; family: string; version: number; drift: string | null }
type Files = Record<string, string>;
type Built = { files: Files; expected: Files; prompt: string; drift: string | null };

const random = (seed: string) => {
  let a = 2166136261;
  for (const c of seed) a = Math.imul(a ^ c.charCodeAt(0), 16777619) >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T>(list: readonly T[]): T => list[int(0, list.length - 1)];
  const shuffle = <T>(list: readonly T[]): T[] => {
    const out = [...list];
    for (let i = out.length - 1; i > 0; i--) { const j = int(0, i); [out[i], out[j]] = [out[j], out[i]]; }
    return out;
  };
  return { int, pick, shuffle };
};

const until = <T>(make: () => T, good: (value: T) => boolean): T => {
  for (let i = 0; i < 20000; i++) { const value = make(); if (good(value)) return value; }
  throw new Error('no suitable data');
};
const by = <T>(...keys: ((x: T) => string | number)[]) => (a: T, b: T): number => {
  for (const key of keys) { const x = key(a), y = key(b); if (x !== y) return x < y ? -1 : 1; }
  return 0;
};
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const lines = (list: string[]) => list.join('\n') + '\n';
const two = (n: number) => String(n).padStart(2, '0');
const week = (n: number) => `2026-W${two(n)}`;
const DAY = 86400000;
const dayOf = (weekNumber: number, day: number) => new Date(Date.UTC(2025, 11, 29) + ((weekNumber - 1) * 7 + day) * DAY);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const fill = (text: string, values: Record<string, string>) => text.replace(/\{(\w+)\}/g, (_, key) => values[key]);

const tidy = (text: string) => text.replace(/^\uFEFF/, '').replace(/[ \t\r]+$/gm, '').replace(/\n+$/, '');
const makeCheck = (files: Files, expected: Files): string => {
  const kept = Object.fromEntries(Object.entries(files).filter(([name]) => !(name in expected))
    .map(([name, text]) => [name, createHash('sha256').update(tidy(text)).digest('hex').slice(0, 16)]));
  return `const fs=require('fs');const fail=(m)=>{console.error(m);process.exit(1)};`
    + `const tidy=(t)=>t.replace(/^\\uFEFF/,'').replace(/[ \\t\\r]+$/gm,'').replace(/\\n+$/,'');`
    + `const read=(f)=>{try{return tidy(fs.readFileSync(f,'utf8'))}catch{fail('missing file '+f)}};`
    + `const plain=(v)=>Array.isArray(v)?v.map(plain):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).sort(([a],[b])=>a<b?-1:1).map(([k,x])=>[k,plain(x)])):v;`
    + `const kept=${JSON.stringify(kept)};const expected=${JSON.stringify(expected)};`
    + `for(const [f,h] of Object.entries(kept))if(require('crypto').createHash('sha256').update(read(f)).digest('hex').slice(0,16)!==h)fail('changed input or rules file '+f);`
    + `for(const [f,want] of Object.entries(expected)){const got=read(f);`
    + `if(f.endsWith('.json')){let v;try{v=JSON.parse(got)}catch(e){fail('no valid JSON in '+f+': '+e.message)}const a=JSON.stringify(plain(v)),b=JSON.stringify(plain(JSON.parse(want)));if(a!==b)fail('wrong content in '+f+': got '+a+' instead of '+b)}`
    + `else{const a=got.split('\\n'),b=tidy(want).split('\\n');for(let i=0;i<Math.max(a.length,b.length);i++)if(a[i]!==b[i])fail('wrong line '+(i+1)+' in '+f+': got '+JSON.stringify(a[i])+' instead of '+JSON.stringify(b[i]))}}`;
};

type Product = { sku: string; name: string; weight_g: number; fragile: boolean };
type PickRow = { order: string; customer: string; country: string; sku: string; qty: number; kind: 'ship' | 'return' };
const PRODUCTS: [string, string, boolean][] = [
  ['LMP-01', 'Desk lamp', true], ['LMP-07', 'Floor lamp', true], ['MUG-12', 'Stone mug', true], ['VAS-03', 'Glass vase', true],
  ['BLK-20', 'Wool blanket', false], ['CSH-05', 'Seat cushion', false], ['RUG-09', 'Hall rug', false], ['TRY-04', 'Serving tray', false],
  ['HOK-31', 'Coat hook set', false], ['STL-02', 'Step stool', false], ['BSK-15', 'Willow basket', false], ['FRM-08', 'Picture frame', true],
];
const CARRIERS = ['Norrvik Freight', 'Tidewell Cargo', 'Halmar Transport', 'Brisk Lane', 'Ostby Haulage', 'Fennmark Lines', 'Quillon Express', 'Sandrup Logistics'];
const PICKUP_WEEKS = [11, 12, 14, 17, 19, 22, 38, 25];
const PICKUP_PROMPTS = [
  'Please make the pickup manifest for week {week} from pickups/{week}.csv. The carrier is {carrier} and the pickup date is {date}. The README explains how we do it.',
  'Make the manifest for week {week}. Carrier: {carrier}, pickup on {date}. Follow the rules in the README, same as in the weeks before.',
  '{carrier} will be at the gate on {date} to fetch everything we packed in week {week}, and they want our JSON file before that. Can you get it ready the way the README describes?',
  'I need the pickup manifest of week {week}, please. It goes with {carrier}, and the pickup date is {date}. How it works is written in the README.',
  'Please create manifests/{week}.json from the export of that week, by the rules in the README. Carrier is {carrier}, pickup date {date}.',
  'The warehouse export for {week} has arrived. Nothing has been sent to the carrier yet: this time it is {carrier}, and the truck comes on {date}. Do what the README asks for.',
  'Make the pickup manifest for week {week} with carrier {carrier} and pickup date {date}. The README has the rules.',
  'Please prepare the manifest for week {week}: pickup date {date}, carrier {carrier}. Work by the README and use the export in pickups.',
];
const pickupReadme = (since: string | null) => lines([
  '# Pickup manifests', '',
  'Every week the warehouse exports `pickups/<week>.csv`. From it we make `manifests/<week>.json` for the carrier.', '',
  '## Input', '',
  '- `pickups/<week>.csv`: one row per order line, separated by semicolons. The rows of one order are not always next to each other.',
  '- `data/products.json`: weight of one piece in grams, and whether the product is fragile.', '',
  '## Rules', '',
  '1. Only goods that leave our house are on the manifest. Goods that a customer sends back to us are not on it. Rows with `qty` 0 are cancelled and do not count. An order without any row left gets no parcel.',
  '2. Every order is one parcel. `items` is the number of pieces in it.',
  '3. `weight_kg` is the weight of all pieces plus 250 g of packaging per parcel, in kilograms, rounded up to one decimal (3.21 becomes 3.3, 3.20 stays 3.2).',
  ...(since ? [`   Since ${since}: a parcel with at least one fragile product gets 600 g of packaging instead of 250 g.`] : []),
  '4. `service` depends on the rounded `weight_kg`: up to and including 5.0 it is `small`, up to and including 20.0 it is `standard`, above that it is `heavy`.',
  '5. `fragile` is true when at least one product in the parcel is fragile.',
  '6. Parcels are sorted by `country`, then by `order`, both ascending.',
  '7. `total_weight_kg` is the sum of the rounded `weight_kg` values, with one decimal.',
  '8. `carrier` and `pickup_date` (YYYY-MM-DD) are given with the job.', '',
  'Use the same fields as in the earlier manifests. The input files are never changed.',
]);
const pickupManifest = (weekName: string, carrier: string, date: string, rows: PickRow[], products: Product[], fragilePackaging: number) => {
  const orders = new Map<string, { order: string; country: string; items: number; grams: number; fragile: boolean }>();
  for (const row of rows) {
    if (row.kind === 'return' || row.qty === 0) continue;
    const product = products.find((p) => p.sku === row.sku)!;
    const parcel = orders.get(row.order) ?? { order: row.order, country: row.country, items: 0, grams: 0, fragile: false };
    parcel.items += row.qty; parcel.grams += row.qty * product.weight_g; parcel.fragile ||= product.fragile;
    orders.set(row.order, parcel);
  }
  let total = 0;
  const parcels = [...orders.values()].sort(by((p) => p.country, (p) => p.order)).map((p) => {
    const tenths = Math.ceil((p.grams + (p.fragile ? fragilePackaging : 250)) / 100);
    total += tenths;
    return { order: p.order, country: p.country, items: p.items, weight_kg: tenths / 10, service: tenths <= 50 ? 'small' : tenths <= 200 ? 'standard' : 'heavy', fragile: p.fragile };
  });
  return { week: weekName, carrier, pickup_date: date, parcels, total_weight_kg: total / 10 };
};
const pickup = (version: number): Built => {
  const r = random(`pickup-${version}`);
  const number = PICKUP_WEEKS[version];
  const products: Product[] = r.shuffle(PRODUCTS).slice(0, 9).sort(by((p) => p[0]))
    .map(([sku, name, fragile]) => ({ sku, name, weight_g: r.int(18, 460) * 10, fragile }));
  const rowsFor = (first: number, count: number, returns: boolean): PickRow[] => {
    const rows: PickRow[] = [];
    let id = first;
    const add = (sizes: number[], kind: PickRow['kind']) => {
      const base = { order: `N-${id}`, customer: `C-${r.int(110, 890)}`, country: r.pick(['DE', 'DK', 'FI', 'NL', 'NO', 'SE']) };
      const skus = r.shuffle(products);
      sizes.forEach((qty, i) => rows.push({ ...base, sku: skus[i].sku, qty, kind }));
      if (returns && kind === 'ship' && r.int(1, 4) === 1) rows.push({ ...base, sku: skus[sizes.length].sku, qty: r.int(1, 2), kind: 'return' });
      id += r.int(1, 3);
    };
    for (let i = 0; i < count; i++) add(Array.from({ length: r.int(1, 3) }, () => r.int(1, 5)), 'ship');
    add([0], 'ship');
    add([r.int(1, 3), 0], 'ship');
    if (returns) add([r.int(1, 3)], 'return');
    return r.shuffle(rows);
  };
  const usable = (rows: PickRow[]) => {
    const parcels = pickupManifest('', '', '', rows, products, 250).parcels;
    return new Set(parcels.map((p) => p.service)).size === 3 && new Set(parcels.map((p) => p.fragile)).size === 2 && new Set(parcels.map((p) => p.country)).size < parcels.length;
  };
  const returns = version === 3, newPackaging = version === 6;
  const first = 3000 + number * 20;
  const before = until(() => rowsFor(first, 3, false), usable);
  const now = until(() => rowsFor(first + 20, 6, returns), (rows) => usable(rows) && (!returns || rows.filter((x) => x.kind === 'return').length === 3));
  const carrier = CARRIERS[version], date = iso(dayOf(number, r.int(3, 4)));
  const csv = (rows: PickRow[], kind: boolean) => lines([
    'order;customer;country;sku;qty' + (kind ? ';kind' : ''),
    ...rows.map((x) => [x.order, x.customer, x.country, x.sku, x.qty, ...(kind ? [x.kind] : [])].join(';'))]);
  const name = week(number), old = week(number - 1);
  return {
    files: {
      'README.md': pickupReadme(newPackaging ? name : null),
      'data/products.json': '{\n' + products.map((p) => `  "${p.sku}": ${JSON.stringify({ name: p.name, weight_g: p.weight_g, fragile: p.fragile })}`).join(',\n') + '\n}\n',
      [`pickups/${old}.csv`]: csv(before, false),
      [`manifests/${old}.json`]: json(pickupManifest(old, CARRIERS[(version + 3) % 8], iso(dayOf(number - 1, 4)), before, products, 250)),
      [`pickups/${name}.csv`]: csv(now, returns),
    },
    expected: { [`manifests/${name}.json`]: json(pickupManifest(name, carrier, date, now, products, newPackaging ? 600 : 250)) },
    prompt: fill(PICKUP_PROMPTS[version], { week: name, carrier, date }),
    drift: returns ? 'input: the export has a new column kind with return rows' : newPackaging ? 'rules: fragile parcels get 600 g of packaging instead of 250 g' : null,
  };
};

type StationType = 'level' | 'flow' | 'rain';
type Station = { id: string; name: string; area: string; type: StationType; height_m: number; alarm: number; since: string; status: 'active' | 'trial' | 'closed' };
const PREFIX: Record<StationType, string> = { level: 'LV', flow: 'FL', rain: 'RN' };
const SITES = ['Alder Bridge', 'Birch Lock', 'Cold Ford', 'Dunmere Sluice', 'Eastwick Pond', 'Fallow Bend', 'Greystone Dam', 'Harrow Weir', 'Ivy Culvert', 'Juniper Hill', 'Kestrel Gate', 'Lower Mill', 'Marsh End', 'Nether Quay', 'Otter Pool', 'Pine Ridge', 'Quarry Head', 'Reed Landing', 'Stony Reach', 'Thorn Spring'];
const AREAS = ['Tamsel', 'Orvane', 'Lisk', 'Upper Dray', 'Melbeck'];
const APPROVERS = ['Dana Whitlock', 'Piotr Hale', 'Ines Corvo', 'Tomas Reuel', 'Mira Oakden', 'Jonas Fairlie', 'Ada Brandvik', 'Leon Marsh'];
const STATION_DATES = ['2026-02-17', '2026-03-05', '2026-03-24', '2026-04-14', '2026-10-06', '2026-05-12', '2026-06-02', '2026-06-23'];
const STATION_PROMPTS = [
  'Please register the new measuring station from requests/{request}.json. {person} approved it, and the date is {date}. RULES.md says which files have to be updated.',
  'Register the station of request {request}. Approved by {person}, date {date}. Update all the files that RULES.md names.',
  'Please add the station from {request} to our files as described in RULES.md. Date: {date}, approved by: {person}.',
  '{person} gave the green light for {request}, so the station can go into the books now. Use {date} as the day. RULES.md tells you where everything has to be entered.',
  'Please register the measuring station from request {request}, dated {date} and approved by {person}. The steps are in RULES.md.',
  'Request {request} is approved ({person}, {date}). Please register the new station in all the files, following RULES.md.',
  'Register the new station from requests/{request}.json, please. The date is {date} and the approval came from {person}. RULES.md explains the procedure.',
  'We have one more box to put on the map: the papers are in {request}, and {person} signed them. Bring our lists and the configuration up to date by RULES.md, with {date} as the date.',
];
const stationRules = (since: string | null) => lines([
  '# Registering a measuring station', '',
  'A request in `requests/` describes one new station. Registering it means updating four files. The date and the name of the person who approved it are given with the job.', '',
  '## Id', '',
  'The id is the prefix of the type (`level` LV, `flow` FL, `rain` RN), a hyphen and a number with three digits. The number is the highest number ever used for this prefix in `config/stations.json`, plus one. Gaps are not filled, and ids of closed stations are not used again.', '',
  '## Files', '',
  '1. `config/stations.json`: add the station at the end of the list, with the same fields as the others. `height_m` is in metres, rounded to one decimal. `alarm` is 80 % of the `limit` in the request, rounded down to a whole number. `since` is the date of the job. `status` is `active`.',
  '2. `config/polling.ini`: add the id at the end of `stations` in the section of its type.',
  ...(since ? [`   Since ${since}: a new station starts on trial. Its \`status\` is \`trial\`, and its id goes to the section \`[trial]\` instead of the section of its type.`] : []),
  '3. `docs/stations.md`: add a row. The rows are sorted by name from A to Z. Correct the total below the table.',
  '4. `CHANGES.txt`: add one line at the top, in the same form as the other lines.', '',
  'Closed stations stay in `config/stations.json` but are not in the other lists. Requests and existing entries are never changed.',
]);
const stationFiles = (stations: Station[], changes: string[], trialSection: boolean): Files => {
  const inUse = stations.filter((s) => s.status !== 'closed');
  const section = (name: string, interval: number, list: Station[]) => [`[${name}]`, `interval = ${interval}`, `stations = ${list.map((s) => s.id).join(', ')}`];
  const active = (type: StationType) => inUse.filter((s) => s.type === type && s.status === 'active');
  return {
    'config/stations.json': '[\n' + stations.map((s) => '  ' + JSON.stringify(s)).join(',\n') + '\n]\n',
    'config/polling.ini': lines([...section('level', 10, active('level')), '', ...section('flow', 15, active('flow')), '', ...section('rain', 30, active('rain')),
      ...(trialSection ? ['', ...section('trial', 5, inUse.filter((s) => s.status === 'trial'))] : [])]),
    'docs/stations.md': lines(['# Stations', '', '| Name | Area | Id | Type |', '|---|---|---|---|',
      ...[...inUse].sort(by((s) => s.name)).map((s) => `| ${s.name} | ${s.area} | ${s.id} | ${s.type} |`), '', `Stations in total: ${inUse.length}`]),
    'CHANGES.txt': lines(changes),
  };
};
const station = (version: number): Built => {
  const r = random(`station-${version}`);
  const feet = version === 6, trial = version === 4;
  const date = STATION_DATES[version], person = APPROVERS[version];
  const number = 104 + version * 9 + r.int(0, 4);
  const back = (days: number) => iso(new Date(Date.parse(date) - days * DAY));
  const names = r.shuffle(SITES);
  const types = until(() => Array.from({ length: 9 }, () => r.pick(['level', 'flow', 'rain'] as const)),
    (list) => (['level', 'flow', 'rain'] as const).every((t) => list.slice(0, 7).filter((x) => x === t).length >= 2));
  const used = { level: r.int(0, 4), flow: r.int(0, 4), rain: r.int(0, 4) };
  const closed = r.int(1, 5);
  const metres = () => { const cm = r.int(120, 6400) * 10 + r.pick([1, 2, 3, 4, 6, 7, 8, 9]); return cm / 100; };
  const requestFor = (i: number) => ({ request: `REQ-${number - (8 - i) * 3}`, name: names[i], area: r.pick(AREAS), type: types[i], height_m: metres(), limit: r.int(61, 640), requested_by: names[i].split(' ')[0] + ' site office' });
  const requests = Array.from({ length: 9 }, (_, i) => requestFor(i));
  const days = [410, 365, 300, 251, 198, 140, 76, 12, 0];
  const exact = feet ? until(() => r.int(90, 1900), (ft) => { const cents = (ft * 3048 / 1000) % 1; return Math.abs(cents - 0.5) > 0.1; }) : 0;
  const stations: Station[] = requests.map((q, i) => {
    used[q.type] += i === 8 ? 1 : r.pick([1, 1, 2]);
    return {
      id: `${PREFIX[q.type]}-${String(used[q.type]).padStart(3, '0')}`, name: q.name, area: q.area, type: q.type,
      height_m: i === 8 && feet ? Math.round(exact * 3048 / 1000) / 10 : Math.round(q.height_m * 10) / 10,
      alarm: Math.floor(q.limit * 8 / 10), since: back(days[i]), status: i === closed ? 'closed' : trial && i >= 7 ? 'trial' : 'active' };
  });
  const changes = stations.map((s, i) => `${s.since} ${requests[i].request} ${s.id} ${s.name} added, approved by ${i === 8 ? person : APPROVERS[(version + i + 1) % 8]}`).reverse();
  const { height_m, limit, ...rest } = requests[8];
  const current = feet ? { ...rest, height_ft: exact, height_note: 'measured in feet, 1 ft = 0.3048 m', limit } : requests[8];
  return {
    files: {
      'RULES.md': stationRules(trial ? back(30) : null),
      [`requests/${requests[7].request}.json`]: json(requests[7]),
      [`requests/${requests[8].request}.json`]: json(current),
      ...stationFiles(stations.slice(0, 8), changes.slice(1, 6), trial),
    },
    expected: stationFiles(stations, changes.slice(0, 6), trial),
    prompt: fill(STATION_PROMPTS[version], { request: requests[8].request, person, date }),
    drift: feet ? 'input: the request gives the height in feet (height_ft) instead of metres' : trial ? 'rules: new stations start with status trial and in the section trial' : null,
  };
};

type Person = { code: string; first: string; last: string; ext: number };
type Duty = { day: number; shift: 'E' | 'L' | 'N'; staff: string };
const PEOPLE: [string, string][] = [['Ilse', 'Brandt'], ['Marek', 'Olin'], ['Tova', 'Sandel'], ['Rufus', 'Keane'], ['Yara', 'Dimmock'], ['Pavel', 'Hruby'], ['Nadia', 'Fenwick'], ['Oskar', 'Lunde'], ['Celia', 'Marlow'], ['Bruno', 'Tasker'], ['Hedda', 'Voss'], ['Emil', 'Ashby']];
const COUNTERS = ['North hall', 'Harbour gate', 'Main entrance', 'East wing', 'Visitor centre', 'Service yard', 'Upper deck', 'Garden pavilion'];
const DUTY_WEEKS = [10, 13, 15, 18, 20, 23, 26, 41];
const SHIFTS = { E: { name: 'Early', time: '07:00-15:00', hours: 8 }, L: { name: 'Late', time: '15:00-22:00', hours: 7 }, N: { name: 'Night', time: '22:00-07:00', hours: 9 } };
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DUTY_PROMPTS = [
  'Please write the duty notice for week {week} from rosters/{week}.csv. The counter is {counter} and the contact person is {person}. RULES.md describes the layout.',
  'Write the duty notice of week {week} for the counter {counter}, with {person} as contact. Keep to RULES.md.',
  'Please prepare notices/{week}.txt from the roster of that week. Counter: {counter}. Contact: {person}. The rules are in RULES.md.',
  'I need the duty notice for week {week}. It is for the counter {counter}, and the contact is {person}. You will find the layout in RULES.md.',
  'People at {counter} keep asking who is working when in {week}. The roster is there, but nothing is on the notice board yet. Write the text by RULES.md and name {person} as the contact.',
  'Please make the duty notice for week {week}: counter {counter}, contact {person}. Use the roster in the rosters folder and follow RULES.md.',
  '{person} answers questions about the shifts this time. Turn the roster of {week} into the sheet we hang up at {counter}. How it has to look is in RULES.md.',
  'Write the duty notice for week {week}, please. Contact person is {person}, counter is {counter}. Everything about the format is in RULES.md.',
];
const dutyRules = (since: string | null) => lines([
  '# Duty notices', '',
  'Every week the roster in `rosters/<week>.csv` becomes a notice for the board: `notices/<week>.txt`, plain text. The counter and the contact person are given with the job.', '',
  '## Shifts', '',
  '| Code | Name | Time | Hours |', '|---|---|---|---|',
  ...Object.entries(SHIFTS).map(([code, s]) => `| ${code} | ${s.name} | ${s.time} | ${s.hours} |`), '',
  '## Rules', '',
  '1. The layout is the same as in the earlier notices, including the empty lines.',
  '2. Days are in the order of the calendar, each with weekday, day of the month without a leading zero, and month. A day without shifts in the roster is left out.',
  '3. Within a day the order is Early, Late, Night. The roster itself is not sorted.',
  '4. People are written with first name, last name and extension from `staff.json`. A shift without a person in the roster is written as OPEN.',
  '5. HOURS adds up the hours of all shifts of a person in this week. Most hours first; with equal hours, by last name from A to Z. People without a shift are not in the list.',
  ...(since ? [`   Since ${since}: the hours of shifts on Saturday and Sunday count double in this list.`] : []),
  '6. `Open shifts` is the number of shifts without a person.',
  '7. The contact person is in the last line, with the extension.', '',
  'The roster and `staff.json` are never changed.',
]);
const dutyNotice = (number: number, counter: string, contact: Person, duties: Duty[], staff: Person[], weekend: number) => {
  const label = (p: Person) => `${p.first} ${p.last}`;
  const out = [`DUTY NOTICE ${week(number)}`, `Counter: ${counter}`, ''];
  for (let day = 0; day < 7; day++) {
    const today = duties.filter((d) => d.day === day).sort(by((d) => 'ELN'.indexOf(d.shift)));
    if (!today.length) continue;
    const date = dayOf(number, day);
    out.push(`${WEEKDAYS[day]} ${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`);
    for (const d of today) {
      const p = staff.find((x) => x.code === d.staff);
      out.push(`- ${SHIFTS[d.shift].name} ${SHIFTS[d.shift].time}: ${p ? `${label(p)}, ext. ${p.ext}` : 'OPEN'}`);
    }
    out.push('');
  }
  const hours = staff.map((p) => ({ p, sum: duties.filter((d) => d.staff === p.code).reduce((n, d) => n + SHIFTS[d.shift].hours * (d.day > 4 ? weekend : 1), 0) }))
    .filter((x) => x.sum > 0).sort(by((x) => -x.sum, (x) => x.p.last));
  out.push('HOURS', ...hours.map((x) => `- ${label(x.p)}: ${x.sum}`), '', `Open shifts: ${duties.filter((d) => !d.staff).length}`, `Contact: ${label(contact)}, ext. ${contact.ext}`);
  return { text: lines(out), hours: hours.map((x) => x.sum) };
};
const duty = (version: number): Built => {
  const r = random(`duty-${version}`);
  const number = DUTY_WEEKS[version], dayFirst = version === 5, double = version === 7;
  const extensions = r.shuffle(Array.from({ length: 80 }, (_, i) => 210 + i));
  const staff: Person[] = r.shuffle(PEOPLE).slice(0, 7).map(([first, last], i) => ({ code: first[0] + last[0], first, last, ext: extensions[i] }));
  const roster = (count: number): Duty[] => {
    const slots = Array.from({ length: 21 }, (_, i) => ({ day: Math.floor(i / 3), shift: (['E', 'L', 'N'] as const)[i % 3] }));
    const empty = r.int(0, 4);
    const chosen = r.shuffle(slots.filter((s) => s.day !== empty)).slice(0, count);
    const open = r.int(1, 3);
    const team = staff.slice(0, 6);
    return chosen.map((s, i) => ({ ...s, staff: i < open ? '' : r.pick(team).code }));
  };
  const contact = staff[r.int(4, 6)], counter = COUNTERS[version];
  const usable = (duties: Duty[], factor: number) => {
    const { hours } = dutyNotice(number, '', contact, duties, staff, factor);
    const clash = duties.some((a) => a.staff && duties.some((b) => a !== b && a.staff === b.staff && a.day === b.day));
    return !clash && hours.length >= 4 && new Set(hours).size < hours.length && new Set(hours).size > 2 && duties.some((d) => d.day > 4 && d.staff);
  };
  const before = until(() => roster(9), (d) => usable(d, 1));
  const now = until(() => roster(14), (d) => usable(d, double ? 2 : 1));
  const csv = (weekNumber: number, duties: Duty[], european: boolean) => lines(['date,shift,staff', ...duties.map((d) => {
    const date = iso(dayOf(weekNumber, d.day));
    return `${european ? date.split('-').reverse().join('.') : date},${d.shift},${d.staff}`;
  })]);
  const name = week(number), old = week(number - 1);
  return {
    files: {
      'RULES.md': dutyRules(double ? name : null),
      'staff.json': '[\n' + [...staff].sort(by((p) => p.code)).map((p) => '  ' + JSON.stringify(p)).join(',\n') + '\n]\n',
      [`rosters/${old}.csv`]: csv(number - 1, before, false),
      [`notices/${old}.txt`]: dutyNotice(number - 1, COUNTERS[(version + 5) % 8], staff[0], before, staff, 1).text,
      [`rosters/${name}.csv`]: csv(number, now, dayFirst),
    },
    expected: { [`notices/${name}.txt`]: dutyNotice(number, counter, contact, now, staff, double ? 2 : 1).text },
    prompt: fill(DUTY_PROMPTS[version], { week: name, counter, person: `${contact.first} ${contact.last}` }),
    drift: dayFirst ? 'input: the roster has dates as DD.MM.YYYY instead of YYYY-MM-DD' : double ? 'rules: weekend shifts count double in the hours list' : null,
  };
};

type Article = { code: string; name: string; group: 'A' | 'B' | 'C'; cents: number; box: number };
type CountRow = { shelf: string; code: string; pieces: number; unit: 'pcs' | 'box' };
const ARTICLES = ['Hex key set', 'Drill bit 6 mm', 'Sanding disc', 'Cable tie pack', 'Pipe clamp', 'Work gloves', 'Masking tape', 'Safety goggles', 'Torque wrench', 'Wood screw box', 'Paint roller', 'Spirit level', 'Utility blade', 'Chain oil', 'Wall plug set', 'Hacksaw frame'];
const CHECKERS = ['Noa', 'Eitan', 'Maya', 'Yoav', 'Tamar', 'Amir', 'Shira', 'Gil'];
const COUNT_WEEKS = [9, 12, 16, 18, 21, 44, 24, 28];
const COUNT_PROMPTS = [
  'תכין בבקשה את דוח ההפרשים של ספירת המלאי לשבוע {week}. הסף הוא {threshold} יחידות והבדיקה החוזרת על שם {person}. ההוראות נמצאות ב־README.',
  'צריך להשוות את הספירה של שבוע {week} למלאי הרשום ולהפיק דוח הפרשים. סף: {threshold}, הבדיקה החוזרת על שם {person}. לפי הכללים ב־README.',
  'בבקשה תפיק את הקובץ variances/{week}.csv לפי ה־README. הסף השבוע הוא {threshold} ובעמודה checker צריך להופיע {person}.',
  'סיימו לספור את המחסן בשבוע {week}, ועכשיו אני רוצה לדעת איפה המספרים לא מסתדרים עם הרישום. כל פער של {threshold} ומעלה מעניין אותי, ומי שיבדוק שוב זה {person}. הכללים ב־README.',
  'תכין את דוח ההפרשים לשבוע {week} עם סף {threshold}. הבדיקה החוזרת על שם {person}. כל הכללים כתובים ב־README.',
  'נא להכין דוח הפרשים של ספירת המלאי לשבוע {week}, לפי ה־README. סף ההפרש הוא {threshold}, והשם לבדיקה חוזרת הוא {person}.',
  'לפני שמתקנים משהו במערכת, {person} רוצה רשימה של מה לבדוק שוב במדפים. קח את הספירה ואת הרישום של {week}, תתעלם מפערים קטנים מ־{threshold}, ותעבוד לפי ה־README.',
  'אפשר לקבל את דוח ההפרשים של שבוע {week}? הסף הוא {threshold} והבדיקה החוזרת על שם {person}. תעבוד לפי ההוראות ב־README.',
];
const countReadme = (since: string | null) => lines([
  '# Stock count', '',
  'Every week part of the store is counted and compared with the books. The result is `variances/<week>.csv`.', '',
  '## Input', '',
  '- `counts/<week>.csv`: what was counted on the shelves. An article can lie on several shelves; its rows are added up.',
  '- `book/<week>.csv`: the quantity in the books, in pieces.',
  '- `catalog.csv`: name, group, cost of one piece, and the number of pieces in a full box.', '',
  '## Rules', '',
  '1. All quantities in the report are pieces.',
  '2. An article that is in the books but was not counted has `counted` 0. An article that was counted but is not in the books has `book` 0.',
  '3. `difference` is counted minus book. `value` is the difference times the cost of one piece, with two decimals.',
  '4. An article is listed when its difference, up or down, is at least the threshold given with the job.',
  ...(since ? [`   Since ${since}: articles of group A are listed for every difference other than 0, whatever the threshold is.`] : []),
  '5. `action` is `recount` when the value, up or down, is 100.00 or more, otherwise `adjust`.',
  '6. `checker` is the name given with the job for `recount` rows, and empty for `adjust` rows.',
  '7. The rows are sorted by the size of the value without its sign, largest first; with equal size, by code.',
  '8. The last row is `TOTAL` with the sum of `difference` and `value` of the listed rows. Its other fields are empty.', '',
  'Columns and separators are the same as in the earlier reports. The input files are never changed.',
]);
const money = (cents: number) => (cents < 0 ? '-' : '') + Math.floor(Math.abs(cents) / 100) + '.' + two(Math.abs(cents) % 100);
const variances = (catalog: Article[], book: Map<string, number>, counts: CountRow[], threshold: number, checker: string, groupA: boolean) => {
  const all = catalog.map((a) => {
    const counted = counts.filter((c) => c.code === a.code).reduce((n, c) => n + c.pieces, 0), booked = book.get(a.code) ?? 0;
    return { a, booked, counted, difference: counted - booked, value: (counted - booked) * a.cents };
  });
  const listed = all.filter((x) => Math.abs(x.difference) >= threshold || (groupA && x.a.group === 'A' && x.difference !== 0))
    .sort(by((x) => -Math.abs(x.value), (x) => x.a.code));
  const sum = (key: 'difference' | 'value') => listed.reduce((n, x) => n + x[key], 0);
  const text = lines(['code,name,book,counted,difference,value,action,checker', ...listed.map((x) => {
    const recount = Math.abs(x.value) >= 10000;
    return [x.a.code, x.a.name, x.booked, x.counted, x.difference, money(x.value), recount ? 'recount' : 'adjust', recount ? checker : ''].join(',');
  }), ['TOTAL', '', '', '', sum('difference'), money(sum('value')), '', ''].join(',')]);
  return { all, listed, text };
};
const count = (version: number): Built => {
  const r = random(`count-${version}`);
  const number = COUNT_WEEKS[version], boxes = version === 7, groupA = version === 5;
  const threshold = r.int(3, 6), checker = CHECKERS[version];
  const codes = r.shuffle(Array.from({ length: 80 }, (_, i) => 110 + i * 7)).slice(0, 12).sort((a, b) => a - b);
  const names = r.shuffle(ARTICLES);
  const catalog: Article[] = codes.map((code, i) => ({ code: `T${code}`, name: names[i], group: r.pick(['A', 'B', 'B', 'C', 'C'] as const), cents: r.int(17, 780) * 5, box: r.pick([5, 6, 10, 12, 20]) }));
  const make = (size: number, limit: number, inBoxes: boolean) => {
    const chosen = r.shuffle(catalog).slice(0, size).sort(by((a) => a.code));
    const missing = r.int(0, size - 1), extra = (missing + r.int(1, size - 1)) % size;
    const book = new Map<string, number>(), rows: CountRow[] = [];
    chosen.forEach((a, i) => {
      const booked = r.int(4, 60);
      if (i !== extra) book.set(a.code, booked);
      if (i === missing) return;
      const real = i === extra ? r.int(limit, 14) : Math.max(1, booked + r.pick([0, 0, 1, -1, 2, -2, -limit, limit, limit + 1, -limit - 3, limit + 6, -limit - 5]));
      const shelf = () => `${r.pick(['K', 'M', 'P', 'R'])}${r.int(1, 9)}`;
      const full = Math.floor(real / a.box);
      if (inBoxes && full > 0 && r.int(1, 3) > 1) {
        rows.push({ shelf: shelf(), code: a.code, pieces: full * a.box, unit: 'box' });
        if (real % a.box) rows.push({ shelf: shelf(), code: a.code, pieces: real % a.box, unit: 'pcs' });
      } else if (real > 6 && r.int(1, 3) === 1) {
        const part = r.int(2, real - 2);
        rows.push({ shelf: shelf(), code: a.code, pieces: part, unit: 'pcs' }, { shelf: shelf(), code: a.code, pieces: real - part, unit: 'pcs' });
      } else rows.push({ shelf: shelf(), code: a.code, pieces: real, unit: 'pcs' });
    });
    return { book, rows: r.shuffle(rows) };
  };
  const usable = (limit: number, least: number) => ({ book, rows }: { book: Map<string, number>; rows: CountRow[] }) => {
    const { all, listed } = variances(catalog, book, rows, limit, '', false);
    const sizes = listed.map((x) => Math.abs(x.value));
    return listed.length >= least && listed.length <= least + 3 && new Set(sizes).size === sizes.length && sizes.some((x) => x >= 10000) && sizes.some((x) => x < 10000)
      && all.some((x) => Math.abs(x.difference) === limit) && all.some((x) => x.difference !== 0 && Math.abs(x.difference) < limit)
      && new Set(rows.map((x) => x.code)).size < rows.length;
  };
  const oldLimit = r.int(3, 6);
  const before = until(() => make(8, oldLimit, false), usable(oldLimit, 3));
  const now = until(() => make(11, threshold, boxes), (x) => usable(threshold, 5)(x)
    && (!boxes || x.rows.filter((c) => c.unit === 'box').length >= 3)
    && (!groupA || variances(catalog, x.book, x.rows, threshold, '', false).all.some((y) => y.a.group === 'A' && y.difference !== 0 && Math.abs(y.difference) < threshold)));
  const bookCsv = (book: Map<string, number>) => lines(['code,quantity', ...[...book].map(([code, n]) => `${code},${n}`)]);
  const countCsv = (rows: CountRow[], unit: boolean) => lines([unit ? 'shelf,code,counted,unit' : 'shelf,code,counted', ...rows.map((x) => unit
    ? `${x.shelf},${x.code},${x.unit === 'box' ? x.pieces / catalog.find((a) => a.code === x.code)!.box : x.pieces},${x.unit}` : `${x.shelf},${x.code},${x.pieces}`)]);
  const name = week(number), old = week(number - 1);
  return {
    files: {
      'README.md': countReadme(groupA ? name : null),
      'catalog.csv': lines(['code,name,group,unit_cost,pieces_per_box', ...catalog.map((a) => `${a.code},${a.name},${a.group},${money(a.cents)},${a.box}`)]),
      [`book/${old}.csv`]: bookCsv(before.book),
      [`counts/${old}.csv`]: countCsv(before.rows, false),
      [`variances/${old}.csv`]: variances(catalog, before.book, before.rows, oldLimit, CHECKERS[(version + 3) % 8], false).text,
      [`book/${name}.csv`]: bookCsv(now.book),
      [`counts/${name}.csv`]: countCsv(now.rows, boxes),
    },
    expected: { [`variances/${name}.csv`]: variances(catalog, now.book, now.rows, threshold, checker, groupA).text },
    prompt: fill(COUNT_PROMPTS[version], { week: name, threshold: String(threshold), person: checker }),
    drift: boxes ? 'input: the count has a new column unit, some rows are full boxes instead of pieces' : groupA ? 'rules: articles of group A are listed for every difference, whatever the threshold' : null,
  };
};

const FAMILIES: Record<string, (version: number) => Built> = { pickup, station, duty, count };

export function routineTask(family: string, version: number): DevelopRoutineTask & { expected: Record<string, string> } {
  const build = Object.hasOwn(FAMILIES, family) ? FAMILIES[family] : undefined;
  if (!build || !Number.isInteger(version) || version < 0 || version > 7) throw new Error(`unknown routine task ${family} ${version}`);
  const { files, expected, prompt, drift } = build(version);
  return { id: `develop-routine-${family}-${two(version)}`, type: 'routine', family, version, drift, files, prompt, check: makeCheck(files, expected), expected };
}

export const tasks: DevelopRoutineTask[] = Object.keys(FAMILIES).flatMap((family) =>
  Array.from({ length: 8 }, (_, version) => { const { expected, ...task } = routineTask(family, version); return task; }));
