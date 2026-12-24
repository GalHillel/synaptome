import type { Db } from './db';
import { searchable } from './text';

interface Migration {
  version: number;
  name: string;
  sql: string;
  after?: (db: Db) => void;
}

const FTS_TAGS_FROM_RECORD = `trim(
  coalesce((SELECT group_concat(value, ' ') FROM json_each(c.record, '$.tags')), '') || ' ' ||
  coalesce(c.domain, '') || ' ' || coalesce(c.category, '') || ' ' || c.kind || ' ' ||
  coalesce((SELECT group_concat(value, ' ') FROM json_each(c.record, '$.supportedTasks')), '') || ' ' ||
  coalesce((SELECT group_concat(value, ' ') FROM json_each(c.record, '$.activation') WHERE lower(ltrim(value)) NOT LIKE 'requires:%' AND lower(ltrim(value)) NOT LIKE 'never:%'), '')
)`;

export const MIGRATIONS: Migration[] = [
  {
    version: 1,
    name: 'initial lifecycle schema',
    sql: `
CREATE TABLE sources (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, official INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1, cursor TEXT, health TEXT NOT NULL DEFAULT 'unknown',
  health_detail TEXT, rate TEXT, last_scan_at TEXT, last_ok_at TEXT, created_at TEXT NOT NULL
);
CREATE TABLE scan_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, mode TEXT NOT NULL, query TEXT,
  origin TEXT NOT NULL DEFAULT 'cli', started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL,
  found INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL DEFAULT 0, updated INTEGER NOT NULL DEFAULT 0,
  unchanged INTEGER NOT NULL DEFAULT 0, error TEXT, notes TEXT, rate TEXT
);
CREATE TABLE candidates (
  id TEXT PRIMARY KEY, source_id TEXT NOT NULL, external_id TEXT NOT NULL, kind TEXT NOT NULL,
  name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', url TEXT, repo TEXT, ref TEXT, path TEXT,
  publisher TEXT, license_spdx TEXT, license_evidence TEXT, stars INTEGER, pushed_at TEXT, topics TEXT,
  upstream_version TEXT, signals TEXT, raw TEXT,
  state TEXT NOT NULL DEFAULT 'discovered', rank REAL NOT NULL DEFAULT 0, rank_reasons TEXT,
  recommended_action TEXT, files TEXT, content_hash TEXT, norm_hash TEXT, quarantine_path TEXT,
  duplicate_of TEXT, overlap TEXT, capability_id TEXT, update_available INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, first_scan_id INTEGER, last_scan_id INTEGER,
  UNIQUE (source_id, external_id)
);
CREATE INDEX candidates_state ON candidates(state);
CREATE INDEX candidates_hash ON candidates(content_hash);

CREATE TABLE audits (
  id INTEGER PRIMARY KEY AUTOINCREMENT, subject_type TEXT NOT NULL, subject_id TEXT NOT NULL,
  content_hash TEXT, tier TEXT NOT NULL, trust TEXT NOT NULL, license TEXT, findings TEXT NOT NULL,
  permissions TEXT, summary TEXT, critical INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
);
CREATE INDEX audits_subject ON audits(subject_id);
CREATE TABLE scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT, subject_id TEXT NOT NULL, total REAL, dimensions TEXT NOT NULL,
  unknowns TEXT NOT NULL, weights TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX scores_subject ON scores(subject_id);
CREATE TABLE capabilities (
  id TEXT PRIMARY KEY, schema_version INTEGER NOT NULL, name TEXT NOT NULL, description TEXT NOT NULL,
  kind TEXT NOT NULL, domain TEXT, category TEXT, tags TEXT, publisher TEXT, origin TEXT NOT NULL DEFAULT 'discovered',
  status TEXT NOT NULL DEFAULT 'registered', trust TEXT NOT NULL DEFAULT 'UNKNOWN', tier TEXT NOT NULL DEFAULT 'C',
  quality REAL, context_cost INTEGER, version TEXT, content_hash TEXT, snapshot_path TEXT, candidate_id TEXT,
  record TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE VIRTUAL TABLE capabilities_fts USING fts5(id UNINDEXED, name, description, tags, body, tokenize='porter unicode61');
CREATE TABLE capability_versions (
  capability_id TEXT NOT NULL, content_hash TEXT NOT NULL, version TEXT, snapshot_path TEXT NOT NULL,
  ref TEXT, created_at TEXT NOT NULL, PRIMARY KEY (capability_id, content_hash)
);
CREATE TABLE gate_results (
  id INTEGER PRIMARY KEY AUTOINCREMENT, capability_id TEXT NOT NULL, host TEXT, checks TEXT NOT NULL,
  passed INTEGER NOT NULL, decision TEXT NOT NULL, decided_by TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE relations (
  src TEXT NOT NULL, rel TEXT NOT NULL, dst TEXT NOT NULL, weight REAL NOT NULL DEFAULT 1, evidence TEXT,
  created_at TEXT NOT NULL, PRIMARY KEY (src, rel, dst)
);

CREATE TABLE installations (
  id TEXT PRIMARY KEY, capability_id TEXT NOT NULL, host TEXT NOT NULL, scope TEXT NOT NULL,
  target_path TEXT NOT NULL, version TEXT, content_hash TEXT NOT NULL, status TEXT NOT NULL,
  previous_id TEXT, backup_path TEXT, verified INTEGER NOT NULL DEFAULT 0, verify_detail TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE route_decisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, origin TEXT NOT NULL, strategy TEXT NOT NULL,
  analysis TEXT NOT NULL, selected TEXT NOT NULL, excluded TEXT NOT NULL, gaps TEXT NOT NULL,
  plan TEXT, created_at TEXT NOT NULL
);
CREATE TABLE activations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, decision_id INTEGER, capability_id TEXT NOT NULL, host TEXT NOT NULL,
  reason TEXT, served_bytes INTEGER, served_at TEXT NOT NULL, outcome TEXT, outcome_detail TEXT, outcome_at TEXT
);

CREATE TABLE gaps (
  id INTEGER PRIMARY KEY AUTOINCREMENT, term TEXT NOT NULL UNIQUE, domain TEXT, hits INTEGER NOT NULL DEFAULT 1,
  sample_task TEXT, status TEXT NOT NULL DEFAULT 'open', first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
);
CREATE TABLE forge_candidates (
  id TEXT PRIMARY KEY, gap TEXT, name TEXT NOT NULL, state TEXT NOT NULL, path TEXT NOT NULL,
  record TEXT NOT NULL, decision TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE TABLE eval_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, subject_id TEXT NOT NULL, suite TEXT NOT NULL, runner TEXT NOT NULL,
  status TEXT NOT NULL, results TEXT NOT NULL, summary TEXT NOT NULL, created_at TEXT NOT NULL
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, type TEXT NOT NULL, subject TEXT, origin TEXT, payload TEXT
);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
`,
  },
  {
    version: 2,
    name: 'lifecycle transitions, dependencies, source health and budgets, notifications, trigger statements indexed',
    sql: `
CREATE TABLE capability_transitions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, capability_id TEXT NOT NULL, from_status TEXT, to_status TEXT NOT NULL,
  reason TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX capability_transitions_cap ON capability_transitions (capability_id, id);
INSERT INTO capability_transitions (capability_id, from_status, to_status, reason, actor, at)
  SELECT id, NULL, status, 'state at schema v2 (history before this point is in the events table)', 'migration', updated_at FROM capabilities;

CREATE TABLE dependencies (
  capability_id TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('capability','package','tool','runtime','service')),
  name TEXT NOT NULL, spec TEXT, required INTEGER NOT NULL DEFAULT 1, evidence TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY (capability_id, kind, name)
);

ALTER TABLE sources ADD COLUMN failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN backoff_until TEXT;
ALTER TABLE sources ADD COLUMN budget TEXT;
ALTER TABLE sources ADD COLUMN terms TEXT;
CREATE TABLE source_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source_id TEXT NOT NULL, at TEXT NOT NULL, ok INTEGER NOT NULL,
  detail TEXT, latency_ms INTEGER, requests INTEGER
);
CREATE INDEX source_checks_source ON source_checks (source_id, id);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT NOT NULL, level TEXT NOT NULL CHECK (level IN ('info','notice','warning','action')),
  kind TEXT NOT NULL, subject TEXT, title TEXT NOT NULL, body TEXT, dedupe_key TEXT UNIQUE, read_at TEXT
);

UPDATE capabilities_fts SET tags = (SELECT ${FTS_TAGS_FROM_RECORD} FROM capabilities c WHERE c.id = capabilities_fts.id)
  WHERE id IN (SELECT id FROM capabilities);
`,
  },
  {
    version: 3,
    name: 'indexes for registry filters, sorting and installation lookups at scale',
    sql: `
CREATE INDEX IF NOT EXISTS capabilities_status_quality ON capabilities (status, quality DESC);
CREATE INDEX IF NOT EXISTS capabilities_quality ON capabilities (quality DESC);
CREATE INDEX IF NOT EXISTS capabilities_name_nocase ON capabilities (name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS capabilities_updated ON capabilities (updated_at DESC);
CREATE INDEX IF NOT EXISTS capabilities_kind ON capabilities (kind);
CREATE INDEX IF NOT EXISTS capabilities_domain ON capabilities (domain);
CREATE INDEX IF NOT EXISTS capabilities_origin_status ON capabilities (origin, status);
CREATE INDEX IF NOT EXISTS capabilities_candidate ON capabilities (candidate_id);
CREATE INDEX IF NOT EXISTS installations_capability ON installations (capability_id, status);
CREATE INDEX IF NOT EXISTS candidates_source ON candidates (source_id);
CREATE INDEX IF NOT EXISTS activations_capability ON activations (capability_id);
CREATE INDEX IF NOT EXISTS events_type ON events (type, id);
CREATE INDEX IF NOT EXISTS scan_runs_source_mode ON scan_runs (source_id, mode, started_at);
`,
  },
  {
    version: 4,
    name: 'installed tree fingerprint, so rollback and uninstall can tell when installed files were edited afterwards',
    sql: `
ALTER TABLE installations ADD COLUMN tree_hash TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS installations_one_live_per_target ON installations (host, scope, target_path) WHERE status = 'installed';
`,
  },
  {
    version: 5,
    name: 'workflow runs and step runs (each completed step output is the checkpoint a resumed run continues from)',
    sql: `
CREATE TABLE workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  workflow_version TEXT,
  definition TEXT NOT NULL,
  inputs TEXT NOT NULL,
  granted TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,
  error TEXT,
  cancel_requested INTEGER NOT NULL DEFAULT 0,
  owner_pid INTEGER,
  heartbeat_at TEXT,
  started_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE step_runs (
  run_id TEXT NOT NULL REFERENCES workflow_runs(id),
  step_id TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  input TEXT,
  output TEXT,
  error TEXT,
  log TEXT NOT NULL DEFAULT '[]',
  approval TEXT,
  started_at TEXT,
  finished_at TEXT,
  PRIMARY KEY (run_id, step_id)
);
CREATE INDEX workflow_runs_status ON workflow_runs (status, updated_at);
CREATE INDEX workflow_runs_workflow ON workflow_runs (workflow_id, created_at);
`,
  },
  {
    version: 6,
    name: 'model provider checks: a provider is VERIFIED only by a recorded successful live call',
    sql: `
CREATE TABLE provider_checks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT NOT NULL,
  model TEXT,
  ok INTEGER NOT NULL,
  detail TEXT NOT NULL,
  ms INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX provider_checks_provider ON provider_checks (provider_id, id);
`,
  },
  {
    version: 7,
    name: 'agent calls (the trace and the budget ledger of every model call an agent makes) and the per-run blackboard',
    sql: `
CREATE TABLE agent_calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model TEXT,
  ok INTEGER NOT NULL,
  error TEXT,
  input_tokens INTEGER,
  output_tokens INTEGER,
  cost_usd REAL,
  ms INTEGER,
  prompt_chars INTEGER,
  output_chars INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX agent_calls_run ON agent_calls (run_id, id);
CREATE TABLE blackboard (
  run_id TEXT NOT NULL,
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  step_id TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (run_id, key)
);
`,
  },
  {
    version: 8,
    name: 'evaluation sets: cases with a train/held-out split and recorded authorship',
    sql: `
CREATE TABLE eval_sets (
  id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE eval_cases (
  set_id TEXT NOT NULL REFERENCES eval_sets(id),
  id TEXT NOT NULL,
  split TEXT NOT NULL,
  kind TEXT NOT NULL,
  prompt TEXT NOT NULL,
  must TEXT NOT NULL DEFAULT '[]',
  must_not TEXT NOT NULL DEFAULT '[]',
  author TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (set_id, id)
);
CREATE INDEX eval_cases_split ON eval_cases (set_id, split, kind);
`,
  },
  {
    version: 9,
    name: 'full-text rows keyed by the capability row id (an id lookup in FTS5 scanned the whole index on every write)',
    sql: `
CREATE TEMP TABLE fts_carry AS SELECT id, name, description, tags, body FROM capabilities_fts;
DELETE FROM capabilities_fts;
INSERT INTO capabilities_fts (rowid, id, name, description, tags, body)
  SELECT c.rowid, t.id, t.name, t.description, t.tags, t.body FROM fts_carry t JOIN capabilities c ON c.id = t.id;
DROP TABLE fts_carry;
`,
  },
  {
    version: 10,
    name: 'host sessions and host events observed through hooks (plan NG, M2)',
    sql: `
CREATE TABLE host_sessions (
  id TEXT PRIMARY KEY, host TEXT NOT NULL, project TEXT, started_at TEXT, last_seen_at TEXT NOT NULL, ended_at TEXT,
  end_reason TEXT, prompts INTEGER NOT NULL DEFAULT 0, routed INTEGER NOT NULL DEFAULT 0, offered INTEGER NOT NULL DEFAULT 0,
  loaded INTEGER NOT NULL DEFAULT 0, tokens_offered INTEGER NOT NULL DEFAULT 0, last_decision_id INTEGER
);
CREATE TABLE host_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, ts TEXT NOT NULL, event TEXT NOT NULL,
  tool TEXT, subject TEXT, decision_id INTEGER, provenance TEXT NOT NULL DEFAULT 'OBSERVED', detail TEXT
);
CREATE INDEX host_events_session ON host_events(session_id, id);
CREATE INDEX host_sessions_seen ON host_sessions(last_seen_at);
`,
  },
  {
    version: 11,
    name: 'capability embeddings for the optional similarity gate (plan NG, M2, D-039)',
    sql: `
CREATE TABLE capability_embeddings (
  capability_id TEXT NOT NULL, model TEXT NOT NULL, text_hash TEXT NOT NULL, dim INTEGER NOT NULL, vector BLOB NOT NULL,
  created_at TEXT NOT NULL, PRIMARY KEY (capability_id, model)
);
`,
  },
  {
    version: 12,
    name: 'budget reservations for billable workflow calls (plan NG, M1, W6)',
    sql: `
CREATE TABLE budget_reservations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, run_id TEXT NOT NULL, step_id TEXT NOT NULL, holder TEXT NOT NULL,
  est_tokens INTEGER NOT NULL, est_usd REAL, status TEXT NOT NULL, actual_tokens INTEGER, actual_usd REAL,
  reason TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX budget_reservations_run ON budget_reservations(run_id, status);
`,
  },
  {
    version: 13,
    name: 'host locks as rows: atomic stale takeover, release by owner token only (plan NG, M1, C1)',
    sql: `
CREATE TABLE host_locks (
  lock_key TEXT PRIMARY KEY, target TEXT NOT NULL, holder TEXT NOT NULL, pid INTEGER NOT NULL, acquired_at TEXT NOT NULL
);
`,
  },
  {
    version: 14,
    name: 'upstream status and publication time of candidates (plan NG, M4: deprecated and deleted entries reflected)',
    sql: `
ALTER TABLE candidates ADD COLUMN upstream_status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE candidates ADD COLUMN upstream_status_at TEXT;
ALTER TABLE candidates ADD COLUMN published_at TEXT;
CREATE INDEX candidates_upstream_status ON candidates(upstream_status);
`,
  },
  {
    version: 15,
    name: 'publisher identities and package classification of candidates (plan NG, M4.4)',
    sql: `
ALTER TABLE candidates ADD COLUMN publisher_key TEXT;
ALTER TABLE candidates ADD COLUMN publisher_verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE candidates ADD COLUMN publisher_basis TEXT;
ALTER TABLE candidates ADD COLUMN classification TEXT;
CREATE INDEX candidates_publisher_key ON candidates(publisher_key);
CREATE INDEX candidates_duplicate_of ON candidates(duplicate_of);
CREATE TABLE publishers (
  key TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  display TEXT NOT NULL,
  verified INTEGER NOT NULL DEFAULT 0,
  basis TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);
`,
  },
  {
    version: 16,
    name: 'foreground continuous discovery state (plan NG, M4.5: discover watch)',
    sql: `
CREATE TABLE watch_state (
  id TEXT PRIMARY KEY,
  owner TEXT,
  pid INTEGER,
  host TEXT,
  started_at TEXT,
  heartbeat_at TEXT,
  stopped_at TEXT,
  stop_reason TEXT,
  paused INTEGER NOT NULL DEFAULT 0,
  paused_sources TEXT NOT NULL DEFAULT '[]',
  current_job TEXT,
  last_pass_at TEXT
);
`,
  },
  {
    version: 17,
    name: 'source discovery from references (plan NG, M5: Loop B)',
    sql: `
CREATE TABLE source_refs (
  target TEXT NOT NULL,
  from_source TEXT NOT NULL,
  ref_kind TEXT NOT NULL,
  example_candidate TEXT,
  count INTEGER NOT NULL DEFAULT 1,
  first_seen_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  PRIMARY KEY (target, from_source, ref_kind)
);
CREATE INDEX source_refs_target ON source_refs(target);
CREATE TABLE source_candidates (
  id TEXT PRIMARY KEY,
  target TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL,
  shape TEXT,
  score REAL,
  evidence TEXT,
  dry_run TEXT,
  config TEXT,
  config_version INTEGER,
  source_id TEXT,
  decided_by TEXT,
  reason TEXT,
  first_seen_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX source_candidates_status ON source_candidates(status);
CREATE TABLE source_doc_versions (
  source_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  config TEXT NOT NULL,
  candidate_id TEXT,
  created_at TEXT NOT NULL,
  origin TEXT NOT NULL,
  PRIMARY KEY (source_id, version)
);
`,
  },
  {
    version: 18,
    name: 'policy engine: stages per capability version, standing grants, decision ledger (plan NG, M6)',
    sql: `
CREATE TABLE stage_results (
  capability_id TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  stage TEXT NOT NULL,
  n INTEGER NOT NULL,
  status TEXT NOT NULL,
  evidence TEXT NOT NULL,
  at TEXT NOT NULL,
  PRIMARY KEY (capability_id, content_hash, stage)
);
CREATE TABLE standing_grants (
  id TEXT PRIMARY KEY,
  preset TEXT NOT NULL,
  permissions TEXT NOT NULL,
  publishers TEXT NOT NULL,
  projects TEXT NOT NULL,
  risk_classes TEXT NOT NULL,
  kinds TEXT NOT NULL,
  daily_budget INTEGER NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_by TEXT NOT NULL,
  revoked_at TEXT,
  revoke_reason TEXT
);
CREATE TABLE decision_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  capability_id TEXT NOT NULL,
  version TEXT NOT NULL,
  action TEXT NOT NULL,
  permission TEXT,
  rule TEXT NOT NULL,
  why TEXT NOT NULL,
  evidence TEXT NOT NULL,
  changes TEXT NOT NULL,
  undo TEXT NOT NULL,
  actor TEXT NOT NULL,
  undone_at TEXT
);
CREATE INDEX decision_ledger_capability ON decision_ledger(capability_id);
`,
  },
  {
    version: 19,
    name: 'learning signals from observed host events, user verdicts and test results (plan NG, M10)',
    sql: `
CREATE TABLE signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  capability_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  evidence TEXT NOT NULL,
  session_id TEXT,
  decision_id INTEGER,
  ref TEXT NOT NULL UNIQUE,
  detail TEXT,
  ts TEXT NOT NULL
);
CREATE INDEX signals_capability ON signals(capability_id, kind);
CREATE TABLE signal_cursor (source TEXT PRIMARY KEY, last_id INTEGER NOT NULL);
`,
  },
  {
    version: 20,
    name: 'comparisons of overlapping capabilities and supersede suggestions (plan NG, M10)',
    sql: `
CREATE TABLE comparisons (
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  computed_at TEXT NOT NULL,
  similarity REAL NOT NULL,
  record TEXT NOT NULL,
  suggestion TEXT,
  PRIMARY KEY (a, b)
);
`,
  },
  {
    version: 21,
    name: 'workflow side effects recorded once per step, so a resumed run never repeats one (plan NG, M11)',
    sql: `
CREATE TABLE step_effects (
  key TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  state TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  result TEXT,
  started_at TEXT NOT NULL,
  done_at TEXT
);
`,
  },
  {
    version: 22,
    name: 'autonomy decision log, hash-chained (D-075)',
    sql: `
CREATE TABLE autonomy_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  capability_id TEXT,
  action TEXT NOT NULL,
  decision TEXT NOT NULL,
  mode TEXT NOT NULL,
  actor TEXT NOT NULL,
  origin TEXT NOT NULL,
  task_id TEXT,
  reasons TEXT NOT NULL,
  evidence TEXT NOT NULL,
  prev_hash TEXT NOT NULL,
  hash TEXT NOT NULL
);
CREATE INDEX autonomy_log_capability ON autonomy_log(capability_id);
`,
  },
  {
    version: 23,
    name: 'audits record their rules, approvals the content they were given for, and failed evaluations when to try again',
    sql: `
ALTER TABLE audits ADD COLUMN rules TEXT;
CREATE INDEX audits_content ON audits(content_hash);

ALTER TABLE candidates ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE candidates ADD COLUMN next_try_at TEXT;

ALTER TABLE capability_versions ADD COLUMN publisher TEXT;
UPDATE capability_versions SET publisher = (SELECT c.publisher FROM capabilities c WHERE c.id = capability_versions.capability_id AND c.content_hash = capability_versions.content_hash);

ALTER TABLE decision_ledger ADD COLUMN transition_id INTEGER;
ALTER TABLE capability_transitions ADD COLUMN content_hash TEXT;
UPDATE capability_transitions SET content_hash = COALESCE(
  (SELECT c.content_hash FROM capabilities c WHERE c.id = capability_transitions.capability_id AND c.status = 'approved'),
  (SELECT d.version FROM decision_ledger d WHERE d.capability_id = capability_transitions.capability_id AND d.action = 'approve' AND d.version != '' ORDER BY d.id DESC LIMIT 1)
) WHERE id IN (SELECT MAX(id) FROM capability_transitions WHERE to_status = 'approved' GROUP BY capability_id);

CREATE TABLE collected_spools (name TEXT PRIMARY KEY, at TEXT NOT NULL);

CREATE INDEX signals_verdicts ON signals(capability_id) WHERE kind IN ('good','bad');

ALTER TABLE workflow_runs ADD COLUMN worked_ms INTEGER NOT NULL DEFAULT 0;

ALTER TABLE candidates ADD COLUMN checked_at TEXT;
ALTER TABLE scan_runs ADD COLUMN pid INTEGER;
ALTER TABLE source_candidates ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE source_candidates ADD COLUMN next_try_at TEXT;
UPDATE source_candidates SET status = 'new' WHERE status = 'unrelated'
  AND (shape = 'unreachable' OR (evidence LIKE '%no Claude Code marketplace manifest%' AND evidence NOT LIKE '%(not found)%'));

UPDATE standing_grants SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), revoke_reason = 'it named projects, a limit that was never applied; create it again without them'
  WHERE revoked_at IS NULL AND projects NOT IN ('', '[]');

UPDATE capabilities SET trust = 'UNKNOWN', record = json_set(record, '$.security.trust', 'UNKNOWN')
  WHERE trust = 'OFFICIAL_VERIFIED' AND candidate_id IN (SELECT id FROM candidates WHERE repo IS NOT NULL AND NOT (source_id = 'mcp-registry' AND publisher_verified = 1 AND lower(publisher_key) = 'github:' || lower(substr(repo, 1, instr(repo, '/') - 1))) AND (source_id IN ('npm', 'docker-mcp-catalog', 'mcp-registry') OR (json_valid(raw) AND json_extract(raw, '$.doc') IS NOT NULL)));
UPDATE candidates SET signals = json_set(COALESCE(signals, '{}'), '$.statedRepo', repo), repo = NULL, publisher_key = NULL, publisher_verified = 0, publisher_basis = NULL
  WHERE repo IS NOT NULL AND (source_id IN ('npm', 'docker-mcp-catalog', 'mcp-registry') OR (json_valid(raw) AND json_extract(raw, '$.doc') IS NOT NULL));
`,
    after: (db) => {
      for (const r of db.all<Record<'rowid' | 'name' | 'description' | 'tags' | 'body', any>>('SELECT rowid, name, description, tags, body FROM capabilities_fts')) {
        const old = [r.name, r.description, r.tags, r.body].map(String);
        const now = old.map(searchable);
        if (now.some((text, i) => text !== old[i])) db.run('UPDATE capabilities_fts SET name=?, description=?, tags=?, body=? WHERE rowid=?', ...now, r.rowid);
      }
    },
  },
  {
    version: 24,
    name: 'the meaning of each skill as vectors (D-097)',
    sql: `
CREATE TABLE skill_meanings (
  capability_id TEXT NOT NULL, model TEXT NOT NULL, about TEXT NOT NULL, head BLOB NOT NULL,
  sentences INTEGER NOT NULL, details BLOB NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY (capability_id, model)
);
`,
  },
  {
    version: 25,
    name: 'the vectors and settings of the earlier meaning check (D-098)',
    sql: `
DROP TABLE capability_embeddings;
DELETE FROM settings WHERE key = 'routing.semanticGate' OR key LIKE 'routing.semanticGate.%';
`,
  },
  {
    version: 26,
    name: 'a count of the changes to skills, for a process that keeps them in memory (D-115)',
    sql: `
CREATE TABLE skill_changes (id INTEGER PRIMARY KEY CHECK (id = 1), n INTEGER NOT NULL);
INSERT INTO skill_changes (id, n) VALUES (1, 0);
${['capabilities', 'skill_meanings'].flatMap((table) => ['INSERT', 'UPDATE', 'DELETE'].map((change) => `CREATE TRIGGER ${table}_${change.toLowerCase()}_counted AFTER ${change} ON ${table} BEGIN UPDATE skill_changes SET n = n + 1; END;`)).join('\n')}
`,
  },
];
