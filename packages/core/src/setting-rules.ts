import path from 'node:path';
import { PERMISSIONS } from './schema';

type Check = (value: any) => string | null;

const oneOf = (...allowed: string[]): Check => (v) => (allowed.includes(v) ? null : `must be one of ${allowed.join(', ')}`);
const amount = (min: number, max = Number.MAX_SAFE_INTEGER): Check => (v) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? null : `must be a number ${max === Number.MAX_SAFE_INTEGER ? `of at least ${min}` : `from ${min} to ${max}`}`);
const count = (min: number, max?: number): Check => (v) => amount(min, max)(v) ?? (Number.isInteger(v) ? null : 'must be a whole number');
const texts: Check = (v) => (Array.isArray(v) && v.every((x) => typeof x === 'string' && x.trim()) ? null : 'must be a list of texts');
const listOf = (check: Check): Check => (v) => (Array.isArray(v) ? (v.map(check).find(Boolean) ?? null) : 'must be a list');
const mapOf = (check: Check): Check => (v) => {
  for (const [key, entry] of Object.entries(v ?? {})) {
    const problem = check(entry);
    if (problem) return `"${key}" ${problem}`;
  }
  return null;
};
const text: Check = (v) => (typeof v === 'string' && v.trim() ? null : 'must be a text');
const price: Check = (v) => (v && typeof v === 'object' ? (amount(0)(v.input) ?? amount(0)(v.output)) : 'must be an object with input and output');
const url: Check = (v) => (typeof v === 'string' && /^https?:\/\//i.test(v) && URL.canParse(v) ? null : 'must be an http or https address');

const EFFECTS = ['deny', 'require-approval', 'allow-auto'];
const rule: Check = (v) => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 'must hold rules with id, when and effect';
  if (typeof v.id !== 'string' || !v.id.trim()) return 'must give every rule an id';
  if (!EFFECTS.includes(v.effect)) return `must give every rule an effect: ${EFFECTS.join(', ')}`;
  const conditions = v.when && typeof v.when === 'object' && !Array.isArray(v.when) ? Object.values(v.when).flat() : [];
  return conditions.length && conditions.every((x) => typeof x === 'string' && x.trim()) ? null : 'must give every rule a "when" with at least one field and text values';
};
const wholePath: Check = (v) => (typeof v === 'string' && path.isAbsolute(v) ? null : 'must be an absolute path');
const folder: Check = (v) => (v === '' || (typeof v === 'string' && path.isAbsolute(v)) ? null : 'must be empty or an absolute path');

const cadence = oneOf('hourly', 'daily', 'weekly', 'off');

export const SETTING_MAPS = new Set(['providers.models', 'providers.endpoints', 'providers.prices', 'discovery.intervals']);

const RULES: Record<string, Check> = {
  'providers.preferred': texts,
  'providers.disabled': texts,
  'providers.privacy': oneOf('any', 'local-only'),
  'providers.models': mapOf(text),
  'providers.models.anthropic': text,
  'providers.endpoints': mapOf(url),
  'providers.endpoints.openai': url,
  'providers.endpoints.ollama': url,
  'providers.prices': mapOf(price),
  'workflow.shell.allow': texts,
  'workflow.approvalRequiredFor': listOf(oneOf(...PERMISSIONS)),
  'workflow.policyApproves': listOf(oneOf(...PERMISSIONS)),
  'workflow.maxParallel': count(1, 64),
  'workflow.defaultTimeoutMs': count(1000, 86_400_000),
  'workflow.agenticCallTokens': count(1),
  'policy.autoInstallThreshold': amount(0, 100),
  'policy.autoInstall': oneOf('off', 'sandbox'),
  'policy.allowedLicenses': texts,
  'policy.denyPublishers': texts,
  'policy.denyNamePatterns': texts,
  'policy.rules': listOf(rule),
  'policy.defaultEffect': oneOf('allow-auto', 'require-approval'),
  'policy.officialPublishers': texts,
  'discovery.disabledSources': texts,
  'discovery.curatedLists': listOf((v) => (typeof v === 'string' && /^[\w.-]+\/[\w.-]+$/.test(v) ? null : 'must name repositories as owner/name')),
  'discovery.intervals': mapOf(cadence),
  'discovery.watchTickSeconds': amount(1, 86_400),
  'discovery.sourceAdmission': oneOf('ask', 'allow-listed-shapes'),
  'discovery.maxPerQuery': count(1, 10_000),
  'discovery.preferredCategories': texts,
  'discovery.excludedCategories': texts,
  'discovery.minQualityToRecommend': amount(0, 100),
  'autonomy.mode': oneOf('off', 'observe', 'autonomous', 'extended'),
  'autonomy.inventoryRoots': listOf(wholePath),
  'autonomy.publishers': texts,
  'autonomy.installRoots': listOf(wholePath),
  'autonomy.perTaskBudget': count(0),
  'autonomy.dailyBudget': count(0),
  'autonomy.failuresToTrip': count(1),
  'hosts.realInstallBudget': count(0),
  'hosts.targets': texts,
  'hosts.claudeProject': folder,
  'routing.minConfidence': amount(0, 1),
  'routing.maxCapabilities': count(1, 50),
  'routing.contextBudgetTokens': count(0),
  'routing.hook.maxTokens': count(0),
  'routing.hook.maxTokensPerCapability': count(0),
  'routing.hook.inlineMinConfidence': amount(0, 1),
  'routing.hook.inlineMaxTokens': count(0),
  'routing.semanticGate.minSimilarity': amount(-1, 1),
  'routing.semanticGate.minWords': count(0),
  'routing.semanticGate.model': text,
  'ui.theme': oneOf('auto', 'light', 'dark'),
  'service.retentionDays': count(1, 36_500),
  'service.backupsKept': count(1, 1000),
  'service.cacheBudgetMb': amount(0),
};

export function settingProblem(key: string, value: unknown): string | null {
  const check = RULES[key] ?? (key.startsWith('discovery.schedule.') ? cadence : key.startsWith('policy.weights.') ? amount(0, 100) : null);
  return check?.(value) ?? null;
}
