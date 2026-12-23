import fs from 'node:fs';
import path from 'node:path';
import { PRODUCT, type RouteDecision, appendSpool, estimateTokens, isSealed, openForHook } from '@synaptome/core';
import { decideRoute, defaultStrategy, droppedByMeaning, nearMatches, recordHostContext, renderHostContext, storeDecision } from '@synaptome/router';

export interface HookNote { level: 'problem' | 'note'; message: string }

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

export async function routeForHook(home: string | undefined, text: string, launcher: string | undefined, started: number, session?: { id: string; project?: string }, host: { id: string; event: string; plain: boolean } = { id: 'claude-code', event: 'UserPromptSubmit', plain: false }): Promise<{ output: string | null; closed?: boolean; notes: HookNote[] }> {
  const notes: HookNote[] = [];
  const sys = openForHook(home, { busyMs: 250 });
  if (!sys) return { output: null, closed: true, notes };
  const problem = (message: string) => notes.push({ level: 'problem', message });
  try {
    let filter: ((d: RouteDecision) => RouteDecision) | undefined;
    let gateMs: number | undefined;
    if ((sys.settings() as any).routing?.semanticGate?.enabled && defaultStrategy(sys).route(text).selected.length) {
      try {
        const g = await (await import('./semantic')).gateFor(sys, text);
        if (g) [filter, gateMs] = [g.filter, g.ms];
      } catch (e) {
        problem(`meaning check skipped: ${(e as Error).message}`);
      }
    }
    const about = { origin: 'hook', host: host.id, filter };
    const d = { ...decideRoute(sys, text, about), id: 0 };
    let unstored: unknown;
    try {
      d.id = storeDecision(sys, d, about);
    } catch (e) {
      unstored = e;
      problem(`the decision was not stored: ${(e as Error).message}`);
    }
    const project = process.env.CLAUDE_PROJECT_DIR || session?.project;
    const options = projectOptions(sys.home, project);
    const placed = new Map<string, string>();
    const ready = new Map<string, string>();
    if (d.id && d.selected.length && options.materialize && host.id === 'claude-code') {
      try {
        const { materializeSelection } = await import('./materialize');
        const r = materializeSelection(sys, project!, d.selected.map((s) => s.capabilityId));
        for (const p of r.placed) {
          placed.set(p.capabilityId, p.skill);
          if (!r.created.includes(p.capabilityId)) ready.set(p.capabilityId, p.skill);
        }
        if (r.skipped.length) notes.push({ level: 'note', message: `not placed as project skills: ${r.skipped.map((s) => `${s.capabilityId} (${s.reason})`).join('; ')}` });
      } catch (e) {
        problem(`placing project skills failed: ${(e as Error).message}`);
      }
    }
    const fwd = (p: string) => p.replace(/\\/g, '/');
    const cli = launcher ? `node "${fwd(launcher)}" --home "${fwd(sys.home)}"` : PRODUCT.bin;
    const sent = renderHostContext(sys, d, {
      loadNote: ready.size ? 'Those marked as project skills are available now: load them with the Skill tool by that name.' : `To load one: MCP tool get_capability, or run: ${cli} activate <id>${d.id ? ` --decision ${d.id}` : ''}`,
      loadHint: ready.size ? (id) => (ready.has(id) ? `project skill "${ready.get(id)}" (Skill tool)` : `get_capability("${id}", decision ${d.id})`) : undefined,
    });
    let inline: { capabilityId: string; tokens: number; confidence: number; block: string } | null = null;
    if (sent.text && options.inline) {
      try {
        const { inlineForDecision } = await import('./inline');
        const r = inlineForDecision(sys, d.selected);
        inline = r.inlined;
      } catch (e) {
        problem(`inlining failed: ${(e as Error).message}`);
      }
    }
    let near = sent.text || d.selected.length ? [] : nearMatches(sys, text, { max: 3, minShared: 3, exclude: droppedByMeaning(d) });
    const closest = `Synaptome selected no skill. Closest by name and description, not verified for this task: ${near.map((n) => n.capabilityId).join(', ')}. To read one: MCP tool get_capability, or run: ${cli} activate <id>`;
    if (estimateTokens(closest) > sys.settings().routing.hook.maxTokens) near = [];
    const context = near.length ? closest : inline ? `${sent.text}

${inline.block}` : sent.text;
    const tokens = estimateTokens(context);
    if (!context && unstored) throw unstored;
    if (d.id) {
      try {
        recordHostContext(sys, d.id, { injectedTokens: tokens, injectedBytes: Buffer.byteLength(context), offered: sent.offered, ...(near.length ? { near: near.map((n) => n.capabilityId) } : {}), hookMs: Number((performance.now() - started).toFixed(1)), ...(gateMs != null ? { gateMs } : {}), ...(placed.size ? { placed: Object.fromEntries(placed) } : {}), ...(inline ? { inlined: { capabilityId: inline.capabilityId, tokens: inline.tokens, confidence: inline.confidence } } : {}) } as any);
      } catch (e) {
        problem(`decision ${d.id} was not measured: ${(e as Error).message}`);
      }
    }
    if (session?.id) appendSpool(sys.home, { ts: new Date().toISOString(), sid: session.id, host: host.id, ev: 'prompt', project: session.project, decision: d.id || undefined, offered: sent.offered, tokens });
    if (!context) return { output: null, notes };
    if (host.plain) return { output: context, notes };
    return { output: JSON.stringify({ hookSpecificOutput: { hookEventName: host.event, additionalContext: context } }), notes };
  } finally {
    sys.close();
  }
}
