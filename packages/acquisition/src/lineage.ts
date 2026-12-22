import fs from 'node:fs';
import path from 'node:path';
import { type CapabilityRow, type Sys, getCandidate, getCapability, nowIso, parseFrontmatter, transitionCapability } from '@synaptome/core';
import { codeHolder, writeLedger } from './grants';

/* =====================================================================
 * The lineage of an owner's "no" (D-079). An approval the owner revoked or undid, or a capability the owner rejected,
 * stays withdrawn for everything that is recognisably the same capability: the same id, the same content, the same name
 * from the same code holder (a host install has no verified holder, so there the name alone decides), or the same text
 * under another name. No automatic approval (policy engine, standing grant, forge) lifts it; the owner approving the
 * withdrawn capability again does. It is recognition, not proof: a rewritten text under a new name is a new capability.
 * ===================================================================== */

/** Who approves or rejects without a person. Everyone else recorded in the lifecycle history is a person's decision. */
const AUTOMATIC = /^(policy(:.*)?|grant:.*|forge|registry|update|workflow|migration)$/;

export interface Withdrawal {
  id: string;
  name: string;
  holder: string | null;
  contentHash: string;
  what: string;
}

const key = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const holderOf = (sys: Sys, candidateId: string | null) => {
  const c = candidateId ? getCandidate(sys, candidateId) : null;
  return c && c.sourceId !== 'local-claude' ? codeHolder(c) : null;
};

/** Every withdrawal the owner has not lifted since. */
export function ownerWithdrawals(sys: Sys): Withdrawal[] {
  const rows = sys.db.all<{ capability_id: string; at: string; version: string; what: string; actor: string }>(
    `SELECT capability_id, at, version, 'its approval was revoked by the owner' what, 'owner' actor FROM decision_ledger WHERE action='revoke'
     UNION ALL SELECT capability_id, undone_at, version, 'an approval of it was undone by the owner', 'owner' FROM decision_ledger WHERE action='approve' AND undone_at IS NOT NULL
     UNION ALL SELECT capability_id, at, '', 'it was rejected by the owner', actor FROM capability_transitions WHERE to_status='rejected'
     UNION ALL SELECT capability_id, at, '', 'it was retired by the owner', actor FROM capability_transitions WHERE to_status='deprecated'`,
  );
  const out: Withdrawal[] = [];
  for (const r of rows) {
    if (AUTOMATIC.test(r.actor)) continue;
    const approvals = sys.db.all<{ actor: string }>("SELECT actor FROM capability_transitions WHERE capability_id=? AND to_status='approved' AND at > ?", r.capability_id, r.at);
    if (approvals.some((a) => !AUTOMATIC.test(a.actor))) continue; // the owner decided again
    const c = sys.db.get<{ name: string; candidate_id: string | null; content_hash: string | null }>('SELECT name, candidate_id, content_hash FROM capabilities WHERE id=?', r.capability_id);
    out.push({ id: r.capability_id, name: c?.name ?? r.capability_id, holder: holderOf(sys, c?.candidate_id ?? null), contentHash: r.version || c?.content_hash || '', what: r.what });
  }
  return out;
}

const wordsOf = (text: string) => new Set(parseFrontmatter(text).body.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean));
const seen = new Map<string, Set<string>>();
/** The words of a capability's entry text: from the snapshot of that version when there is one, else as last indexed. */
function indexedWords(sys: Sys, id: string, contentHash: string | null): Set<string> {
  const memo = `${sys.home}\n${id}\n${contentHash}`;
  let w = seen.get(memo);
  if (!w) {
    const snap = sys.db.get<{ snapshot_path: string }>('SELECT snapshot_path FROM capability_versions WHERE capability_id=? AND content_hash=?', id, contentHash ?? '')?.snapshot_path;
    const entry = snap ? path.join(snap, getCapability(sys, id)?.record.entryFile || 'SKILL.md') : '';
    const text = entry && fs.existsSync(entry) ? fs.readFileSync(entry, 'utf8') : sys.db.get<{ body: string }>('SELECT body FROM capabilities_fts WHERE rowid=(SELECT rowid FROM capabilities WHERE id=?)', id)?.body ?? '';
    if (seen.size > 500) seen.clear();
    seen.set(memo, (w = wordsOf(text)));
  }
  return w;
}
/** The same text but for small edits: at least 85% of the words of both together are in both. */
function sameText(a: Set<string>, b: Set<string>): boolean {
  if (!a.size || !b.size) return false;
  let both = 0;
  for (const w of a) if (b.has(w)) both++;
  return both / (a.size + b.size - both) >= 0.85;
}

