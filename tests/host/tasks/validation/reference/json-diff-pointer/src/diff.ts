/**
 * Structural diff for JSON documents, used by the audit log to record what changed.
 *
 *   diff(a, b): Op[]  -- operations that turn JSON value `a` into JSON value `b`
 *
 *  1. Inputs are JSON values: null, booleans, finite numbers, strings, arrays and plain
 *     objects. diff never mutates its inputs.
 *  2. Deeply equal inputs produce []. Numbers compare with ===, so 0 and -0 are equal.
 *  3. Two plain objects: the keys of both are visited in ascending code-unit order (the
 *     default Array.prototype.sort order for strings). A key only in `b` gives an "add" with
 *     b's value; a key only in `a` gives a "remove"; a key in both is compared recursively.
 *  4. Two arrays: indexes 0 .. min(a.length, b.length) - 1 are compared recursively in
 *     ascending order. Then, if `b` is longer, an "add" for each extra index in ascending
 *     order; if `a` is longer, a "remove" for each extra index from the last one down to
 *     b.length (descending order).
 *  5. Any other pair -- different types (array vs object, null vs object, number vs string,
 *     ...) or two different primitives -- gives a single "replace" at that path with b's value.
 *  6. Paths are JSON Pointers (RFC 6901): "" is the root; each level appends "/" plus the
 *     key or decimal array index, where "~" is written "~0" and "/" is written "~1".
 *  7. Operations are emitted depth-first in visiting order: the nested operations of a key
 *     or index appear at that key's position.
 *  8. "add" and "replace" carry `value`, a deep copy (mutating it never affects `b`).
 *     "remove" operations have exactly the properties `op` and `path`.
 */

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

export type Op =
  | { op: 'add'; path: string; value: Json }
  | { op: 'remove'; path: string }
  | { op: 'replace'; path: string; value: Json };

type Kind = 'null' | 'array' | 'object' | 'boolean' | 'number' | 'string';

function kindOf(value: Json): Kind {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value as Kind;
}

function copy(value: Json): Json {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(copy);
  const out: { [key: string]: Json } = {};
  for (const key of Object.keys(value)) out[key] = copy(value[key]);
  return out;
}

function escapeSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

function walk(a: Json, b: Json, path: string, ops: Op[]): void {
  const kind = kindOf(a);
  if (kind !== kindOf(b)) {
    ops.push({ op: 'replace', path, value: copy(b) });
    return;
  }
  if (kind === 'array') {
    const left = a as Json[];
    const right = b as Json[];
    const common = Math.min(left.length, right.length);
    for (let i = 0; i < common; i++) walk(left[i], right[i], `${path}/${i}`, ops);
    for (let i = common; i < right.length; i++) ops.push({ op: 'add', path: `${path}/${i}`, value: copy(right[i]) });
    for (let i = left.length - 1; i >= right.length; i--) ops.push({ op: 'remove', path: `${path}/${i}` });
    return;
  }
  if (kind === 'object') {
    const left = a as { [key: string]: Json };
    const right = b as { [key: string]: Json };
    const keys = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
    for (const key of keys) {
      const childPath = `${path}/${escapeSegment(key)}`;
      const inLeft = Object.prototype.hasOwnProperty.call(left, key);
      const inRight = Object.prototype.hasOwnProperty.call(right, key);
      if (!inLeft) ops.push({ op: 'add', path: childPath, value: copy(right[key]) });
      else if (!inRight) ops.push({ op: 'remove', path: childPath });
      else walk(left[key], right[key], childPath, ops);
    }
    return;
  }
  if (a !== b) ops.push({ op: 'replace', path, value: b });
}

export function diff(a: Json, b: Json): Op[] {
  const ops: Op[] = [];
  walk(a, b, '', ops);
  return ops;
}
