import { LONGEST_SMALL_STEP, appendSpool, estimateTokens, openForHook } from '@synaptome/core';
import { withContext } from './hook-line';
import { keepSent, sentTo } from './hook-state';
import type { HookHost } from './ranker-client';

const LONGEST_CONTEXT = 9800;

export interface AskedInProject { text: string; session: string; project: string; host: HookHost; compacted: boolean }

export async function withNamedCode(home: string | undefined, output: string | null, { text, session, project, host, compacted }: AskedInProject): Promise<string | null> {
  if (estimateTokens(text) <= LONGEST_SMALL_STEP) return output;
  const sys = openForHook(home);
  if (!sys) return output;
  try {
    if (!sys.settings().code.inRequest) return output;
    const { namedInProject, scanned } = await import('@synaptome/code/request');
    const sent = compacted ? {} : sentTo(sys.home, session);
    const named = namedInProject(project, text, { sent, most: LONGEST_CONTEXT - (output?.length ?? 0), lookup: () => scanned(project) });
    if (!named) return output;
    keepSent(sys.home, session, { ...sent, ...named.sent });
    appendSpool(sys.home, { ts: new Date().toISOString(), sid: session, host: host.id, ev: 'code', project, tokens: estimateTokens(named.text), reason: 'named in the request' });
    return withContext(host, output, named.text);
  } finally {
    sys.close();
  }
}
