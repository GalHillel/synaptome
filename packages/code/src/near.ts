import type { Defined } from './code-index';
import { isSide } from './languages';

export interface Near { found: Defined[]; total: number }

function closeness(name: string, asked: string): number {
  if (name === asked) return 0;
  const [lower, wanted] = [name.toLowerCase(), asked.toLowerCase()];
  return lower === wanted ? 1 : lower.startsWith(wanted) ? 2 : 3;
}

export function nearest(all: Defined[], asked: string, limit: number, folder = ''): Near {
  const ranked = all.map((d) => ({ d, keys: [closeness(d.name, asked), Number(!!folder && !`${d.path}/`.startsWith(`${folder}/`)), Number(d.kind === 'constant'), Number(isSide(d.path)), d.depth] }));
  ranked.sort((a, b) => {
    const differs = a.keys.findIndex((key, i) => key !== b.keys[i]);
    return differs >= 0 ? a.keys[differs] - b.keys[differs] : a.d.path === b.d.path ? a.d.start - b.d.start : a.d.path < b.d.path ? -1 : 1;
  });
  return { found: ranked.slice(0, limit).map(({ d }) => d), total: all.length };
}
