import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Files, Values } from '../src/sandbox';
import { finish, begin, isReady, learn } from '../src/index';
import { JOB_FILE } from '../src/samples';
import { idOf, payments } from './payments';

interface Job { request: (v: Values) => string; values: Values[]; input?: (v: Values, i: number) => Files; output: (v: Values, i: number) => Files; program: string }

let work: ReturnType<typeof payments>;
let turns: number;
beforeEach(() => { work = payments(); turns = 0; });
afterEach(() => work.dispose());

const put = (files: Files) => Object.entries(files).forEach(([name, text]) => work.put(name, text));

function turn(request: string, input: Files, answer: (begun: ReturnType<typeof begin>) => void) {
  put(input);
  const at = { session: `t${++turns}`, project: work.project };
  const begun = begin(work.home, { ...at, request });
  answer(begun);
  finish(work.home, at);
  return begun;
}

function taught({ request, values, input = () => ({}), output, program }: Job) {
  const byHand = (i: number) => turn(request(values[i]), input(values[i], i), () => put(output(values[i], i)));
  byHand(0);
  let learned: ReturnType<typeof learn> | undefined;
  turn(request(values[1]), input(values[1], 1), (begun) => {
    work.put(JOB_FILE, `export const values = ${JSON.stringify(values[1])};\nexport const earlier = ${JSON.stringify(values[0])};\n${program}`);
    learned = learn(work.home, work.project, idOf(begun));
  });
  byHand(2);
  return learned!;
}
const ask = (request: string, input: Files = {}) => turn(request, input, () => {});
const written = (place: string, text: string) => `export default ({ values, read }) => ({ write: { ['${place}/' + values.id + '.txt']: ${text} } });`;
const ID = [{ id: 'B-101' }, { id: 'B-102' }, { id: 'B-103' }];

describe('a program that is ready stops', () => {
  const EXPENSES = 'day,name,amount\n2026-01-02,Anna,5\n2026-01-03,Ben,7\n2026-01-04,Carl,1\n';
  const expenses: Job = {
    request: ({ who }) => `Add up the expenses in expenses.csv for ${who} and write the sum into a file in the folder sums please.`,
    values: [{ who: 'Anna' }, { who: 'Ben' }, { who: 'Carl' }],
    input: () => ({ 'expenses.csv': EXPENSES }),
    output: ({ who }) => ({ [`sums/${who}.txt`]: `${who} spent ${{ Anna: 5, Ben: 7, Carl: 1 }[who as 'Anna']}\n` }),
    program: "export default ({ values, read }) => { let sum = 0; for (const line of read('expenses.csv').split('\\n').slice(1)) { const [, name, amount] = line.split(','); if (name === values.who) sum += Number(amount); } return { write: { ['sums/' + values.who + '.txt']: values.who + ' spent ' + sum + '\\n' } }; };",
  };

  it('for a name that is in none of the files it reads', () => {
    taught(expenses);
    expect(isReady(work.jobs()[0])).toBe(true);
    expect(ask(expenses.request({ who: 'March' }))).toMatchObject({ kind: 'changed', why: '"March" is in none of the files that were read' });
    expect(work.read('sums/March.txt')).toBeNull();
  });

  it('for a name that it knows from the files, it does not', () => {
    taught(expenses);
    expect(ask(expenses.request({ who: 'Dora' }), { 'expenses.csv': `${EXPENSES}2026-01-05,Dora,4\n` })).toMatchObject({ kind: 'done' });
    expect(work.read('sums/Dora.txt')).toBe('Dora spent 4\n');
  });

  it('for a unit that differs only in its letters', () => {
    const request = (unit: string) => ({ id }: Values) => `Convert the readings of station ${id} from kW to ${unit} and write them into the folder converted as a text file.`;
    const input = ({ id }: Values, i: number) => ({ [`in/${id}.json`]: JSON.stringify({ reading: 1000 * (i + 1) }) });
    taught({ request: request('MW'), values: ID, input, output: ({ id }, i) => ({ [`converted/${id}.txt`]: `${i + 1}\n` }), program: written('converted', "JSON.parse(read('in/' + values.id + '.json')).reading / 1000 + '\\n'") });
    expect(ask(request('mW')({ id: 'B-104' }), input({ id: 'B-104' }, 4))?.kind).toBe('offer');
    expect(work.read('converted/B-104.txt')).toBeNull();
  });

  it.each([
    ['a number that is none', { 'boxes.json': '{"small":2,"large":5}' }, "read('parcels/' + values.id + '.csv').split('\\n').slice(1).filter(Boolean).reduce((sum, line) => sum + JSON.parse(read('boxes.json'))[line.split(',')[1]], 0) + 'kg\\n'", (i: number) => `who,box\nAnna,small\nBen,${i ? 'large' : 'small'}\n`, (i: number) => `${i ? 7 : 4}kg\n`, 'who,box\nAnna,small\nBen,medium\n', 'NaN'],
    ['a division by nothing', {}, "((line) => line[0] / line[1] * 100)(read('parcels/' + values.id + '.csv').split('\\n')[1].split(',')) + '%\\n'", (i: number) => `spent,budget\n${i + 1},4\n`, (i: number) => `${(i + 1) * 25}%\n`, 'spent,budget\n3,0\n', 'Infinity'],
  ])('before it writes %s', (_, base, text, input, output, last, word) => {
    put(base as Files);
    const request = ({ id }: Values) => `Work out the result for the parcels in parcels/${id}.csv and write it into a text file in the folder results.`;
    taught({ request, values: ID, input: ({ id }, i) => ({ [`parcels/${id}.csv`]: input(i) }), output: ({ id }, i) => ({ [`results/${id}.txt`]: output(i) }), program: written('results', text) });
    expect(ask(request({ id: 'B-104' }), { 'parcels/B-104.csv': last })).toMatchObject({ kind: 'changed', why: `results/B-104.txt would hold "${word}"` });
  });

  it('for a word it does not know, in a place where it compares words or there was only one', () => {
    const request = ({ id }: Values) => `Read the order ${id} from the folder orders and write its invoice as a text file into the folder invoices.`;
    const order = (status: string, currency = 'EUR') => JSON.stringify({ status, currency, amount: 9 });
    const program = written('invoices', "((order) => order.status === 'returned' ? '0\\n' : order.amount + '\\n')(JSON.parse(read('orders/' + values.id + '.json')))");
    taught({ request, values: ID, input: ({ id }, i) => ({ [`orders/${id}.json`]: order(i ? 'open' : 'returned') }), output: ({ id }, i) => ({ [`invoices/${id}.txt`]: i ? '9\n' : '0\n' }), program });
    expect(ask(request({ id: 'B-104' }), { 'orders/B-104.json': order('cancelled') })).toMatchObject({ kind: 'changed', why: 'orders/B-104.json has something new: cancelled' });
    expect(ask(request({ id: 'B-105' }), { 'orders/B-105.json': order('open', 'JPY') })).toMatchObject({ kind: 'changed', why: 'orders/B-105.json has something new: JPY' });
  });

  it('for a new file of the kind that it always reads the same one of', () => {
    const request = ({ who }: Values) => `Take the sales of last month for the region ${who} and write the amount into a text file in the folder amounts.`;
    const sales = (n: number) => `region,amount\nNorth,${n}\nSouth,${n}\nEast,${n}\nWest,${n}\n`;
    put({ 'sales/2026-02.csv': sales(5) });
    taught({ request, values: [{ who: 'North' }, { who: 'South' }, { who: 'East' }], output: ({ who }) => ({ [`amounts/${who}.txt`]: '5\n' }), program: "export default ({ values, read }) => ({ write: { ['amounts/' + values.who + '.txt']: read('sales/2026-02.csv').split('\\n').map((line) => line.split(',')).find(([region]) => region === values.who)[1] + '\\n' } });" });
    expect(ask(request({ who: 'West' }), { 'sales/2026-03.csv': sales(50) })).toMatchObject({ kind: 'changed', why: 'sales/2026-03.csv is new' });
  });
});

