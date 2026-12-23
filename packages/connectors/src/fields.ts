export const textOf = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
export const textsOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : []);
