const COMMITS = 10;
const ONE_LINERS = 20;
const HUNK = 100;
const DIFF = 500;

export function commits(text: string): { text: string; removed: number } | null {
  const blocks = text.split(/^(?=commit [0-9a-f]{7,64}\b)/m).filter(Boolean);
  if (blocks.length <= COMMITS || !blocks.every((b) => b.startsWith('commit '))) return null;
  const line = (block: string) => {
    const [head, ...rest] = block.split('\n');
    const date = rest.find((l) => /^\w*Date: /.test(l))?.replace(/^\w*Date:\s+/, '');
    return [head.slice(7, 17), date, rest.find((l) => l.startsWith('    '))?.trim()].filter(Boolean).join('  ');
  };
  return { text: [...blocks.slice(0, COMMITS).map(line), `[${blocks.length - COMMITS} more commits]`].join('\n'), removed: blocks.length - COMMITS };
}

export function oneLiners(lines: string[]): { text: string; removed: number } | null {
  if (lines.length <= ONE_LINERS || !lines.every((l) => /^[0-9a-f]{7,64} /.test(l))) return null;
  return { text: [...lines.slice(0, ONE_LINERS), `[${lines.length - ONE_LINERS} more commits]`].join('\n'), removed: lines.length - ONE_LINERS };
}

export function diff(lines: string[]): { text: string; removed: number } | null {
  if (!lines.some((line) => line.startsWith('diff --git '))) return null;
  const out: string[] = [];
  const left = { '+': 0, '-': 0, ' ': 0 };
  let inHunk = 0;
  let given = 0;
  let removed = 0;
  let hidden = 0;
  const flush = () => { if (hidden) out.push(`[${hidden} lines of this part left out]`); hidden = 0; };
  for (const line of lines) {
    const isBody = inHunk > 0 && /^[ +\-\\]/.test(line);
    if (!isBody) { flush(); inHunk = line.startsWith('@@') ? 1 : 0; out.push(line); continue; }
    if (inHunk++ <= HUNK && given < DIFF) { out.push(line); given++; continue; }
    hidden++;
    removed++;
    left[(line[0] === '\\' ? ' ' : line[0]) as keyof typeof left]++;
  }
  flush();
  return removed ? { text: [`[Only a part of this diff: ${left['+']} added and ${left['-']} removed lines are left out. Do not build a patch from it.]`, ...out].join('\n'), removed } : null;
}
