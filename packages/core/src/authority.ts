export type Origin = string;
export const OWNER_CHANNELS = new Set(['owner-cli', 'tui']);
export const isOwnerChannel = (origin: Origin) => OWNER_CHANNELS.has(origin);

export const cliOrigin = (json: boolean) => (process.stdin.isTTY && process.stdout.isTTY && !json ? 'owner-cli' : 'cli');

const PROTECTED_GROUPS = ['policy', 'autonomy', 'hosts', 'providers'];
const PROTECTED_KEYS = ['discovery.sourceAdmission', 'discovery.curatedLists', 'discovery.disabledSources', 'routing.minConfidence', 'routing.semanticGate', 'workflow.approvalRequiredFor', 'workflow.policyApproves', 'workflow.shell', 'providers.privacy'];
export const isProtectedSetting = (key: string) =>
  PROTECTED_GROUPS.some((g) => key === g || key.startsWith(`${g}.`)) || PROTECTED_KEYS.some((k) => key === k || key.startsWith(`${k}.`) || k.startsWith(`${key}.`));

export const AUTONOMY_MODES = ['off', 'observe', 'autonomous', 'extended'];
const approvedOnlyMode = (m: unknown) => m === 'autonomous' || m === 'extended';
export function isTightening(key: string, value: unknown, current: unknown): boolean {
  if (key === 'autonomy.emergencyStop') return value === true;
  if (key === 'autonomy.mode') return typeof value === 'string' && AUTONOMY_MODES.indexOf(value) >= 0 && AUTONOMY_MODES.indexOf(value) <= AUTONOMY_MODES.indexOf(String(current)) && approvedOnlyMode(value) === approvedOnlyMode(current);
  if (key === 'autonomy.approvedOnly') return value === true;
  if (key === 'policy.legacyAutoApprove') return value === false;
  if (key === 'providers.privacy') return value === 'local-only';
  if (key === 'discovery.disabledSources') return Array.isArray(value) && Array.isArray(current) && current.every((id) => value.includes(id));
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

export function assertMayChangeSetting(key: string, value: unknown, current: unknown, origin: Origin) {
  if (key.split('.').some((s) => s === '__proto__' || s === 'constructor' || s === 'prototype')) throw new AuthorityError(`"${key}" is not a setting`);
  if (!isProtectedSetting(key) || isOwnerChannel(origin) || isTightening(key, value, current)) return;
  throw new AuthorityError(`"${key}" limits what Synaptome may do on its own: only the owner changes it, in an interactive terminal or the Terminal Workbench (this request came from "${origin}")`, `run it yourself in a terminal: synaptome config set ${key} <value>${key === 'autonomy.mode' ? '; to stop it from here: synaptome autonomy stop' : ''}`);
}

export function assertOwner(origin: Origin, what: string) {
  if (isOwnerChannel(origin)) return;
  throw new AuthorityError(`${what} is the owner's decision: it is accepted only from an interactive terminal or the Terminal Workbench (this request came from "${origin}")`);
}
