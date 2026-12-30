import fs from 'node:fs';
import path from 'node:path';
import { PRODUCT, type RouteDecision, type RouteSelection, type Sys, appendSpool, estimateTokens, isSealed, openForHook } from '@synaptome/core';
import { decideRoute, joinWords, knownByName, recordHostContext, renderHostContext, storeDecision } from '@synaptome/router';
import { type Told, hookOutput, lineFor } from './hook-line';
import { meaningFor } from './meaning';
import type { HookAnswer, HookNote, HookRequest, ShortList } from './ranker-client';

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

export const aboutHook = (r: HookRequest) => ({ origin: 'hook', host: r.host.id });

export async function routeForHook(home: string | undefined, r: HookRequest, started: number, byMeaning = true): Promise<HookAnswer> {
  const notes: HookNote[] = [];
  const sys = openForHook(home, { busyMs: 250 });
  if (!sys) return { output: null, closed: true, notes };
  try {
    let byWords: RouteDecision | undefined;
    const matchWords = () => (byWords ??= decideRoute(sys, r.text, aboutHook(r)));
    const meaning = byMeaning
      ? await meaningFor(sys, r.text, r.launcher, matchWords).catch((e) => (notes.push({ level: 'problem', message: `meaning check skipped: ${(e as Error).message}` }), null))
      : null;
    return await deliver(sys, r, meaning ? meaning.filter(matchWords()) : joinWords(sys, matchWords()), { started, meaningMs: meaning?.ms, notes });
  } finally {
    sys.close();
  }
}

export function everyName(home: string, names: string[]): ShortList | null {
  const sys = openForHook(home, { busyMs: 250 });
  if (!sys) return null;
  try {
    if (!sys.settings().routing.hook.shortSkillList) return null;
    const known = new Set(knownByName(sys, names).values());
    return { near: names.filter((name) => known.has(name)), whole: names.filter((name) => !known.has(name)) };
  } finally {
    sys.close();
  }
}

export interface Delivery {
  started: number;
  meaningMs?: number;
  notes: HookNote[];
  neededPart?: (sys: Sys, s: RouteSelection, about: { decisionId: number; host: string; read: string; maxTokens: number }) => string | null;
}

export async function deliver(sys: Sys, r: HookRequest, decided: RouteDecision, { started, meaningMs, notes, neededPart }: Delivery): Promise<HookAnswer> {
  const { text, launcher, session, host } = r;
  const problem = (message: string) => notes.push({ level: 'problem', message });
  const d = { ...decided, id: 0 };
  let unstored: unknown;
  try {
    d.id = storeDecision(sys, d, aboutHook(r));
  } catch (e) {
    unstored = e;
    problem(`the decision was not stored: ${(e as Error).message}`);
  }
  const project = r.project || session?.project;
  const options = projectOptions(sys.home, project);
  const placed = new Map<string, string>();
  const ready = new Map<string, string>();
  if (d.id && d.selected.length && options.materialize && host.id === 'claude-code') {
    try {
      const { materializeSelection } = await import('./placing');
      const set = materializeSelection(sys, project!, d.selected.map((s) => s.capabilityId));
      for (const p of set.placed) {
        placed.set(p.capabilityId, p.skill);
        if (!set.created.includes(p.capabilityId)) ready.set(p.capabilityId, p.skill);
      }
      if (set.skipped.length) notes.push({ level: 'note', message: `not placed as project skills: ${set.skipped.map((s) => `${s.capabilityId} (${s.reason})`).join('; ')}` });
    } catch (e) {
      problem(`placing project skills failed: ${(e as Error).message}`);
    }
  }
  const fwd = (p: string) => p.replace(/\\/g, '/');
  const cli = launcher ? `node "${fwd(launcher)}" --home "${fwd(sys.home)}"` : PRODUCT.bin;
  const read = `${cli} activate <id>${d.id ? ` --decision ${d.id}` : ''}${host.id === 'claude-code' ? '' : ` --host ${host.id}`}`;
  const { maxTokens } = sys.settings().routing.hook;
  let given: string | null = null;
  if (neededPart && d.id && d.selected[0]?.parts && !ready.size) {
    try {
      given = neededPart(sys, d.selected[0], { decisionId: d.id, host: host.id, read, maxTokens });
    } catch (e) {
      problem(`the needed part of ${d.selected[0].capabilityId} was not given: ${(e as Error).message}`);
    }
  }
  const sent = given ? { text: given, offered: [d.selected[0].capabilityId] } : renderHostContext(sys, d, {
    loadNote: [ready.size && 'Those marked as project skills are available now: load them with the Skill tool by that name.', ready.size < d.selected.length && `To load one, run: ${read}`].filter(Boolean).join(' '),
    loadHint: (id) => (ready.has(id) ? `project skill "${ready.get(id)}" (Skill tool)` : ''),
  });
  let inline: { capabilityId: string; tokens: number; confidence: number; block: string } | null = null;
  if (sent.text && !given && options.inline) {
    try {
      const { inlineForDecision } = await import('./placing');
      inline = inlineForDecision(sys, d.selected).inlined;
    } catch (e) {
      problem(`inlining failed: ${(e as Error).message}`);
    }
  }
  let near = d.near ?? [];
  const others = `not verified for this task: ${near.map((n) => n.capabilityId).join(', ')}`;
  const closest = sent.text ? `${sent.text}\nAlso close, ${others}` : `Synaptome selected no skill. Closest by name and description, ${others}. To read one, run: ${read}`;
  if (inline || estimateTokens(closest) > maxTokens) near = [];
  const context = near.length ? closest : inline ? `${sent.text}

${inline.block}` : sent.text;
  const tokens = estimateTokens(context);
  const told: Told = sent.offered.length ? { kind: 'chosen', names: d.selected.filter((s) => sent.offered.includes(s.capabilityId)).map((s) => s.name) } : near.length ? { kind: 'close', names: near.map((n) => n.name) } : { kind: 'none' };
  if (!context && unstored) throw unstored;
  if (d.id) {
    try {
      recordHostContext(sys, d.id, { injectedTokens: tokens, injectedBytes: Buffer.byteLength(context), offered: sent.offered, ...(near.length ? { near: near.map((n) => n.capabilityId) } : {}), hookMs: Number((performance.now() - started).toFixed(1)), ...(meaningMs === undefined ? {} : { gateMs: meaningMs }), ...(placed.size ? { placed: Object.fromEntries(placed) } : {}), ...(inline ? { inlined: { capabilityId: inline.capabilityId, tokens: inline.tokens, confidence: inline.confidence } } : {}) } as any);
    } catch (e) {
      problem(`decision ${d.id} was not measured: ${(e as Error).message}`);
    }
  }
  if (session?.id) appendSpool(sys.home, { ts: new Date().toISOString(), sid: session.id, host: host.id, ev: 'prompt', project: session.project, decision: d.id || undefined, offered: sent.offered, tokens });
  return { output: hookOutput(host, context, lineFor(told, text)), notes };
}