/** The owner's withdrawal that covers this capability, or null. `live` is the content about to be decided on, when it
 *  was read again from the host. */
export function ownerWithdrawal(sys: Sys, cap: Pick<CapabilityRow, 'id' | 'name' | 'candidateId' | 'contentHash'>, live: { contentHash?: string; text?: string; name?: string } = {}): (Withdrawal & { why: string }) | null {
  const all = ownerWithdrawals(sys);
  if (!all.length) return null;
  const holder = holderOf(sys, cap.candidateId);
  const names = [cap.name, live.name ?? ''].map(key).filter(Boolean);
  const hashes = [cap.contentHash, live.contentHash].filter(Boolean);
  const hit = (w: Withdrawal, how: string) => ({ ...w, why: w.id === cap.id ? w.what : `${how} ${w.id}: ${w.what}` });
  for (const w of all) {
    if (w.id === cap.id) return hit(w, '');
    if (w.contentHash && hashes.includes(w.contentHash)) return hit(w, 'the same content as');
    if (names.includes(key(w.name)) && (w.holder === holder || w.holder === null || holder === null)) return hit(w, 'the same name and source as');
  }
  const text = live.text != null ? wordsOf(live.text) : indexedWords(sys, cap.id, cap.contentHash);
  const w = all.find((x) => sameText(text, indexedWords(sys, x.id, x.contentHash)));
  return w ? hit(w, 'nearly the same text as') : null;
}

/** After an owner's withdrawal: copies that were approved automatically go back to registered. What the owner approved
 *  by hand stays. Recorded as a consequence of the owner's decision, not as a failure (it does not trip the breaker). */
export function withdrawCopies(sys: Sys, by: string): string[] {
  const out: string[] = [];
  for (const { id } of sys.db.all<{ id: string }>("SELECT id FROM capabilities WHERE status='approved'")) {
    const last = sys.db.get<{ actor: string }>("SELECT actor FROM capability_transitions WHERE capability_id=? AND to_status='approved' ORDER BY id DESC LIMIT 1", id);
    if (!last || !AUTOMATIC.test(last.actor)) continue;
    const cap = getCapability(sys, id)!;
    const w = ownerWithdrawal(sys, cap);
    if (!w) continue;
    const reason = `withdrawn with ${w.id}: ${w.why}`;
    sys.db.tx(() => {
      transitionCapability(sys, id, 'registered', { reason, by });
      const adoption = (cap.record as any).adoption;
      if (adoption) writeAdoption(sys, cap, { ...adoption, suspendedAt: nowIso(), suspendReason: reason });
      writeLedger(sys, { capabilityId: id, version: String(cap.contentHash ?? ''), action: 'withdraw', permission: null, rule: 'owner decision', why: reason, evidence: [], changes: `${id}: approved → registered (an automatic approval of the same capability the owner withdrew)`, undo: `approve ${w.id} again, or this one by hand`, actor: by });
    });
    out.push(id);
  }
  return out;
}

/**
 * Changes one field of a stored, already valid record. The prompt hook reaches this on every routed prompt, so it does
 * not go through the record schema: that would load the validation library (450 kB) into the hook.
 */
export function writeAdoption(sys: Sys, cap: CapabilityRow, adoption: Record<string, unknown>) {
  sys.db.run('UPDATE capabilities SET record=?, updated_at=? WHERE id=?', JSON.stringify({ ...cap.record, adoption }), nowIso(), cap.id);
}
