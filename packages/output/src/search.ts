const PER_FILE = 25;
const FILES = 100;
const IN_ALL = 200;
const LONGEST = 400;
const HIT = /^((?:[A-Za-z]:)?[^:\n]+):(\d+):(.*)$/;

export function hits(lines: string[]): { text: string; removed: number } | null {
  const found = lines.map((line) => HIT.exec(line));
  if (lines.length < 3 || found.some((hit) => !hit)) return null;
  const files = Map.groupBy(found as RegExpExecArray[], (hit) => hit[1]);
  const out: string[] = [];
  const most = found.length <= IN_ALL ? PER_FILE : Math.max(1, Math.min(PER_FILE, Math.floor(IN_ALL / files.size)));
  let removed = 0;
  for (const [file, all] of [...files].slice(0, FILES)) {
    const shown = all.slice(0, most);
    removed += all.length - shown.length + shown.filter(([, , , text]) => text.length > LONGEST).length;
    out.push(file, ...shown.map(([, , at, text]) => `${at}: ${text.length > LONGEST ? `${text.slice(0, LONGEST)} [${text.length - LONGEST} more letters]` : text}`));
    if (all.length > shown.length) out.push(`[${all.length - shown.length} more in this file]`);
  }
  const unseen = [...files].slice(FILES);
  const others = unseen.reduce((n, [, all]) => n + all.length, 0);
  if (unseen.length) out.push(`[${others} more in ${unseen.length} other files]`);
  return { text: out.join('\n'), removed: removed + others };
}

export function pathsByFolder(lines: string[]): string[] {
  const parts = lines.map((line) => /^(\S*[\\/])([^\\/:\s]+)$/.exec(line));
  const out: string[] = [];
  for (let i = 0; i < lines.length;) {
    let end = i;
    while (parts[i] && end < lines.length && parts[end]?.[1] === parts[i]![1]) end++;
    if (end - i < 2) out.push(lines[i++]);
    else { out.push(`${parts[i]![1]}: ${parts.slice(i, end).map((p) => p![2]).join(', ')}`); i = end; }
  }
  return out;
}
