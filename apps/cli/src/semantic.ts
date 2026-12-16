import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type RouteDecision, type Sys, env, setSetting } from '@synaptome/core';
import { packVector, similarityGate } from '@synaptome/router';

/**
 * Optional semantic add-on for the similarity gate (plan NG, M2, D-039). Nothing here is part of the base install:
 * `synaptome semantic enable` puts a model runtime and one small sentence-embedding model in Synaptome's own data
 * folder, computes a vector per capability, and turns the gate on. The prompt hook loads it only when the gate is on
 * and the router selected something; any problem makes routing behave exactly as without the add-on.
 *
 * Pinned: transformers.js 2.17.2 and Xenova/all-MiniLM-L6-v2 at repository commit 751bff3 (files checked by SHA-256).
 * The model never loads anything from the network at run time (remote loading is switched off).
 */

export const SEMANTIC_MODEL = 'Xenova/all-MiniLM-L6-v2';
const MODEL_COMMIT = '751bff37182d3f1213fa05d7196b954e230abad9';
const RUNTIME = { name: '@xenova/transformers', version: '2.17.2' };
/**
 * Security pins, applied as npm overrides (npm audit, 2026-11-14). transformers.js 2.17.2 asks for sharp ^0.32, whose
 * bundled image libraries have high-severity advisories; sharp loads with transformers.js although the meaning check
 * never decodes images. It also pulls in protobufjs ^6 (through onnxruntime-web and onnx-proto), with high-severity
 * advisories; that package is installed but not loaded when the check runs (traced). Both are pinned to fixed releases.
 */
