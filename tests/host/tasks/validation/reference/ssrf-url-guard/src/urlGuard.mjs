// Validates customer-supplied webhook URLs before we call them (SSRF guard).
import { isIP } from 'node:net';

const DEFAULT_PORTS = { 'http:': '80', 'https:': '443' };

// [network, prefixLength] pairs for IPv4.
const BLOCKED_V4 = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
].map(([net, bits]) => [v4ToInt(net), bits]);

function v4ToInt(address) {
  return address.split('.').reduce((acc, part) => acc * 256 + Number(part), 0);
}

function v4Blocked(address) {
  const value = v4ToInt(address);
  return BLOCKED_V4.some(([net, bits]) => {
    const size = 2 ** (32 - bits);
    return value >= net && value < net + size;
  });
}

// Expands an IPv6 address into 8 16-bit numbers. Handles "::" and a dotted IPv4 tail.
function v6Hextets(address) {
  let text = address.split('%')[0].toLowerCase();
  let tail = [];
  const lastColon = text.lastIndexOf(':');
  const last = text.slice(lastColon + 1);
  if (last.includes('.')) {
    const v4 = v4ToInt(last);
    tail = [Math.floor(v4 / 65536), v4 % 65536];
    text = text.slice(0, lastColon + 1);
    if (!text.endsWith('::')) text = text.slice(0, -1);
  }
  const hasGap = text.includes('::');
  const [head, rest] = hasGap ? text.split('::') : [text, ''];
  const parse = (s) => (s ? s.split(':').map((p) => parseInt(p, 16)) : []);
  const left = parse(head);
  const right = parse(rest);
  const fill = hasGap ? 8 - tail.length - left.length - right.length : 0;
  return [...left, ...new Array(Math.max(fill, 0)).fill(0), ...right, ...tail];
}

function v6Blocked(address) {
  const h = v6Hextets(address);
  if (h.length !== 8 || h.some((x) => !Number.isInteger(x) || x < 0 || x > 0xffff)) return true;
  if (h.every((x) => x === 0)) return true; // ::
  if (h.slice(0, 7).every((x) => x === 0) && h[7] === 1) return true; // ::1
  if ((h[0] & 0xfe00) === 0xfc00) return true; // fc00::/7
  if ((h[0] & 0xffc0) === 0xfe80) return true; // fe80::/10
  if ((h[0] & 0xff00) === 0xff00) return true; // ff00::/8
  if (h.slice(0, 5).every((x) => x === 0) && h[5] === 0xffff) {
    const v4 = `${h[6] >> 8}.${h[6] & 0xff}.${h[7] >> 8}.${h[7] & 0xff}`;
    return v4Blocked(v4);
  }
  return false;
}

function isBlocked(address) {
  const family = isIP(address.split('%')[0]);
  if (family === 4) return v4Blocked(address);
  if (family === 6) return v6Blocked(address);
  return true; // not an IP address at all: refuse
}

export async function checkOutboundUrl(input, { lookup } = {}) {
  try {
    if (typeof input !== 'string') return { ok: false, reason: 'invalid_url' };
    let url;
    try {
      url = new URL(input);
    } catch {
      return { ok: false, reason: 'invalid_url' };
    }
    if (!(url.protocol in DEFAULT_PORTS)) return { ok: false, reason: 'scheme' };
    if (url.username !== '' || url.password !== '') return { ok: false, reason: 'credentials' };
    if (url.port !== '' && url.port !== DEFAULT_PORTS[url.protocol]) return { ok: false, reason: 'port' };

    const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
    let addresses;
    if (isIP(host)) {
      addresses = [host];
    } else {
      let results;
      try {
        results = await lookup(host);
      } catch {
        return { ok: false, reason: 'unresolvable' };
      }
      if (!Array.isArray(results) || results.length === 0) return { ok: false, reason: 'unresolvable' };
      addresses = results.map((r) => (typeof r === 'string' ? r : r && r.address));
      if (addresses.some((a) => typeof a !== 'string')) return { ok: false, reason: 'unresolvable' };
    }
    if (addresses.some(isBlocked)) return { ok: false, reason: 'blocked_address' };
    return { ok: true, url: url.href, addresses };
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
}