describe('a program is not learned', () => {
  it('while a second value of the request is only written down in it', () => {
    const request = ({ week }: Values) => `Compare the amount of week 2026-W${week} with week 2026-W${Number(week) - 1} in weeks.csv and write the difference to a text file in the folder diff.`;
    const values = [{ week: '12' }, { week: '13' }, { week: '14' }];
    const learned = taught({ request, values, input: () => ({ 'weeks.csv': 'week,amount\n' }), output: ({ week }) => ({ [`diff/${week}.txt`]: '0\n' }), program: "export default ({ values }) => ({ write: { ['diff/' + values.week + '.txt']: '0\\n' } });" });
    expect(learned).toMatchObject({ problem: expect.stringMatching(/"2026-W13", "2026-W12" from the request is not one of the values/) });
  });

  it('when two readings of the request give the same result', () => {
    const people = 'name,amount\nAnna,9\nBen,7\nCarl,6\nDora,5\n';
    const request = ({ most, least }: Values) => `Write top.txt with the first ${most} people from people.csv who paid at least ${least} euros, one on each line please.`;
    const other = ({ most, least }: Values) => `Write top.txt with the people from people.csv who paid at least ${least} euros, the first ${most} of them, one on each line please.`;
    const program = "export default ({ values, read }) => ({ write: { 'top.txt': read('people.csv').split('\\n').slice(1).filter(Boolean).map((line) => line.split(',')).filter(([, amount]) => Number(amount) >= values.least).slice(0, values.most).map(([name]) => name + '\\n').join('') } });";
    const first = (n: number) => ({ 'top.txt': ['Anna', 'Ben', 'Carl', 'Dora'].slice(0, n).map((name) => `${name}\n`).join('') });
    taught({ request, values: [{ most: 2, least: 6 }, { most: 1, least: 5 }, { most: 3, least: 4 }], input: () => ({ 'people.csv': people }), output: ({ most }) => first(Number(most)), program });
    const [{ templates }] = work.jobs();
    turn(other({ most: 3, least: 5 }), { 'people.csv': 'name,amount\nAnna,9\nBen,7\n' }, () => put(first(2)));
    expect(work.jobs()[0].templates).toEqual(templates);
  });
});
