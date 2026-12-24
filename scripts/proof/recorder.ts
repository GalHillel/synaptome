#!/usr/bin/env node
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type ProtocolName, type TokenUse, protocolOf, usageOf } from './protocols.ts';
import { HOME_PATH, PLACEHOLDER, hasSecret, localIdentifiers } from './private-data.ts';

export interface Turn {
  n: number; session: string; at: string; url: string; protocol: ProtocolName | null; bytes: number; status: number;
  ms: number; firstMs: number | null; use: TokenUse | null; blocked?: string; error?: string;
}
export interface RecorderOptions { target: string; folder: string; port?: number; host?: string; deny?: string[] }

export function privateData(request: string, deny: string[]): string | null {
  const text = request.replace(/\\u([0-9a-f]{4})/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
  if (hasSecret(text)) return 'a key';
  const lower = text.toLowerCase();
  if (deny.some((word) => lower.includes(word.toLowerCase()))) return 'a personal word';
  for (const m of text.matchAll(HOME_PATH)) if (!PLACEHOLDER.test(m[1])) return 'the home folder of an account';
  return null;
}

function forward(url: string, options: http.RequestOptions, body: Buffer): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = (url.startsWith('https:') ? https : http).request(url, options, resolve);
    request.once('error', reject);
    request.end(body);
  });
}

export async function startRecorder({ target, folder, port = 0, host = '127.0.0.1', deny = [] }: RecorderOptions) {
  fs.mkdirSync(folder, { recursive: true });
  const words = [...localIdentifiers(), ...deny];
  const log = path.join(folder, 'turns.jsonl');
  const used = [...(fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((line) => (JSON.parse(line) as Turn).n) : []), ...fs.readdirSync(folder).map((file) => Number.parseInt(file, 10) || 0)];
  let n = Math.max(0, ...used);
  const server = http.createServer(async (req, res) => {
    const [, session = 'none', rest = '/'] = /^\/s\/([\w.-]+)(\/.*)$/.exec(req.url!) ?? [undefined, undefined, req.url!];
    const chunks: Buffer[] = [];
    try {
      for await (const chunk of req) chunks.push(chunk);
    } catch {
      return void res.destroy();
    }
    const body = Buffer.concat(chunks);
    const started = Date.now();
    const turn: Turn = { n: ++n, session, at: new Date(started).toISOString(), url: rest, protocol: protocolOf(rest.split('?')[0]), bytes: body.length, status: 0, ms: 0, firstMs: null, use: null };
    const finish = () => {
      turn.ms = Date.now() - started;
      fs.appendFileSync(log, `${JSON.stringify(turn)}\n`);
    };
    const found = privateData(body.toString('utf8'), words) ?? privateData(rest, words);
    if (found) {
      Object.assign(turn, { url: '(removed)', status: 403, blocked: found });
      finish();
      res.writeHead(403, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: `stopped before sending: the request holds ${found}` } }));
      return;
    }
    if (turn.protocol) fs.writeFileSync(path.join(folder, `${String(turn.n).padStart(6, '0')}.body`), body);
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !/^(host|connection|content-length|accept-encoding|transfer-encoding|expect)$/i.test(k)));
    const stop = new AbortController();
    res.once('close', () => stop.abort());
    let answer = '';
    let broken = false;
    try {
      const r = await forward(target.replace(/\/$/, '') + rest, { method: req.method, headers, signal: stop.signal }, body);
      turn.status = r.statusCode!;
      res.writeHead(turn.status, { 'content-type': r.headers['content-type'] ?? 'application/json' });
      const decoder = new TextDecoder();
      for await (const chunk of r) {
        turn.firstMs ??= Date.now() - started;
        answer += decoder.decode(chunk, { stream: true });
        res.write(chunk);
      }
      if (turn.status >= 400) turn.error = answer.slice(0, 500);
    } catch (e) {
      broken = !stop.signal.aborted;
      turn.error = stop.signal.aborted ? 'the agent closed the connection' : (e as Error).message || String((e as NodeJS.ErrnoException).code);
      if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
    }
    if (turn.protocol) turn.use = usageOf(turn.protocol, answer);
    if (turn.protocol && !turn.use && !broken && turn.status < 400) fs.writeFileSync(path.join(folder, `${String(turn.n).padStart(6, '0')}.answer`), answer);
    finish();
    res.end();
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject).listen(port, host, resolve); });
  return { port: (server.address() as AddressInfo).port, log, close: () => new Promise<void>((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const all = (name: string) => process.argv.flatMap((a, i, list) => (a === `--${name}` && list[i + 1] ? [list[i + 1]] : []));
  const [target] = all('target');
  const [folder] = all('folder');
  if (!target || !folder) throw new Error('usage: node scripts/proof/recorder.ts --target <address of the model server> --folder <folder> [--port 8124] [--host 127.0.0.1] [--deny <word>]...');
  const recorder = await startRecorder({ target, folder: path.resolve(folder), port: Number(all('port')[0] ?? '8124'), host: all('host')[0], deny: all('deny') });
  process.stdout.write(`listening on port ${recorder.port}\n`);
}
