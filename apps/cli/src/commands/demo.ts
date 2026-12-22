import type { Command } from 'commander';
import { type DemoStep, runDemo } from '../demo';
import { EXIT } from '../ctx';

export function registerDemo(program: Command) {
  program
    .command('demo')
    .description('the whole life of a capability in about ten seconds, in a folder of its own: no network, no account, nothing of yours is read or changed')
    .option('--keep', 'keep the demo folder, to look at it in the dashboard')
    .option('--dir <new folder>', 'where to put it (default: a temporary folder)')
    .action(async (o: { keep?: boolean; dir?: string }, cmd: Command) => {
      const json = !!cmd.optsWithGlobals().json;
      let n = 0;
      const colour = !json && !process.env.NO_COLOR && (process.stdout.isTTY || !!process.env.FORCE_COLOR);
      const paint = (code: string, t: string) => (colour ? `\x1b[${code}m${t}\x1b[0m` : t);
      const width = process.stdout.isTTY ? Math.max(50, Math.min(process.stdout.columns ?? 100, 110)) : 1000;
      const wrap = (t: string) => { const out: string[] = []; let cur = ''; for (const w of t.split(' ')) { if (cur && cur.length + 1 + w.length > width - 9) (out.push(cur), (cur = `  ${w}`)); else cur = cur ? `${cur} ${w}` : w; } return [...out, cur]; };
      const body = (l: string, code?: string) => wrap(l).map((x) => `        ${code ? paint(code, x) : x}\n`).join('');
      const show = (s: DemoStep) => {
        if (json) return;
        process.stdout.write(`${s.ok ? paint('32', 'ok  ') : paint('1;31', 'FAIL')} ${paint('1', `${++n}. ${s.title}`)}\n${s.lines.map((l) => body(l)).join('')}${s.standIn ? body(`(example: ${s.standIn})`, '2') : ''}\n`);
      };
      try {
        const r = await runDemo(show, o);
        process.stdout.write(json ? `${JSON.stringify(r, null, 2)}\n` : `${r.ok ? 'All steps passed' : 'A step failed'}.${r.kept ? ` Kept in ${r.dir}` : ' The demo folder is gone.'}\n`);
        if (!r.ok) process.exitCode = EXIT.error;
      } catch (e: any) {
        process.stdout.write(json ? `${JSON.stringify({ ok: false, error: { code: EXIT.error, message: e.message } })}\n` : `error: ${e.message}\n`);
        process.exitCode = EXIT.error;
      }
    });
}
