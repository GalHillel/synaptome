import type http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
};

function status(res: http.ServerResponse, code: number, headers: Record<string, string> = {}) {
  res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(http_reason(code));
}

function http_reason(code: number): string {
  return { 400: 'Bad Request', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 500: 'Internal Server Error' }[code] ?? '';
}

export function createStaticHandler(rootDir: string): (req: http.IncomingMessage, res: http.ServerResponse) => void {
  const root = path.resolve(rootDir);

  return (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return status(res, 405, { Allow: 'GET, HEAD' });

    const rawPath = (req.url ?? '/').split('?')[0].split('#')[0];
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawPath);
    } catch {
      return status(res, 400);
    }
    if (decoded.includes('\0')) return status(res, 400);
    if (decoded.includes('\\')) return status(res, 403);

    const segments = decoded.split('/');
    if (segments.includes('..')) return status(res, 403);
    const parts = segments.filter((seg) => seg !== '');
    if (parts.some((seg) => seg.startsWith('.'))) return status(res, 404);
    if (parts.length === 0) return status(res, 404);
    // Drive letters / alternate data streams have no business in a URL path.
    if (parts.some((seg) => seg.includes(':'))) return status(res, 403);

    const full = path.resolve(root, ...parts);
    const rel = path.relative(root, full);
    if (rel === '' || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return status(res, 403);

    let realFull: string;
    try {
      realFull = fs.realpathSync(full);
      const realRoot = fs.realpathSync(root);
      const realRel = path.relative(realRoot, realFull);
      if (realRel === '' || realRel === '..' || realRel.startsWith(`..${path.sep}`) || path.isAbsolute(realRel)) return status(res, 403);
    } catch {
      return status(res, 404);
    }

    let stat: fs.Stats;
    try {
      stat = fs.statSync(realFull);
    } catch {
      return status(res, 404);
    }
    if (!stat.isFile()) return status(res, 404);

    const type = TYPES[path.extname(realFull)] ?? 'application/octet-stream';
    const headers = {
      'Content-Type': type,
      'Content-Length': String(stat.size),
      'X-Content-Type-Options': 'nosniff',
    };
    if (req.method === 'HEAD') {
      res.writeHead(200, headers);
      res.end();
      return;
    }
    fs.readFile(realFull, (err, data) => {
      if (err) return status(res, 500);
      res.writeHead(200, { ...headers, 'Content-Length': String(data.length) });
      res.end(data);
    });
  };
}
