// Service configuration loaded from environment variables.

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Config {
  readonly port: number;
  readonly databaseUrl: string;
  readonly logLevel: LogLevel;
  readonly features: readonly string[];
  readonly enableMetrics: boolean;
}

export interface ConfigIssue {
  key: string;
  message: string;
}

export class ConfigError extends Error {
  readonly issues: ConfigIssue[];

  constructor(issues: ConfigIssue[]) {
    super(`Invalid configuration: ${issues.map((i) => `${i.key}: ${i.message}`).join('; ')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

const LOG_LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error'];
const TRUE_WORDS = new Set(['true', '1', 'yes', 'on']);
const FALSE_WORDS = new Set(['false', '0', 'no', 'off']);

function read(env: Record<string, string | undefined>, key: string): string | undefined {
  const raw = Object.prototype.hasOwnProperty.call(env, key) ? env[key] : undefined;
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

export function loadConfig(env: Record<string, string | undefined>): Config {
  const issues: ConfigIssue[] = [];

  let port = 3000;
  const rawPort = read(env, 'PORT');
  if (rawPort !== undefined) {
    const value = /^\d+$/.test(rawPort) ? Number(rawPort) : NaN;
    if (Number.isInteger(value) && value >= 1 && value <= 65535) port = value;
    else issues.push({ key: 'PORT', message: `must be an integer from 1 to 65535, got "${rawPort}"` });
  }

  let databaseUrl = '';
  const rawUrl = read(env, 'DATABASE_URL');
  if (rawUrl === undefined) {
    issues.push({ key: 'DATABASE_URL', message: 'is required' });
  } else {
    let protocol: string | undefined;
    try {
      protocol = new URL(rawUrl).protocol;
    } catch {
      protocol = undefined;
    }
    if (protocol === 'postgres:' || protocol === 'postgresql:') databaseUrl = rawUrl;
    else issues.push({ key: 'DATABASE_URL', message: 'must be a postgres:// or postgresql:// URL' });
  }

  let logLevel: LogLevel = 'info';
  const rawLevel = read(env, 'LOG_LEVEL');
  if (rawLevel !== undefined) {
    const lower = rawLevel.toLowerCase();
    if ((LOG_LEVELS as readonly string[]).includes(lower)) logLevel = lower as LogLevel;
    else issues.push({ key: 'LOG_LEVEL', message: `must be one of ${LOG_LEVELS.join(', ')}` });
  }

  const features: string[] = [];
  const rawFeatures = read(env, 'FEATURES');
  if (rawFeatures !== undefined) {
    for (const item of rawFeatures.split(',')) {
      const name = item.trim();
      if (name !== '' && !features.includes(name)) features.push(name);
    }
  }

  let enableMetrics = false;
  const rawMetrics = read(env, 'ENABLE_METRICS');
  if (rawMetrics !== undefined) {
    const lower = rawMetrics.toLowerCase();
    if (TRUE_WORDS.has(lower)) enableMetrics = true;
    else if (FALSE_WORDS.has(lower)) enableMetrics = false;
    else issues.push({ key: 'ENABLE_METRICS', message: 'must be true/false, 1/0, yes/no or on/off' });
  }

  if (issues.length > 0) throw new ConfigError(issues);

  return Object.freeze({
    port,
    databaseUrl,
    logLevel,
    features: Object.freeze(features),
    enableMetrics,
  });
}
