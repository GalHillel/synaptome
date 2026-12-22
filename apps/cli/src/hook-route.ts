import fs from 'node:fs';
import path from 'node:path';
import { PRODUCT, type RouteDecision, appendSpool, isSealed, openForHook } from '@synaptome/core';
import { defaultStrategy, recordHostContext, renderHostContext, routeTask } from '@synaptome/router';

/**
 * The routing step of the prompt hook, in a module of its own: the hook loads it dynamically, and because it imports
 * only these few functions statically, the bundle leaves out everything else (validation library, installers,
 * discovery). Returns the hook output, or null when nothing should be added; `noted` is a problem worth logging.
 */

/** What the person opted in to for this project (`bridge init --materialize`, `--inline`). A repository cannot opt itself in. */
function projectOptions(home: string, project: string | undefined): { materialize: boolean; inline: boolean } {
  if (!project) return { materialize: false, inline: false };
  try {
    const r = JSON.parse(fs.readFileSync(path.join(project, PRODUCT.bridgeFile), 'utf8'));
    if (!isSealed(home, project, 'bridge', r)) return { materialize: false, inline: false };
    return { materialize: r?.materialize === true, inline: r?.inline === true };
  } catch {
    return { materialize: false, inline: false };
  }
}

export async function routeForHook(home: string | undefined, text: string, launcher: string | undefined, started: number, session?: { id: string; project?: string }, host: { id: string; event: string; plain: boolean } = { id: 'claude-code', event: 'UserPromptSubmit', plain: false }): Promise<{ output: string | null; noted?: string }> {
  // Never creates, migrates or backs up anything; a missing, locked or other-version home means "say nothing".
  const sys = openForHook(home, { busyMs: 250 });
  if (!sys) return { output: null, noted: 'home missing, locked, or written by another version; prompt passed through unrouted' };
  let noted: string | undefined;
  try {
    // Similarity gate (D-039), only with the optional semantic add-on enabled and only when the router selects
    // something: the model is loaded then and never otherwise. Any problem leaves routing exactly as without it.
    let filter: ((d: RouteDecision) => RouteDecision) | undefined;
    let gateMs: number | undefined;
    if ((sys.settings() as any).routing?.semanticGate?.enabled && defaultStrategy(sys).route(text).selected.length) {
      try {
        const g = await (await import('./semantic')).gateFor(sys, text);
        if (g) [filter, gateMs] = [g.filter, g.ms];
      } catch (e) {
        noted = `meaning check skipped: ${(e as Error).message}`;
      }
    }
    const d = routeTask(sys, text, { origin: 'hook', host: host.id, filter });
    // Arm C (plan NG, M2): in a project that opted in, the selected capabilities are placed as project skills, where
    // the host already looks, so loading one needs only its own Skill tool. Loaded only when enabled.
    const project = process.env.CLAUDE_PROJECT_DIR || session?.project;
    const options = projectOptions(sys.home, project);
    const placed = new Map<string, string>();
    if (d.selected.length && options.materialize) {
      try {
        const { materializeSelection } = await import('./materialize');
        const r = materializeSelection(sys, project!, d.selected.map((s) => s.capabilityId));
        for (const p of r.placed) placed.set(p.capabilityId, p.skill);
        if (r.skipped.length) noted = `not placed as project skills: ${r.skipped.map((s) => `${s.capabilityId} (${s.reason})`).join('; ')}`;
      } catch (e) {
        noted = `placing project skills failed: ${(e as Error).message}`;
      }
    }
    // Summaries only. The full capability is loaded on demand, and only that load counts as an activation.
    const fwd = (p: string) => p.replace(/\\/g, '/');
    const cli = launcher ? `node "${fwd(launcher)}" --home "${fwd(sys.home)}"` : PRODUCT.bin;
    const sent = renderHostContext(sys, d, {
      loadNote: placed.size ? 'Those marked as project skills are available now: load them with the Skill tool by that name.' : `To load one: MCP tool get_capability, or run: ${cli} activate <id> --decision ${d.id}`,
      loadHint: placed.size ? (id) => (placed.has(id) ? `project skill "${placed.get(id)}" (Skill tool)` : `get_capability("${id}", decision ${d.id})`) : undefined,
    });
    // Arm D: the top capability's core, inlined at very high confidence (loaded only in projects that opted in).
    let inline: { capabilityId: string; tokens: number; confidence: number; block: string } | null = null;
    if (sent.text && options.inline) {
      try {
        const { inlineForDecision } = await import('./inline');
        const r = inlineForDecision(sys, d.selected);
        inline = r.inlined;
      } catch (e) {
        noted = `inlining failed: ${(e as Error).message}`;
      }
    }
    const context = inline ? `${sent.text}

${inline.block}` : sent.text;
    const tokens = Math.ceil(context.length / 4);
    recordHostContext(sys, d.id, { injectedTokens: tokens, injectedBytes: Buffer.byteLength(context), offered: sent.offered, hookMs: Number((performance.now() - started).toFixed(1)), ...(gateMs != null ? { gateMs } : {}), ...(placed.size ? { placed: Object.fromEntries(placed) } : {}), ...(inline ? { inlined: { capabilityId: inline.capabilityId, tokens: inline.tokens, confidence: inline.confidence } } : {}) } as any);
    // Which session this decision belongs to (OBSERVED: the host sent the session id with the prompt).
    if (session?.id) appendSpool(sys.home, { ts: new Date().toISOString(), sid: session.id, host: host.id, ev: 'prompt', project: session.project, decision: d.id, offered: sent.offered, tokens });
    if (!sent.text) return { output: null, noted }; // nothing qualified: add nothing to the host's context
    if (host.plain) return { output: context, noted };
    return { output: JSON.stringify({ hookSpecificOutput: { hookEventName: host.event, additionalContext: context } }), noted };
  } finally {
    sys.close();
  }
}
