/** Writes the autonomy results into docs/BENCHMARKS.md from docs/evidence/autonomy-*.json. `npx tsx scripts/autonomy-doc.ts` */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const docs = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');
export const benchFile = path.join(docs, 'BENCHMARKS.md');
const median = (n: number[]) => { const s = [...n].sort((a, b) => a - b); return s.length ? (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2 : 0; };
const k = (n: number) => `${Math.round(n / 1000)}k`;

export function autonomyTable(): string {
  const rows = fs.readdirSync(path.join(docs, 'evidence')).filter((f) => /^autonomy-.*\.json$/.test(f)).sort().flatMap((f) => {
    const d = JSON.parse(fs.readFileSync(path.join(docs, 'evidence', f), 'utf8'));
    return (['connected', 'control'] as const).map((arm) => {
      const all = d.sessions.filter((s: any) => s.arm === arm && s.ran);
      const need = all.filter((s: any) => s.needs);
      const plain = all.filter((s: any) => !s.needs);
      const n = (t: (s: any) => boolean) => `${need.filter(t).length} of ${need.length}`;
      const rule = need.reduce((a: number[], s: any) => { const [x, y] = s.markers.split('/').map(Number); return [a[0] + x, a[1] + y]; }, [0, 0]);
      return `| ${arm === 'connected' ? `[${d.host} ${d.hostVersion}](evidence/${f}), ${d.model}` : 'the same, without Synaptome'} | ${n((s) => s.routed)} | ${n((s) => s.loadedRight)} | ${rule[0]} of ${rule[1]} | ${plain.length ? `${plain.filter((s: any) => s.loaded.length).length} of ${plain.length}` : '–'} | ${k(median(need.map((s: any) => s.tokens)))} |`;
    });
  });
  return ['| Agent and model | Asked Synaptome | Loaded the right one | House rules followed | Loaded something when none was needed | Median tokens |', '|---|---|---|---|---|---|', ...rows].join('\n');
}
export const withResults = (text: string) => text.replace(/<!-- autonomy:start -->[\s\S]*<!-- autonomy:end -->/, () => `<!-- autonomy:start -->\n${autonomyTable()}\n<!-- autonomy:end -->`);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) fs.writeFileSync(benchFile, withResults(fs.readFileSync(benchFile, 'utf8').replace(/\r\n/g, '\n')));
