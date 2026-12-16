export type PathSegment = string | number;
export type Issue = { path: PathSegment[]; message: string };

export class ValidationError extends Error {
  issues: Issue[];
  constructor(issues: Issue[]) {
    super(issues.map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`).join('; '));
    this.name = 'ValidationError';
    this.issues = issues;
  }
}

type Check<T> = (input: unknown, path: PathSegment[], issues: Issue[]) => { ok: true; value: T } | { ok: false };

export type SafeParseResult<T> = { success: true; data: T } | { success: false; issues: Issue[] };

export interface Schema<T> {
  readonly _check: Check<T>;
  optional(): Schema<T | undefined>;
  nullable(): Schema<T | null>;
  parse(input: unknown): T;
  safeParse(input: unknown): SafeParseResult<T>;
}

export interface NumberSchema extends Schema<number> {
  int(): NumberSchema;
}

type Shape = Record<string, Schema<any>>;
type OptionalKeys<S extends Shape> = { [K in keyof S]: undefined extends Infer<S[K]> ? K : never }[keyof S];
type RequiredKeys<S extends Shape> = Exclude<keyof S, OptionalKeys<S>>;
type Simplify<T> = { [K in keyof T]: T[K] } & {};
export type InferShape<S extends Shape> = Simplify<
  { [K in RequiredKeys<S>]: Infer<S[K]> } & { [K in OptionalKeys<S>]?: Infer<S[K]> }
>;

export interface ObjectSchema<S extends Shape> extends Schema<InferShape<S>> {
  strict(): ObjectSchema<S>;
}

export type Infer<S> = S extends Schema<infer T> ? T : never;

const fail = { ok: false } as const;

function make<T>(check: Check<T>): Schema<T> {
  const schema: Schema<T> = {
    _check: check,
    optional() {
      return make<T | undefined>((v, p, iss) => (v === undefined ? { ok: true, value: undefined } : check(v, p, iss)));
    },
    nullable() {
      return make<T | null>((v, p, iss) => (v === null ? { ok: true, value: null } : check(v, p, iss)));
    },
    safeParse(input: unknown): SafeParseResult<T> {
      const issues: Issue[] = [];
      const r = check(input, [], issues);
      if (r.ok && issues.length === 0) return { success: true, data: r.value };
      return { success: false, issues };
    },
    parse(input: unknown): T {
      const r = schema.safeParse(input);
      if (!r.success) throw new ValidationError(r.issues);
      return r.data;
    },
  };
  return schema;
}

function typeName(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number' && Number.isNaN(v)) return 'NaN';
  return typeof v;
}

function primitive<T>(expected: string, test: (v: unknown) => boolean): Schema<T> {
  return make<T>((v, path, issues) => {
    if (test(v)) return { ok: true, value: v as T };
    issues.push({ path: [...path], message: `expected ${expected}, received ${typeName(v)}` });
    return fail;
  });
}

function numberSchema(intOnly: boolean): NumberSchema {
  const base = make<number>((v, path, issues) => {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      issues.push({ path: [...path], message: `expected finite number, received ${typeName(v)}` });
      return fail;
    }
    if (intOnly && !Number.isInteger(v)) {
      issues.push({ path: [...path], message: 'expected integer' });
      return fail;
    }
    return { ok: true, value: v };
  });
  return Object.assign(base, { int: () => numberSchema(true) });
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function objectSchema<S extends Shape>(shape: S, strict: boolean): ObjectSchema<S> {
  const keys = Object.keys(shape);
  const base = make<InferShape<S>>((v, path, issues) => {
    if (!isPlainObject(v)) {
      issues.push({ path: [...path], message: `expected object, received ${typeName(v)}` });
      return fail;
    }
    const out: Record<string, unknown> = {};
    let ok = true;
    for (const key of keys) {
      const present = Object.prototype.hasOwnProperty.call(v, key);
      const r = shape[key]._check(v[key], [...path, key], issues);
      if (!r.ok) {
        ok = false;
        continue;
      }
      if (present || r.value !== undefined) out[key] = r.value;
    }
    if (strict) {
      for (const key of Object.keys(v)) {
        if (!Object.prototype.hasOwnProperty.call(shape, key)) {
          issues.push({ path: [...path, key], message: 'unrecognized key' });
          ok = false;
        }
      }
    }
    return ok ? { ok: true, value: out as InferShape<S> } : fail;
  });
  return Object.assign(base, { strict: () => objectSchema(shape, true) });
}

export const s = {
  string: (): Schema<string> => primitive<string>('string', (v) => typeof v === 'string'),
  number: (): NumberSchema => numberSchema(false),
  boolean: (): Schema<boolean> => primitive<boolean>('boolean', (v) => typeof v === 'boolean'),
  literal: <const L extends string | number | boolean | null>(value: L): Schema<L> =>
    make<L>((v, path, issues) => {
      if (Object.is(v, value)) return { ok: true, value: value };
      issues.push({ path: [...path], message: `expected ${JSON.stringify(value)}` });
      return fail;
    }),
  array: <T>(item: Schema<T>): Schema<T[]> =>
    make<T[]>((v, path, issues) => {
      if (!Array.isArray(v)) {
        issues.push({ path: [...path], message: `expected array, received ${typeName(v)}` });
        return fail;
      }
      const out: T[] = [];
      let ok = true;
      for (let i = 0; i < v.length; i++) {
        const r = item._check(v[i], [...path, i], issues);
        if (r.ok) out.push(r.value);
        else ok = false;
      }
      return ok ? { ok: true, value: out } : fail;
    }),
  object: <S extends Shape>(shape: S): ObjectSchema<S> => objectSchema(shape, false),
  union: <O extends Schema<any>[]>(...options: O): Schema<Infer<O[number]>> =>
    make<Infer<O[number]>>((v, path, issues) => {
      for (const option of options) {
        const scratch: Issue[] = [];
        const r = option._check(v, path, scratch);
        if (r.ok && scratch.length === 0) return r;
      }
      issues.push({ path: [...path], message: 'no union option matched' });
      return fail;
    }),
};
