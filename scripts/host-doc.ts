import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostMatrix, loadHosts, matrixMarkdown } from '@synaptome/hosts';

export const block = () => `<!-- matrix:start -->\n${matrixMarkdown(hostMatrix(loadHosts().hosts, loadHosts().evidence)).trim()}\n<!-- matrix:end -->`;
const file = (name: string) => path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', ...name.split('/'));

interface Round { agent: string; host: string; version: string; date: string; build: string; package: string | null; kinds: Record<string, [number, number]>; failures: { count: number; why: string; cause: string }[] }
const messages = (): { limits: Record<string, string>; rounds: Round[] } => JSON.parse(fs.readFileSync(file('evidence/host-messages.json'), 'utf8'));

const passed = (round: Round) => [0, 1].map((at) => Object.values(round.kinds).reduce((sum, pair) => sum + pair[at], 0)).join(' of ');

function asked() {
  const { limits, rounds } = messages();
  const rows = loadHosts().hosts.filter((h) => h.lifecycle !== 'discontinued').map((h) => {
    const hook = h.hooks?.user ?? h.hooks?.project;
    const newest = [...new Set(rounds.filter((r) => r.host === h.id).map((r) => r.agent))].map((agent) => rounds.findLast((r) => r.agent === agent)!);
    const tried = newest.length ? newest.map((r) => `${passed(r)} (${r.version})`).join(', ') : hook ? 'not tried; written from the documentation' : '–';
    const when = hook && hook.contract !== 'after-tool' ? 'every message, by a hook or plugin' : h.mcp ? 'when the model decides to, by MCP and instructions' : 'instructions only';
    return `| ${h.title} | ${when} | ${hook?.line ? 'yes' : 'no'} | ${tried} | ${limits[h.id] ?? (hook ? '' : (h.unsupported?.hooks ?? 'no hook was confirmed'))} |`;
  });
  return ['| Host | When Synaptome is asked | Shows a line | Messages that passed | Limits |', '|---|---|---|---|---|', ...rows].join('\n');
}

function started() {
  const rows = loadHosts().hosts.filter((h) => h.start).map((h) => `| ${h.title} | \`${[h.detect.programs[0], ...h.start!.args.map((a) => (a === '$message' ? '<request>' : a))].join(' ')}\` | ${h.start!.stays ? 'stays open' : 'ends'} | [documentation](${h.start!.docs}) |`);
  return ['| Agent | What `synaptome run` starts | After the answer | Source |', '|---|---|---|---|', ...rows].join('\n');
}

function everyRound() {
  const rows = messages().rounds.map((r) => `| ${r.agent} ${r.version} | ${r.date} | ${r.package ? `package \`${r.package.slice(0, 12)}\`` : r.build} | ${passed(r)} | ${r.failures.map((f) => `${f.count}: ${f.why}. Cause: ${f.cause}.`).join(' ')} |`);
  return ['| Agent | Date | Build | Passed | What did not pass |', '|---|---|---|---|---|', ...rows].join('\n');
}

export const docFile = file('HOSTS.md');
export const withMatrix = (text: string) => text.replace(/<!-- matrix:start -->[\s\S]*<!-- matrix:end -->/, () => block())
  .replace(/<!-- asked:start -->[\s\S]*<!-- asked:end -->/, () => `<!-- asked:start -->\n${asked()}\n<!-- asked:end -->`)
  .replace(/<!-- started:start -->[\s\S]*<!-- started:end -->/, () => `<!-- started:start -->\n${started()}\n<!-- started:end -->`)
  .replace(/<!-- rounds:start -->[\s\S]*<!-- rounds:end -->/, () => `<!-- rounds:start -->\n${everyRound()}\n<!-- rounds:end -->`);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) fs.writeFileSync(docFile, withMatrix(fs.readFileSync(docFile, 'utf8').replace(/\r\n/g, '\n')));
