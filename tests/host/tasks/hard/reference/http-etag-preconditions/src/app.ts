import http from 'node:http';
import { createHash } from 'node:crypto';

type Doc = { json: string; etag: string };
type Tag = { weak: boolean; opaque: string };

function parseTagList(header: string): Tag[] | '*' {
  if (header.trim() === '*') return '*';
  const tags: Tag[] = [];
  for (const m of header.matchAll(/(W\/)?("[^"]*")/g)) {
    tags.push({ weak: Boolean(m[1]), opaque: m[2] });
  }
  return tags;
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res: http.ServerResponse, status: number, headers: Record<string, string> = {}, body?: string) {
  res.writeHead(status, headers);
  res.end(body);
}

export function createApp(): http.Server {
  const docs = new Map<string, Doc>();

  return http.createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
      const m = /^\/docs\/([^/]+)$/.exec(pathname);
      if (!m) return send(res, 404, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'not_found' }));
      const id = decodeURIComponent(m[1]);
      const existing = docs.get(id);

      if (req.method === 'GET') {
        if (!existing) return send(res, 404, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'not_found' }));
        const inm = req.headers['if-none-match'];
        if (inm !== undefined) {
          const tags = parseTagList(inm);
          const match = tags === '*' || tags.some((t) => t.opaque === existing.etag);
          if (match) return send(res, 304, { ETag: existing.etag });
        }
        return send(res, 200, { 'Content-Type': 'application/json', ETag: existing.etag }, existing.json);
      }

      if (req.method === 'PUT') {
        const raw = await readBody(req);
        const im = req.headers['if-match'];
        if (im !== undefined) {
          const tags = parseTagList(im);
          const ok = existing !== undefined && (tags === '*' || tags.some((t) => !t.weak && t.opaque === existing.etag));
          if (!ok) return send(res, 412, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'precondition_failed' }));
        } else if (existing) {
          return send(res, 428, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'precondition_required' }));
        }
        let value: unknown;
        try {
          value = JSON.parse(raw);
        } catch {
          return send(res, 400, { 'Content-Type': 'application/json' }, JSON.stringify({ error: 'invalid_json' }));
        }
        const json = JSON.stringify(value);
        const etag = `"${createHash('sha256').update(json).digest('hex').slice(0, 20)}"`;
        docs.set(id, { json, etag });
        if (existing) return send(res, 200, { 'Content-Type': 'application/json', ETag: etag }, json);
        return send(res, 201, { 'Content-Type': 'application/json', ETag: etag, Location: `/docs/${m[1]}` }, json);
      }

      return send(res, 405, { Allow: 'GET, PUT' });
    } catch {
      if (!res.headersSent) send(res, 500);
    }
  });
}
