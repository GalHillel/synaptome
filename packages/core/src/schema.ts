import { z } from 'zod';

export const SCHEMA_VERSION = 1;

export const KINDS = [
  'skill', 'agent', 'subagent', 'mcp-server', 'tool', 'hook', 'workflow', 'plugin', 'extension',
  'prompt', 'template', 'knowledge', 'model', 'memory-provider', 'eval-suite', 'connector',
] as const;
export type Kind = (typeof KINDS)[number];

export const TRUST = ['OFFICIAL_VERIFIED', 'VERIFIED_PUBLISHER', 'REVIEWED_COMMUNITY', 'EXPERIMENTAL', 'UNKNOWN', 'QUARANTINED', 'BLOCKED'] as const;
export type Trust = (typeof TRUST)[number];

export const TIERS = ['A', 'B', 'C'] as const;
export type Tier = (typeof TIERS)[number];

export const CANDIDATE_STATES = ['discovered', 'queued', 'quarantined', 'audited', 'registered', 'rejected', 'blocked'] as const;
export type CandidateState = (typeof CANDIDATE_STATES)[number];

export const CAPABILITY_STATUS = ['registered', 'approved', 'rejected', 'blocked', 'deprecated'] as const;
export type CapabilityStatus = (typeof CAPABILITY_STATUS)[number];

export const ADAPTER_STATUS = ['VERIFIED', 'PARTIALLY_VERIFIED', 'EXPERIMENTAL', 'UNSUPPORTED'] as const;
export type AdapterStatus = (typeof ADAPTER_STATUS)[number];

export const PERMISSIONS = ['read', 'write', 'delete', 'shell', 'network', 'browser', 'credentials', 'installation', 'configuration', 'publishing', 'api'] as const;
export type Permission = (typeof PERMISSIONS)[number];
export type PermissionSet = Record<Permission, boolean>;
export const noPermissions = (): PermissionSet => Object.fromEntries(PERMISSIONS.map((p) => [p, false])) as PermissionSet;

const strs = /* @__PURE__ */ z.array(z.string()).default([]);

export const CapabilityRecord = /* @__PURE__ */ z
  .object({
    id: z.string(),
    schemaVersion: z.number().default(SCHEMA_VERSION),
    name: z.string(),
    description: z.string().default(''),
    kind: z.enum(KINDS),
    domain: z.string().default('general'),
    category: z.string().default(''),
    tags: strs,
    supportedTasks: strs,
    activation: strs,
    exclusion: strs,
    inputs: strs,
    outputs: strs,
    platforms: strs,
    dependencies: strs,
    permissions: z.record(z.string(), z.boolean()).default(noPermissions()),
    networkRequired: z.boolean().default(false),
    filesystemRequired: z.boolean().default(false),
    executables: strs,
    publisher: z.string().default(''),
    repository: z.string().default(''),
    release: z.string().default(''),
    commit: z.string().default(''),
    license: z
      .object({ spdx: z.string().default(''), evidence: z.string().default(''), compatible: z.enum(['yes', 'no', 'unknown']).default('unknown') })
      .prefault({}),
    provenance: z
      .object({
        sourceId: z.string().default(''),
        url: z.string().default(''),
        fetchedAt: z.string().default(''),
        verified: z.boolean().default(false),
        method: z.string().default(''),
      })
      .prefault({}),
    verification: z.enum(['verified', 'partial', 'unverified']).default('unverified'),
    security: z
      .object({ tier: z.enum(TIERS).default('C'), trust: z.enum(TRUST).default('UNKNOWN'), critical: z.number().default(0), findings: z.number().default(0) })
      .prefault({}),
    quality: z
      .object({ total: z.number().nullable().default(null), dimensions: z.record(z.string(), z.any()).default({}), unknowns: strs })
      .prefault({}),
    contextCost: z.number().default(0),
    benchmarks: z.array(z.any()).default([]),
    weaknesses: strs,
    conflicts: strs,
    alternatives: strs,
    installLocations: strs,
    updateStatus: z.enum(['current', 'update-available', 'unknown']).default('unknown'),
    lastAuditAt: z.string().default(''),
    entryFile: z.string().default(''),
    fileCount: z.number().default(0),
  })
  .passthrough();
export type CapabilityRecord = z.infer<typeof CapabilityRecord>;

export interface RateState {
  limit?: number;
  remaining?: number;
  resetAt?: string;
  note?: string;
}

export interface CandidateDraft {
  externalId: string;
  kind: Kind;
  name: string;
  description: string;
  url?: string;
  repo?: string;
  ref?: string;
  path?: string;
  publisher?: string;
  licenseSpdx?: string;
  licenseEvidence?: string;
  stars?: number;
  pushedAt?: string;
  topics?: string[];
  upstreamVersion?: string;
  upstreamStatus?: 'active' | 'deprecated' | 'deleted';
  publishedAt?: string;
  signals?: Record<string, string | number | boolean>;
  raw?: unknown;
}

type StatedRepo = { repo?: string | null; signals?: Record<string, unknown> | null };
export const listingRepo = (c: StatedRepo): string | null => (typeof c.signals?.statedRepo === 'string' ? c.signals.statedRepo : null);
export const linkedRepo = (c: StatedRepo): string | null => c.repo ?? listingRepo(c);

export interface FetchedFile {
  path: string;
  content: string;
  size: number;
  binary?: boolean;
}
export interface FetchedPackage {
  files: FetchedFile[];
  ref?: string;
  license?: { spdx?: string; evidence?: string };
  skipped: { path: string; reason: string }[];
  provenance: { url: string; method: string; verified: boolean };
}

