/* =====================================================================
 * The authorization boundary (D-075): who may change what the policy engine is allowed to do.
 *
 * Authorization limits (the autonomy profile, policy rules and lists, host install limits, source admission) are
 * changed only through the owner's channel: an interactive terminal (stdin and stdout are terminals) or the Terminal
 * Workbench, which needs one. Every other surface (the Web API, MCP, hooks, workflows, agents, scripts) may read them
 * and may tighten them (emergency stop, a lower autonomy mode), never loosen them. The same rule is applied by the CLI
 * and by the service, so a request refused on one surface is refused on all of them.
 *
 * Limit (stated, not hidden): a process running as the same user can fake a terminal or write the database directly.
 * The boundary against such a process is the host's own permission system; Synaptome records, it cannot prevent.
 * ===================================================================== */

export type Origin = string;
/** Surfaces through which a person acts: the interactive CLI and the TUI. */
export const OWNER_CHANNELS = new Set(['owner-cli', 'tui']);
export const isOwnerChannel = (origin: Origin) => OWNER_CHANNELS.has(origin);

/** The CLI's origin: the owner's channel only when both ends are a terminal and no machine output is requested. `json` has
 *  no default: a call that forgets it would treat a scripted run as the owner's (D-079). */
export const cliOrigin = (json: boolean) => (process.stdin.isTTY && process.stdout.isTTY && !json ? 'owner-cli' : 'cli');

/** Whole groups, and single keys inside otherwise ordinary groups (D-076: review F1 and suspected keys). */
const PROTECTED_GROUPS = ['policy', 'autonomy', 'hosts', 'providers']; // providers: D-077 (review 2, M3)
const PROTECTED_KEYS = ['discovery.sourceAdmission', 'discovery.disabledSources', 'routing.minConfidence', 'routing.strategy', 'routing.semanticGate', 'workflow.approvalRequiredFor', 'workflow.policyApproves', 'workflow.shell', 'providers.privacy']; // not routing.hook.inlineMinConfidence: it changes delivery of eligible capabilities, not what is authorized (D-077)
/** Protected: a key in a protected group, a protected key or anything under it, or a PARENT of a protected key
 *  (setting `discovery` as a whole object would otherwise replace `discovery.sourceAdmission`). */
export const isProtectedSetting = (key: string) =>
  PROTECTED_GROUPS.some((g) => key === g || key.startsWith(`${g}.`)) || PROTECTED_KEYS.some((k) => key === k || key.startsWith(`${k}.`) || k.startsWith(`${key}.`));

export const AUTONOMY_MODES = ['off', 'observe', 'autonomous', 'extended'];
/** In these only approved capabilities are routed, served and placed. Leaving them brings unapproved host skills back, so
 *  it is not a tightening (D-079); the emergency stop is what anyone may use. */
const approvedOnlyMode = (m: unknown) => m === 'autonomous' || m === 'extended';
/** True when the change can only reduce what is done automatically. */
export function isTightening(key: string, value: unknown, current: unknown): boolean {
  if (key === 'autonomy.emergencyStop') return value === true;
  if (key === 'autonomy.mode') return typeof value === 'string' && AUTONOMY_MODES.indexOf(value) >= 0 && AUTONOMY_MODES.indexOf(value) <= AUTONOMY_MODES.indexOf(String(current)) && approvedOnlyMode(value) === approvedOnlyMode(current);
  if (key === 'autonomy.approvedOnly') return value === true;
  if (key === 'policy.legacyAutoApprove') return value === false;
  // The meaning check only removes selections: turning it on, raising its floor, or applying it to shorter prompts.
  if (key === 'routing.semanticGate.enabled') return value === true;
  if (key === 'routing.semanticGate.minSimilarity') return typeof value === 'number' && typeof current === 'number' && value >= current;
  if (key === 'routing.semanticGate.minWords') return typeof value === 'number' && typeof current === 'number' && value <= current;
  return false;
}

export class AuthorityError extends Error {
  code = 'owner-only' as const;
  constructor(message: string, public hint?: string) {
    super(message);
    this.name = 'AuthorityError';
  }
}

/** Throws unless `origin` may set `key` to `value`. */
export function assertMayChangeSetting(key: string, value: unknown, current: unknown, origin: Origin) {
  if (key.split('.').some((s) => s === '__proto__' || s === 'constructor' || s === 'prototype')) throw new AuthorityError(`"${key}" is not a setting`);
  if (!isProtectedSetting(key) || isOwnerChannel(origin) || isTightening(key, value, current)) return;
  throw new AuthorityError(`"${key}" limits what Synaptome may do on its own: only the owner changes it, in an interactive terminal or the Terminal Workbench (this request came from "${origin}")`, `run it yourself in a terminal: synaptome config set ${key} <value>${key === 'autonomy.mode' ? '; to stop it from here: synaptome autonomy stop' : ''}`);
}

/** Throws unless the request comes from the owner's channel (grants, rules, profile, manual approval, resume). */
export function assertOwner(origin: Origin, what: string) {
  if (isOwnerChannel(origin)) return;
  throw new AuthorityError(`${what} is the owner's decision: it is accepted only from an interactive terminal or the Terminal Workbench (this request came from "${origin}")`);
}
