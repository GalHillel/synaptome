type ParamName<S extends string> = S extends `:${infer P}` ? P : S extends '*' ? '*' : never;
type Segments<P extends string> = P extends `/${infer Rest}` ? Segments<Rest> : P extends `${infer Head}/${infer Tail}` ? Head | Segments<Tail> : P;
export type RouteParams<P extends string> = { [K in ParamName<Segments<P>>]: string };

export type Handler<P extends string = string> = (params: RouteParams<P>) => unknown;

type Seg = { kind: 'static'; value: string } | { kind: 'param'; name: string } | { kind: 'wild' };
type Route = { method: string; segs: Seg[]; handler: Handler<any> };

export type MatchResult =
  | { handler: Handler<any>; params: Record<string, string> }
  | { status: 404 }
  | { status: 405; allow: string[] }
  | { status: 400 };

function splitPath(path: string): string[] {
  let p = path;
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  if (p === '/' || p === '') return [];
  return p.replace(/^\//, '').split('/');
}

function parsePattern(pattern: string): Seg[] {
  const parts = splitPath(pattern);
  return parts.map((part, i): Seg => {
    if (part === '*') {
      if (i !== parts.length - 1) throw new Error('wildcard must be the last segment');
      return { kind: 'wild' };
    }
    if (part.startsWith(':')) return { kind: 'param', name: part.slice(1) };
    return { kind: 'static', value: part };
  });
}

function routeMatches(route: Route, segs: string[]): boolean {
  for (let i = 0; i < route.segs.length; i++) {
    const rs = route.segs[i];
    if (rs.kind === 'wild') return segs.length > i;
    if (i >= segs.length) return false;
    if (rs.kind === 'static' && rs.value !== segs[i]) return false;
    if (rs.kind === 'param' && segs[i] === '') return false;
  }
  return route.segs.length === segs.length;
}

function search(cands: Route[], segs: string[], i: number, accept: (r: Route) => boolean): Route | null {
  if (cands.length === 0) return null;
  if (i === segs.length) {
    return cands.find((r) => r.segs.length === i && accept(r)) ?? null;
  }
  const seg = segs[i];
  const statics = cands.filter((r) => r.segs[i]?.kind === 'static' && (r.segs[i] as { value: string }).value === seg);
  const found = search(statics, segs, i + 1, accept);
  if (found) return found;
  if (seg !== '') {
    const params = cands.filter((r) => r.segs[i]?.kind === 'param');
    const viaParam = search(params, segs, i + 1, accept);
    if (viaParam) return viaParam;
  }
  return cands.find((r) => r.segs[i]?.kind === 'wild' && r.segs.length === i + 1 && accept(r)) ?? null;
}

export function createRouter() {
  const routes: Route[] = [];
  return {
    add<P extends string>(method: string, pattern: P, handler: Handler<P>) {
      routes.push({ method, segs: parsePattern(pattern), handler });
      return this;
    },
    match(method: string, url: string): MatchResult {
      const path = url.split('?')[0].split('#')[0];
      let segs: string[];
      try {
        segs = splitPath(path).map((s) => decodeURIComponent(s));
      } catch {
        return { status: 400 };
      }
      const accept = (r: Route) => r.method === method || (method === 'HEAD' && r.method === 'GET');
      const route = search(routes, segs, 0, (r) => r.method === method) ?? search(routes, segs, 0, accept);
      if (route) {
        const params: Record<string, string> = {};
        route.segs.forEach((rs, i) => {
          if (rs.kind === 'param') params[rs.name] = segs[i];
          else if (rs.kind === 'wild') params['*'] = segs.slice(i).join('/');
        });
        return { handler: route.handler, params };
      }
      const methods = new Set(routes.filter((r) => routeMatches(r, segs)).map((r) => r.method));
      if (methods.size === 0) return { status: 404 };
      if (methods.has('GET')) methods.add('HEAD');
      return { status: 405, allow: [...methods].sort() };
    },
  };
}
