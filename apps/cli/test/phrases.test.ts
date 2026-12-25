import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { afterEach, describe, expect, it } from 'vitest';
import { readPhrases, requestFor, writePhrases } from '../../../scripts/proof/phrases';

const he = ['הבנייה נכשלת', 'הדף איטי', 'צריך דוח', 'יש שגיאה', 'חסר תרגום'];
const en = ['the build fails', 'the page is slow', 'we need a report', 'there is an error', 'a translation is missing'];
let server: http.Server | undefined;
afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

async function model(answers: string[]) {
  const asked: any[] = [];
  server = http.createServer(async (req, res) => {
    asked.push(JSON.parse(await text(req)));
    res.end(JSON.stringify({ choices: [{ message: { content: answers[asked.length - 1] } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }));
  });
  await new Promise<void>((resolve) => { server!.listen(0, '127.0.0.1', resolve); });
  return { asked, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe('requests written once for a skill', () => {
  it('gives the model the name in words and one short line of the description', () => {
    const question = requestFor('page_speed-check', `Finds\n  slow pages. ${'x'.repeat(3000)}`);
    expect(question).toContain('Name: page speed check\nDescription: Finds slow pages. xxx');
    expect(question.length).toBeLessThan(2300);
  });

  it('keeps five different short requests in each language, in the language they belong to', () => {
    expect(readPhrases(JSON.stringify({ he: he.map((t) => ` ${t}\n`), en }))).toEqual({ he, en });
    expect(() => readPhrases(JSON.stringify({ he: [...he.slice(1), he[1]], en }))).toThrow('4 requests in Hebrew and 5 in English, not 5');
    expect(() => readPhrases(JSON.stringify({ he, en: [...en.slice(1), 'x'.repeat(161)] }))).toThrow('5 requests in Hebrew and 4 in English');
    expect(() => readPhrases(JSON.stringify({ he: en, en: he }))).toThrow('0 requests in Hebrew and 0 in English');
  });

  it('asks again with another seed after a bad answer, and counts the tokens of every try', async () => {
    const { asked, address } = await model(['not JSON', JSON.stringify({ he, en })]);
    expect(await writePhrases(address, 'page-speed', 'Finds slow pages.')).toEqual({ name: 'page-speed', he, en, prompt: 200, written: 20 });
    expect(asked.map((a) => a.seed)).toEqual([1, 2]);
  });

  it('gives up after three bad answers and says why', async () => {
    const { address } = await model(Array(3).fill(JSON.stringify({ he, en: [] })));
    expect(await writePhrases(address, 'page-speed', 'Finds slow pages.')).toEqual({ name: 'page-speed', he: [], en: [], prompt: 300, written: 30, problem: '5 requests in Hebrew and 0 in English, not 5' });
  });
});
