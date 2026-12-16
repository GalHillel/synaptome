import fs from 'node:fs';
import path from 'node:path';
import { openForHook, pendingFor, resolveHome } from '@synaptome/core';

/**
 * Synaptome's segment of the Claude Code status line (plan NG, M2). Read-only and quick: the session's stored summary
 * plus what is still waiting in the spool. Every number comes from events the host reported (OBSERVED); nothing is
 * inferred from the model's text. Shapes:
 *   Synaptome ● 2 offered · 1 loaded (javascript-testing-patterns) · +310 tok
 *   Synaptome ○ connected · nothing offered yet
 *   Synaptome ! hook problem · run: synaptome doctor host
 *   Synaptome × no data folder
 */
export function statusLine(homeArg: string | undefined, sid: string | null, now = Date.now()): string {
  const home = resolveHome(homeArg);
  if (!fs.existsSync(home)) return 'Synaptome × no data folder';
  // A hook problem in the last 10 minutes is shown first: it means Synaptome may not be seeing this session.
  try {
    const last = fs.readFileSync(path.join(home, 'logs', 'hook.log'), 'utf8').trim().split('\n').pop() ?? '';
    const at = Date.parse(last.slice(0, 24));
    if (now - at < 10 * 60_000) return 'Synaptome ! hook problem · run: synaptome doctor host';
  } catch {
    /* no log: no problem noted */
  }
  let prompts = 0;
  let offered = 0;
  let loaded = 0;
  let tokens = 0;
  let lastLoaded: string | null = null;
  if (sid) {
    const sys = openForHook(home, { busyMs: 100 });
    if (sys) {
      try {
        const r = sys.db.get<any>('SELECT prompts, offered, loaded, tokens_offered FROM host_sessions WHERE id=?', sid);
        if (r) [prompts, offered, loaded, tokens] = [r.prompts, r.offered, r.loaded, r.tokens_offered];
        lastLoaded = sys.db.get<{ subject: string }>("SELECT subject FROM host_events WHERE session_id=? AND event='tool' AND subject IS NOT NULL ORDER BY id DESC LIMIT 1", sid)?.subject ?? null;
      } catch {
        /* an older data folder without session tables: spool only */
      } finally {
        sys.close();
      }
    }
    for (const rec of pendingFor(home, sid)) {
      if (rec.ev === 'prompt') {
        prompts++;
        offered += rec.offered?.length ?? 0;
        tokens += rec.tokens ?? 0;
      }
      if (rec.ev === 'tool' && rec.subject && /^(Skill|mcp__synaptome__get_capability)$/.test(rec.tool ?? '')) {
        loaded++;
        lastLoaded = rec.subject;
      }
      // A load that failed after it started does not count (same rule as the collector).
      if (rec.ev === 'tool-failed' && rec.subject && /^(Skill|mcp__synaptome__get_capability)$/.test(rec.tool ?? '')) loaded = Math.max(loaded - 1, 0);
    }
  }
  if (!offered && !loaded) return prompts ? `Synaptome ○ connected · ${prompts} prompt${prompts === 1 ? '' : 's'}, nothing needed` : 'Synaptome ○ connected · nothing offered yet';
  const name = lastLoaded ? ` (${lastLoaded.split('.').pop()!.slice(0, 32)})` : '';
  return `Synaptome ● ${offered} offered · ${loaded} loaded${name} · +${tokens} tok`;
}
