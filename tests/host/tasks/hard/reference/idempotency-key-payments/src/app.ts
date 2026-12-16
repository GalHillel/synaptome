import http from 'node:http';

export type ProcessPayment = (body: unknown) => Promise<unknown>;

type Entry =
  | { state: 'pending'; fingerprint: string }
  | { state: 'done'; fingerprint: string; status: number; body: string };

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJson(res: http.ServerResponse, status: number, body: string, extra: Record<string, string> = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...extra });
  res.end(body);
}

export function createApp({ processPayment }: { processPayment: ProcessPayment }): http.Server {
  const entries = new Map<string, Entry>();

  return http.createServer(async (req, res) => {
    try {
      const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
      if (pathname !== '/payments') return sendJson(res, 404, JSON.stringify({ error: 'not_found' }));
      if (req.method !== 'POST') return sendJson(res, 405, JSON.stringify({ error: 'method_not_allowed' }), { Allow: 'POST' });

      const raw = await readBody(req);
      const keyHeader = req.headers['idempotency-key'];
      const key = typeof keyHeader === 'string' ? keyHeader.trim() : '';
      if (!key) return sendJson(res, 400, JSON.stringify({ error: 'missing_idempotency_key' }));

      let body: unknown;
      try {
        body = JSON.parse(raw);
      } catch {
        return sendJson(res, 400, JSON.stringify({ error: 'invalid_json' }));
      }

      const client = String(req.headers['x-client-id'] ?? '');
      const scopedKey = JSON.stringify([client, key]);
      const fingerprint = canonical(body);

      // No await between the lookup and the insertion: the check-and-reserve step is atomic.
      const existing = entries.get(scopedKey);
      if (existing) {
        if (existing.fingerprint !== fingerprint) return sendJson(res, 422, JSON.stringify({ error: 'idempotency_key_reused' }));
        if (existing.state === 'pending') return sendJson(res, 409, JSON.stringify({ error: 'request_in_progress' }));
        return sendJson(res, existing.status, existing.body, { 'Idempotent-Replayed': 'true' });
      }
      entries.set(scopedKey, { state: 'pending', fingerprint });

      let result: unknown;
      try {
        result = await processPayment(body);
      } catch {
        entries.delete(scopedKey);
        return sendJson(res, 500, JSON.stringify({ error: 'payment_failed' }));
      }
      const out = JSON.stringify(result);
      entries.set(scopedKey, { state: 'done', fingerprint, status: 201, body: out });
      return sendJson(res, 201, out);
    } catch {
      if (!res.headersSent) sendJson(res, 500, JSON.stringify({ error: 'internal' }));
    }
  });
}
