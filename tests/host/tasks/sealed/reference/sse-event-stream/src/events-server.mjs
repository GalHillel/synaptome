// Live event feed for the ops dashboard (Server-Sent Events).
import http from 'node:http';

/**
 * @param {{ historySize?: number, heartbeatMs?: number }} [options]
 */
export function createEventServer({ historySize = 100, heartbeatMs = 15000 } = {}) {
  const clients = new Set();
  const history = [];
  let nextId = 1;

  const format = (ev) => {
    let out = `id: ${ev.id}\nevent: ${ev.type}\n`;
    for (const line of ev.data.split(/\r\n|\r|\n/)) out += `data: ${line}\n`;
    return out + '\n';
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/events') {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    if (req.method !== 'GET') {
      res.writeHead(405, { Allow: 'GET', 'Content-Type': 'text/plain' });
      res.end('Method Not Allowed');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write('retry: 3000\n\n');

    const raw = req.headers['last-event-id'] ?? url.searchParams.get('lastEventId');
    if (raw != null && /^\d+$/.test(String(raw).trim())) {
      const last = Number(String(raw).trim());
      for (const ev of history) if (ev.id > last) res.write(format(ev));
    }

    const client = { res, timer: setInterval(() => res.write(': ping\n\n'), heartbeatMs) };
    clients.add(client);
    const cleanup = () => {
      clearInterval(client.timer);
      clients.delete(client);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
  });

  function publish(type, data) {
    const ev = {
      id: nextId++,
      type: String(type),
      data: typeof data === 'string' ? data : JSON.stringify(data),
    };
    history.push(ev);
    while (history.length > historySize) history.shift();
    const chunk = format(ev);
    for (const c of clients) c.res.write(chunk);
    return ev.id;
  }

  return { server, publish, subscriberCount: () => clients.size };
}
