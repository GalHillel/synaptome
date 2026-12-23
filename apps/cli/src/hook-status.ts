import fs from 'node:fs';
import path from 'node:path';
import { openForHook, pendingFor, resolveHome } from '@synaptome/core';

export { terminalText } from '@synaptome/core';

export function statusLine(homeArg: string | undefined, sid: string | null, now = Date.now()): string {
  const home = resolveHome(homeArg);
  if (!fs.existsSync(home)) return 'Synaptome × no data folder';
  try {
    const last = fs.readFileSync(path.join(home, 'logs', 'hook.log'), 'utf8').split('\n').findLast((l) => l.startsWith('problem ', 25)) ?? '';
    const at = Date.parse(last.slice(0, 24));
    if (now - at < 10 * 60_000) return 'Synaptome ! hook problem · run: synaptome doctor host';
  } catch {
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
      if (rec.ev === 'tool-failed' && rec.subject && /^(Skill|mcp__synaptome__get_capability)$/.test(rec.tool ?? '')) loaded = Math.max(loaded - 1, 0);
    }
  }
  if (!offered && !loaded) return prompts ? `Synaptome ○ connected · ${prompts} prompt${prompts === 1 ? '' : 's'}, nothing needed` : 'Synaptome ○ connected · nothing offered yet';
  const name = lastLoaded ? ` (${lastLoaded.split('.').pop()!.slice(0, 32)})` : '';
  return `Synaptome ● ${offered} offered · ${loaded} loaded${name} · +${tokens} tok`;
}
