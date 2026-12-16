// Path helpers for the settings editor: read and update nested config values by path string,
// e.g. getPath(config, 'servers[0].tls.ciphers') or setPath(config, 'labels["team.name"]', 'core').

export type Segment = string | number;

const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

function syntax(path: string, why: string): SyntaxError {
  return new SyntaxError(`invalid path ${JSON.stringify(path)}: ${why}`);
}

export function parsePath(path: string): Segment[] {
  const segments: Segment[] = [];
  const push = (seg: Segment): void => {
    if (typeof seg === 'string' && FORBIDDEN.has(seg)) throw new Error(`forbidden path segment: ${seg}`);
    segments.push(seg);
  };
  const n = path.length;
  let i = 0;
  let needName = true; // at the start or right after a dot
  let atStart = true;
  while (i < n) {
    const ch = path[i];
    if (ch === '[') {
      if (needName && !atStart) throw syntax(path, 'expected a name after "."');
      i++;
      const q = path[i];
      if (q === '"' || q === "'") {
        i++;
        let key = '';
        let closed = false;
        while (i < n) {
          const c = path[i];
          if (c === '\\') {
            if (i + 1 >= n) break;
            key += path[i + 1];
            i += 2;
            continue;
          }
          if (c === q) {
            closed = true;
            i++;
            break;
          }
          key += c;
          i++;
        }
        if (!closed) throw syntax(path, 'unterminated quote');
        if (path[i] !== ']') throw syntax(path, 'expected "]" after quoted key');
        i++;
        push(key);
      } else {
        let j = i;
        while (j < n && path[j] >= '0' && path[j] <= '9') j++;
        if (j === i) throw syntax(path, 'expected digits or a quoted key inside []');
        if (path[j] !== ']') throw syntax(path, j >= n ? 'unterminated bracket' : 'expected "]"');
        push(Number(path.slice(i, j)));
        i = j + 1;
      }
      needName = false;
      atStart = false;
      continue;
    }
    if (ch === '.') {
      if (needName) throw syntax(path, 'empty name');
      needName = true;
      i++;
      continue;
    }
    if (ch === ']') throw syntax(path, 'unexpected "]"');
    if (!needName) throw syntax(path, 'expected "." or "[" after "]"');
    let j = i;
    while (j < n && path[j] !== '.' && path[j] !== '[' && path[j] !== ']') j++;
    push(path.slice(i, j));
    i = j;
    needName = false;
    atStart = false;
  }
  if (n > 0 && needName) throw syntax(path, 'trailing "."');
  return segments;
}

export function getPath(obj: unknown, path: string, fallback?: unknown): unknown {
  const segments = parsePath(path);
  let current: any = obj;
  for (const seg of segments) {
    if (current === null || (typeof current !== 'object' && typeof current !== 'function')) return fallback;
    if (!Object.hasOwn(current, seg)) return fallback;
    current = current[seg];
  }
  return current;
}

export function setPath(obj: unknown, path: string, value: unknown): unknown {
  const segments = parsePath(path);
  if (segments.length === 0) return value;
  const assign = (node: unknown, index: number): unknown => {
    const key = segments[index];
    let copy: any;
    if (node !== null && typeof node === 'object') copy = Array.isArray(node) ? [...node] : { ...node };
    else copy = typeof key === 'number' ? [] : {};
    const isLast = index === segments.length - 1;
    copy[key] = isLast ? value : assign(Object.hasOwn(copy, key) ? copy[key] : undefined, index + 1);
    return copy;
  };
  return assign(obj, 0);
}
