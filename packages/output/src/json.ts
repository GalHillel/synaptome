const FEWEST = 8;
const FIRST = 3;
const MOST = 15;
const RARE = 0.1;

export function dataIn(text: string): unknown {
  if (!/^\s*[[{]/.test(text)) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function shortList(all: unknown): { text: string; removed: number } | null {
  if (!Array.isArray(all) || all.length < FEWEST) return null;
  const isRare = rarity(all);
  const kept = all.flatMap((item, i) => (i < FIRST || i === all.length - 1 || isRare(item) ? [i] : [])).slice(0, MOST);
  const rows = kept.flatMap((i, n) => [...(i - (kept[n - 1] ?? -1) > 1 ? [`[${i - (kept[n - 1] ?? -1) - 1} items left out]`] : []), JSON.stringify(all[i])]);
  const after = all.length - 1 - kept.at(-1)!;
  return { text: [`[A list of ${all.length} items, shortened, so this is not JSON any more]`, ...rows, ...(after ? [`[${after} items left out]`] : [])].join('\n'), removed: all.length - kept.length };
}

function rarity(all: unknown[]): (item: unknown) => boolean {
  const marks = (item: unknown) => (item && typeof item === 'object' ? [Object.keys(item).join(), ...Object.entries(item).filter(([, v]) => typeof v === 'string' || typeof v === 'boolean').map(([k, v]) => `${k}=${v}`)] : [typeof item]);
  const seen = new Map<string, number>();
  for (const mark of all.flatMap(marks)) seen.set(mark, (seen.get(mark) ?? 0) + 1);
  const values = Map.groupBy(seen.keys(), (mark) => mark.split('=')[0]);
  return (item) => marks(item).some((mark) => (!mark.includes('=') || values.get(mark.split('=')[0])!.length <= FEWEST) && seen.get(mark)! <= all.length * RARE);
}