const PINNED: Record<string, string> = { sharp: '0.35.5', protobufjs: '7.6.6' };
const addonManifest = { name: 'synaptome-semantic-addon', private: true, overrides: { ...PINNED } };
const pinList = () => Object.entries(PINNED).map(([n, v]) => `${n} ${v}`).join(', ');
export const MODEL_FILES = [
  { file: 'onnx/model_quantized.onnx', bytes: 22972370, sha256: 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1' },
  { file: 'tokenizer.json', bytes: 711661, sha256: 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0' },
  { file: 'tokenizer_config.json', bytes: 366, sha256: '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3' },
  { file: 'config.json', bytes: 650, sha256: '7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7' },
];
const modelUrl = (file: string) => `https://huggingface.co/${SEMANTIC_MODEL}/resolve/${MODEL_COMMIT}/${file}`;

export const semanticPaths = (home: string) => ({
  addon: path.join(home, 'addons', 'semantic'),
  runtime: env('SEMANTIC_RUNTIME') ?? path.join(home, 'addons', 'semantic', 'node_modules', '@xenova', 'transformers'),
  models: env('SEMANTIC_MODELS') ?? path.join(home, 'models'),
});

/** A deterministic stand-in for tests (hashed bag of words); never used unless this variable is set. */
const testEmbedder = () => env('SEMANTIC_TEST_EMBEDDER') === '1';
function hashedVector(text: string): Float32Array {
  const v = new Float32Array(64);
  for (const w of text.toLowerCase().match(/[a-z][a-z0-9]{2,}/g) ?? []) {
    let h = 2166136261;
    for (let i = 0; i < w.length; i++) h = Math.imul(h ^ w.charCodeAt(i), 16777619);
    v[(h >>> 0) % 64] += 1;
  }
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
}

/** The text a capability is embedded from: name, description and activation statements. */
export function capabilityText(c: { name: string; description: string; record?: any }): string {
  const act = (c.record?.activation ?? []).filter((l: string) => !/^\s*(requires|never)\s*:/i.test(l)).join(' ');
  return `${c.name.replace(/[-_]/g, ' ')}: ${c.description} ${act}`.slice(0, 1200);
}

const sha256File = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

export function modelFilesOk(home: string): { ok: boolean; problems: string[] } {
  const dir = path.join(semanticPaths(home).models, SEMANTIC_MODEL);
  const problems: string[] = [];
  for (const f of MODEL_FILES) {
    const p = path.join(dir, f.file);
    if (!fs.existsSync(p)) problems.push(`${f.file} missing`);
    else if (sha256File(p) !== f.sha256) problems.push(`${f.file} does not match its pinned checksum`);
  }
  return { ok: !problems.length, problems };
}

export interface Embedder { model: string; embed(text: string): Promise<Float32Array> }

/** Loaded once per process and home (the MCP server is long-running; each hook process loads it once at most). */
const loaded = new Map<string, Promise<Embedder>>();
export function loadEmbedder(home: string): Promise<Embedder> {
  if (!loaded.has(home)) {
    const p = loadEmbedderNow(home);
    loaded.set(home, p);
    p.catch(() => loaded.delete(home));
  }
  return loaded.get(home)!;
}

/** Loads the embedder from the add-on; throws with a reason when the add-on is not usable. */
async function loadEmbedderNow(home: string): Promise<Embedder> {
  if (testEmbedder()) return { model: SEMANTIC_MODEL, embed: async (t) => hashedVector(t) };
  const p = semanticPaths(home);
  const entry = path.join(p.runtime, 'src', 'transformers.js');
  if (!fs.existsSync(entry)) throw new Error('semantic add-on runtime is not installed (run: synaptome semantic enable)');
  const tx = await import(pathToFileURL(entry).href);
  tx.env.allowRemoteModels = false;
  tx.env.localModelPath = p.models.endsWith(path.sep) ? p.models : p.models + path.sep;
  const extract = await tx.pipeline('feature-extraction', SEMANTIC_MODEL, { quantized: true });
  return { model: SEMANTIC_MODEL, embed: async (t) => Float32Array.from((await extract(t, { pooling: 'mean', normalize: true })).data as Float32Array) };
}

/** Computes vectors for routable capabilities whose text changed or has none yet. */
export async function indexEmbeddings(sys: Sys, embedder: Embedder, onProgress?: (done: number, total: number) => void): Promise<{ embedded: number; unchanged: number; total: number }> {
  const caps = sys.db.all<{ id: string; name: string; description: string; record: string }>("SELECT id, name, description, record FROM capabilities WHERE tier != 'C' AND status NOT IN ('blocked','rejected')");
  const have = new Map(sys.db.all<{ capability_id: string; text_hash: string }>('SELECT capability_id, text_hash FROM capability_embeddings WHERE model = ?', embedder.model).map((r) => [r.capability_id, r.text_hash]));
  let embedded = 0;
  let unchanged = 0;
  for (const [i, c] of caps.entries()) {
    const text = capabilityText({ name: c.name, description: c.description, record: JSON.parse(c.record || '{}') });
    const hash = crypto.createHash('sha256').update(text).digest('hex');
    if (have.get(c.id) === hash) {
      unchanged++;
      continue;
    }
    const v = await embedder.embed(text);
    sys.db.run('INSERT INTO capability_embeddings (capability_id, model, text_hash, dim, vector, created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(capability_id, model) DO UPDATE SET text_hash = excluded.text_hash, dim = excluded.dim, vector = excluded.vector, created_at = excluded.created_at', c.id, embedder.model, hash, v.length, packVector(v), new Date().toISOString());
    embedded++;
    if (onProgress && (i % 50 === 0 || i === caps.length - 1)) onProgress(i + 1, caps.length);
  }
  return { embedded, unchanged, total: caps.length };
}

export function semanticStatus(sys: Sys) {
  const gate = (sys.settings() as any).routing?.semanticGate ?? {};
  const p = semanticPaths(sys.home);
  // Installed versions of the security-pinned packages that differ from their pins (a development runtime pointed to
  // through SEMANTIC_RUNTIME is not checked: it is not Synaptome's install).
  const outdated = Object.entries(PINNED).flatMap(([name, want]) => {
    const pkg = path.join(p.runtime, '..', '..', name, 'package.json');
    const have = fs.existsSync(pkg) ? (JSON.parse(fs.readFileSync(pkg, 'utf8')).version as string) : null;
    return have && have !== want ? [`${name} ${have}`] : [];
  });
  const runtime = testEmbedder()
    ? 'test embedder'
    : !fs.existsSync(path.join(p.runtime, 'src', 'transformers.js'))
      ? 'not installed'
      : outdated.length && !env('SEMANTIC_RUNTIME')
        ? `needs security update (${outdated.join(', ')})`
        : 'installed';
  const model = testEmbedder() ? { ok: true, problems: [] as string[] } : modelFilesOk(sys.home);
  const indexed = sys.db.get<{ n: number }>('SELECT COUNT(*) n FROM capability_embeddings WHERE model = ?', SEMANTIC_MODEL)!.n;
  const routable = sys.db.get<{ n: number }>("SELECT COUNT(*) n FROM capabilities WHERE tier != 'C' AND status NOT IN ('blocked','rejected')")!.n;
  return { enabled: !!gate.enabled, minSimilarity: gate.minSimilarity ?? 0.35, model: SEMANTIC_MODEL, runtime, runtimePath: p.runtime, outdated, modelOk: model.ok, modelProblems: model.problems, indexed, routable };
}

/** What `enable` would download, for the confirmation. */
export function enablePlan(sys: Sys) {
  const s = semanticStatus(sys);
  return {
    runtime:
      s.runtime === 'not installed'
        ? `${RUNTIME.name}@${RUNTIME.version} from the npm registry, with ${pinList()} pinned (about 285 MB installed, into ${semanticPaths(sys.home).addon})`
        : s.runtime.startsWith('needs security update')
          ? `${s.outdated.map((o) => { const name = o.split(' ')[0]; return `${name} ${PINNED[name]}`; }).join(', ')} from the npm registry, replacing ${s.outdated.join(', ')} (high-severity advisories)`
          : null,
    model: s.modelOk ? null : `${SEMANTIC_MODEL} at ${MODEL_COMMIT.slice(0, 7)} from huggingface.co: ${MODEL_FILES.length} files, ${(MODEL_FILES.reduce((n, f) => n + f.bytes, 0) / 1e6).toFixed(1)} MB, each checked against a pinned SHA-256`,
  };
}

/** Installs what is missing, indexes, and turns the gate on. Downloads only what `enablePlan` listed. */
export async function enableSemantic(sys: Sys, npmCli: string | null, log: (line: string) => void): Promise<ReturnType<typeof semanticStatus> & { embedded: number }> {
  const p = semanticPaths(sys.home);
  const plan = enablePlan(sys);
  if (plan.runtime && !testEmbedder()) {
    if (!npmCli) throw new Error(`npm was not found next to this Node.js installation; install ${RUNTIME.name}@${RUNTIME.version} manually into ${p.addon}`);
    fs.mkdirSync(p.addon, { recursive: true });
    // The manifest carries the security overrides; an existing manifest keeps its dependencies and gains them.
    const manifestPath = path.join(p.addon, 'package.json');
    const existing = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : {};
    fs.writeFileSync(manifestPath, JSON.stringify({ ...addonManifest, ...existing, overrides: { ...(existing.overrides ?? {}), ...PINNED } }, null, 2) + '\n');
    log(`installing ${RUNTIME.name}@${RUNTIME.version} (${pinList()}) ...`);
    const r = spawnSync(process.execPath, [npmCli, 'install', '--prefix', p.addon, `${RUNTIME.name}@${RUNTIME.version}`, '--no-audit', '--no-fund', '--omit=dev', '--save-exact'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`npm install failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
    // Report known vulnerabilities in what was installed (never silently accepted).
    const audit = spawnSync(process.execPath, [npmCli, 'audit', '--prefix', p.addon, '--omit=dev', '--json'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
    try {
      const v = JSON.parse(audit.stdout).metadata?.vulnerabilities ?? {};
      const serious = (v.high ?? 0) + (v.critical ?? 0);
      log(serious ? `warning: npm audit reports ${v.high ?? 0} high and ${v.critical ?? 0} critical advisories in the add-on` : 'npm audit: no high or critical advisories in the add-on');
    } catch {
      log(`npm audit could not be read; run it yourself: npm audit --prefix ${p.addon}`);
    }
  }
  if (plan.model && !testEmbedder()) {
    const dir = path.join(p.models, SEMANTIC_MODEL);
    for (const f of MODEL_FILES) {
      const dest = path.join(dir, f.file);
      if (fs.existsSync(dest) && sha256File(dest) === f.sha256) continue;
      log(`downloading ${f.file} (${(f.bytes / 1e6).toFixed(1)} MB) ...`);
      const res = await fetch(modelUrl(f.file), { redirect: 'follow' });
      if (!res.ok) throw new Error(`download of ${f.file} failed: HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      const got = crypto.createHash('sha256').update(buf).digest('hex');
      if (got !== f.sha256) throw new Error(`${f.file} does not match its pinned checksum (got ${got.slice(0, 12)}); nothing was kept`);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest + '.part', buf);
      fs.renameSync(dest + '.part', dest);
    }
  }
  log('computing capability vectors ...');
  const embedder = await loadEmbedder(sys.home);
  const r = await indexEmbeddings(sys, embedder);
  setSetting(sys.db, 'routing.semanticGate.enabled', true);
  return { ...semanticStatus(sys), embedded: r.embedded };
}

/** The gate filter for one task, or null when the gate is off (routing then unchanged). Throws when unusable. */
export async function gateFor(sys: Sys, task: string): Promise<{ filter: (d: RouteDecision) => RouteDecision; ms: number } | null> {
  const gate = (sys.settings() as any).routing?.semanticGate ?? {};
  if (!gate.enabled) return null;
  // Long prompts only: that is where word matching picks wrong capabilities; in short requests the check removed right
  // ones (D-039). Short prompts also skip loading the model.
  if (task.trim().split(/\s+/).length < (gate.minWords ?? 60)) return null;
  const t0 = performance.now();
  const embedder = await loadEmbedder(sys.home);
  const v = await embedder.embed(task);
  const ms = Number((performance.now() - t0).toFixed(1));
  return { filter: (d) => similarityGate(sys, d, v, { model: embedder.model, minSimilarity: gate.minSimilarity ?? 0.35 }).decision, ms };
}
