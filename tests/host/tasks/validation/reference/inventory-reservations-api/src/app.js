import http from 'node:http';
import { randomUUID } from 'node:crypto';

const MAX_BODY_BYTES = 1024;

function sendJson(res, status, body, extraHeaders = {}) {
  const data = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(data),
    ...extraHeaders,
  });
  res.end(data);
}

function sendError(res, status, message, extraHeaders) {
  sendJson(res, status, { error: message }, extraHeaders);
}

function readJsonObject(req) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) tooLarge = true;
      else chunks.push(chunk);
    });
    req.on('error', () => resolve({ status: 400, error: 'could not read request body' }));
    req.on('end', () => {
      if (tooLarge) return resolve({ status: 413, error: 'request body exceeds 1024 bytes' });
      let value;
      try {
        value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return resolve({ status: 400, error: 'request body is not valid JSON' });
      }
      if (value === null || typeof value !== 'object' || Array.isArray(value)) {
        return resolve({ status: 400, error: 'request body must be a JSON object' });
      }
      resolve({ value });
    });
  });
}

function drain(req) {
  return new Promise((resolve) => {
    req.on('error', resolve);
    req.on('end', resolve);
    req.resume();
  });
}

export function createApp() {
  const items = new Map(); // sku -> { stock, reserved }
  const reservations = new Map(); // id -> { sku, qty }

  const view = (sku, item) => ({
    sku,
    stock: item.stock,
    reserved: item.reserved,
    available: item.stock - item.reserved,
  });

  async function getItem(req, res, [sku]) {
    await drain(req);
    const item = items.get(sku);
    if (!item) return sendError(res, 404, `unknown sku: ${sku}`);
    sendJson(res, 200, view(sku, item));
  }

  async function putItem(req, res, [sku]) {
    const body = await readJsonObject(req);
    if (body.error) return sendError(res, body.status, body.error);
    const { stock } = body.value;
    if (!Number.isInteger(stock) || stock < 0) {
      return sendError(res, 400, 'stock must be an integer >= 0');
    }
    const existing = items.get(sku);
    if (existing) {
      if (stock < existing.reserved) {
        return sendError(res, 409, `stock ${stock} is below the reserved quantity ${existing.reserved}`);
      }
      existing.stock = stock;
      return sendJson(res, 200, view(sku, existing));
    }
    const item = { stock, reserved: 0 };
    items.set(sku, item);
    sendJson(res, 201, view(sku, item));
  }

  async function reserve(req, res, [sku]) {
    const body = await readJsonObject(req);
    if (body.error) return sendError(res, body.status, body.error);
    const { qty } = body.value;
    if (!Number.isInteger(qty) || qty < 1) {
      return sendError(res, 400, 'qty must be an integer >= 1');
    }
    const item = items.get(sku);
    if (!item) return sendError(res, 404, `unknown sku: ${sku}`);
    if (qty > item.stock - item.reserved) {
      return sendError(res, 409, 'not enough stock available');
    }
    item.reserved += qty;
    const id = randomUUID();
    reservations.set(id, { sku, qty });
    sendJson(res, 201, { id, sku, qty });
  }

  async function release(req, res, [id]) {
    await drain(req);
    const reservation = reservations.get(id);
    if (!reservation) return sendError(res, 404, `unknown reservation: ${id}`);
    reservations.delete(id);
    const item = items.get(reservation.sku);
    if (item) item.reserved -= reservation.qty;
    res.writeHead(204);
    res.end();
  }

  const routes = [
    { pattern: /^\/items\/([^/]+)$/, handlers: { GET: getItem, PUT: putItem } },
    { pattern: /^\/items\/([^/]+)\/reservations$/, handlers: { POST: reserve } },
    { pattern: /^\/reservations\/([^/]+)$/, handlers: { DELETE: release } },
  ];

  return http.createServer(async (req, res) => {
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      for (const route of routes) {
        const match = route.pattern.exec(pathname);
        if (!match) continue;
        let params;
        try {
          params = match.slice(1).map((p) => decodeURIComponent(p));
        } catch {
          await drain(req);
          return sendError(res, 400, 'malformed path');
        }
        const handler = route.handlers[req.method];
        if (!handler) {
          await drain(req);
          return sendError(res, 405, `method ${req.method} not allowed`, {
            Allow: Object.keys(route.handlers).join(', '),
          });
        }
        return await handler(req, res, params);
      }
      await drain(req);
      sendError(res, 404, 'not found');
    } catch (err) {
      if (!res.headersSent) sendError(res, 500, 'internal error');
      else res.end();
    }
  });
}
