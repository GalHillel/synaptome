import dns from 'node:dns/promises';
import net from 'node:net';
import { env } from '@synaptome/core';
import { countAnswer, countRequest } from '@synaptome/discovery';
import type { FetchLike } from './github-api';

const requestTimeoutMs = () => {
  const n = Number(env('REQUEST_TIMEOUT_MS'));
  return Number.isFinite(n) && n > 0 ? n : 120_000;
};

export function countedFetch(fetchImpl?: FetchLike): FetchLike {
  const f = fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
  return async (url, init) => {
    const scope = countRequest();
    const signals = [...(init?.signal ? [init.signal] : []), ...(scope ? [scope] : []), ...(fetchImpl ? [] : [AbortSignal.timeout(requestTimeoutMs())])];
    const res = await f(url, signals.length ? { ...init, signal: AbortSignal.any(signals) } : init);
    countAnswer();
    return res;
  };
}

const PRIVATE = new net.BlockList();
for (const [address, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]] as const) PRIVATE.addSubnet(address, bits, 'ipv4');
for (const [address, bits] of [['::', 127], ['64:ff9b::', 96], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) PRIVATE.addSubnet(address, bits, 'ipv6');
export const isPrivateAddress = (address: string) => {
  const family = net.isIP(address);
  return family === 0 || PRIVATE.check(address, family === 6 ? 'ipv6' : 'ipv4');
};

export class RefusedAddress extends Error {}
export const REDIRECTS = 3;
export type Resolve = (host: string) => Promise<string[]>;
export const resolveHost: Resolve = async (host) => (await dns.lookup(host, { all: true })).map((a) => a.address);

export function publicFetch(fetchImpl?: FetchLike, resolve: Resolve | null = fetchImpl ? null : resolveHost): FetchLike {
  const f = countedFetch(fetchImpl);
  const check = async (url: string) => {
    const u = new URL(url);
    if (u.protocol !== 'https:') throw new RefusedAddress(`${u.origin} is not https`);
    const addresses = net.isIP(u.hostname.replace(/^\[|\]$/g, '')) ? [u.hostname.replace(/^\[|\]$/g, '')] : resolve ? await resolve(u.hostname) : [];
    if (addresses.some(isPrivateAddress)) throw new RefusedAddress(`${u.hostname} is at a private address`);
  };
  return async (url, init) => {
    for (let hop = 0; ; hop++) {
      await check(url);
      const res = await f(url, { ...init, redirect: 'manual' });
      const next = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
      if (!next || init?.redirect === 'manual') return res;
      if (hop >= REDIRECTS) throw new Error(`${url}: more than ${REDIRECTS} redirects`);
      url = new URL(next, url).href;
    }
  };
}