export interface SearchRequest {
  mode: 'broad' | 'incremental' | 'need' | 'full';
  query?: string;
  limit: number;
  budget?: number;
  cursor?: any;
  signal?: AbortSignal;
  onPage?: (page: { drafts: CandidateDraft[]; cursor: unknown }) => void;
}
export interface SearchResult {
  drafts: CandidateDraft[];
  cursor?: any;
  rate?: RateState;
  notes?: string[];
  requests?: number;
  stoppedEarly?: string;
}

export interface SourceTerms {
  allowed: boolean;
  basis: string;
  checkedAt?: string;
}

export interface DiscoveryConnector {
  id: string;
  kind: string;
  title: string;
  description: string;
  official: boolean;
  root?: string;
  supportsFullSync?: boolean;
  terms?: SourceTerms;
  health(): Promise<{ ok: boolean; detail: string; authenticated: boolean; rate?: RateState }>;
  search(req: SearchRequest): Promise<SearchResult>;
  fetchPackage(c: { externalId: string; repo?: string | null; ref?: string | null; path?: string | null; raw?: any }): Promise<FetchedPackage>;
  checkUpdate?(c: { externalId: string; repo?: string | null; ref?: string | null; path?: string | null; upstreamVersion?: string | null; raw?: any }): Promise<{ changed: boolean; ref?: string; version?: string; detail?: string; publisher?: string; repo?: string; upstreamStatus?: 'active' | 'deprecated' | 'deleted' }>;
}

export interface CapabilityProvider {
  id: string;
  read(capabilityId: string): { files: FetchedFile[]; contentHash: string } | null;
}

export interface HostDetection {
  present: boolean;
  detail: string;
  root?: string;
  version?: string;
}
export interface TargetOps {
  exists(target: string): boolean;
  onlyRecordLeft(target: string): boolean;
  owner(target: string): string | null;
  fingerprint(target: string): string | null;
  payloadHash(target: string): string | null;
  backup(target: string, dir: string): void;
  restore(dir: string, target: string): void;
  discard(target: string): void;
}

export interface HostAdapter {
  id: string;
  title: string;
  status: AdapterStatus;
  statusEvidence: string;
  supportedKinds: Kind[];
  detect(): HostDetection;
  targetFor(cap: { id: string; name: string; kind: Kind }, scope: 'sandbox' | 'real', sandboxRoot: string): string;
  materialize(cap: CapabilityRecord, files: FetchedFile[], target: string): void;
  verify(cap: CapabilityRecord, target: string): { ok: boolean; detail: string };
  remove(target: string): void;
  ops: TargetOps;
  preflight?(cap: CapabilityRecord, files: FetchedFile[], target: string): string | null;
}

export interface TaskAnalysis {
  task: string;
  terms: string[];
  domains: { id: string; score: number; matched: string[] }[];
  complexity: 'trivial' | 'small' | 'medium' | 'large';
  sensitivity: 'normal' | 'elevated';
  stages: string[];
  intent?: { kind: string; reason: string };
  read?: string;
  unread?: string[];
  outcome?: { value: 'success' | 'partial' | 'failed'; detail: string; at: string; activations: number; evidence: string };
}
export interface RouteSelection {
  capabilityId: string;
  name: string;
  kind: Kind;
  role: string;
  score: number;
  reasons: string[];
  installed: boolean;
  confidence?: number;
  evidence?: string[];
  parts?: number[];
}
export interface NearMatch {
  capabilityId: string;
  name: string;
  description: string;
  covers: string[];
}

export interface RouteDecision {
  id?: number;
  task: string;
  strategy: string;
  analysis: TaskAnalysis;
  selected: RouteSelection[];
  excluded: { capabilityId: string; name: string; reason: string }[];
  gaps: { domain: string; term: string; reason: string }[];
  plan: { step: number; stage: string; capabilityIds: string[]; verify: string }[];
  near?: NearMatch[];
  metrics?: { ms: number; candidates: number; qualified: number; injectedTokens?: number; injectedBytes?: number; offered?: string[]; hookMs?: number };
}
export interface RoutingStrategy {
  id: string;
  route(task: string, opts?: { host?: string; max?: number }): RouteDecision;
}

export interface WorkflowExecutor {
  id: string;
  execute(decision: RouteDecision): Promise<{ status: 'planned' | 'completed' | 'failed'; trace: unknown[] }>;
}

export interface ModelProvider {
  id: string;
  title: string;
  availability(): Promise<{ available: boolean; authenticated: boolean; detail: string }>;
  complete(req: { prompt: string; system?: string; cwd?: string; timeoutMs?: number; extraArgs?: string[]; maxTokens?: number; signal?: AbortSignal }): Promise<{ ok: boolean; text: string; truncated?: boolean; error?: string; raw?: unknown; ms: number; usage?: { inputTokens: number; outputTokens: number }; failure?: import('./failures').ProviderFailure }>;
}

export interface EvalCase {
  id: string;
  prompt: string;
  must: string[];
  mustNot?: string[];
}
export interface EvalCaseResult {
  caseId: string;
  variant: string;
  passed: boolean;
  detail: string;
  ms?: number;
}
export interface EvaluationRunner {
  id: string;
  run(input: { cases: EvalCase[]; variants: { id: string; system?: string }[] }): Promise<{ status: 'completed' | 'blocked'; blocker?: string; results: EvalCaseResult[] }>;
}

export interface GateCheck {
  id: string;
  label: string;
  result: 'pass' | 'fail' | 'unknown';
  evidence: string;
}
export interface PermissionPolicy {
  id: string;
  evaluate(capabilityId: string, host: string): { checks: GateCheck[]; passed: boolean; decision: 'auto-promote' | 'needs-approval' | 'blocked' };
}
