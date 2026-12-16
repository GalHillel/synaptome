// Bulk import endpoint: clients POST newline-delimited JSON (one record per line).
import http from 'node:http';

/**
 * @param {{ onRecord: (record: object) => void, maxLineBytes?: number }} options
 * @returns {http.Server}
 */
export function createImportServer({ onRecord, maxLineBytes = 65536 }) {
  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname !== '/import') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found' }));
      req.resume();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { Allow: 'POST', 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'method not allowed' }));
      req.resume();
      return;
    }
    const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/x-ndjson') {
      res.writeHead(415, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'expected application/x-ndjson' }));
      req.resume();
      return;
    }

    // TextDecoder in streaming mode keeps partial multi-byte sequences between chunks
    // and drops a leading BOM (ignoreBOM defaults to false).
    const decoder = new TextDecoder('utf-8');
    let pending = '';
    let overflow = false;
    let lineNo = 0;
    let accepted = 0;
    const rejected = [];

    const handleLine = (line) => {
      lineNo++;
      if (line.endsWith('\r')) line = line.slice(0, -1);
      if (overflow || Buffer.byteLength(line, 'utf8') > maxLineBytes) {
        overflow = false;
        rejected.push({ line: lineNo, error: 'line too long' });
        return;
      }
      if (line.trim() === '') return;
      let value;
      try {
        value = JSON.parse(line);
      } catch {
        rejected.push({ line: lineNo, error: 'invalid JSON' });
        return;
      }
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        rejected.push({ line: lineNo, error: 'expected object' });
        return;
      }
      accepted++;
      onRecord(value);
    };

    const feed = (text) => {
      pending += text;
      let idx;
      while ((idx = pending.indexOf('\n')) !== -1) {
        handleLine(pending.slice(0, idx));
        pending = pending.slice(idx + 1);
      }
      // Do not keep an over-long line in memory: remember that it overflowed instead.
      if (overflow || Buffer.byteLength(pending, 'utf8') > maxLineBytes + 1) {
        overflow = true;
        pending = '';
      }
    };

    req.on('data', (chunk) => feed(decoder.decode(chunk, { stream: true })));
    req.on('end', () => {
      feed(decoder.decode());
      if (pending.length > 0 || overflow) handleLine(pending);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ accepted, rejected }));
    });
    req.on('error', () => {});
  });
}
