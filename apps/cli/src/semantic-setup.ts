import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { type Sys, env, setSetting } from '@synaptome/core';
import { packVector } from '@synaptome/router';
import { type Embedder, SEMANTIC_MODEL, loadEmbedder, semanticPaths, testEmbedder } from './semantic';

const MODEL_COMMIT = '751bff37182d3f1213fa05d7196b954e230abad9';
const RUNTIME = { name: '@xenova/transformers', version: '2.17.2' };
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

export function capabilityText(c: { name: string; description: string; record?: any }): string {
  const act = (c.record?.activation ?? []).filter((l: string) => !/^\s*(requires|never)\s*:/i.test(l)).join(' ');
  return `${c.name.replace(/[-_]/g, ' ')}: ${c.description} ${act}`.slice(0, 1200);
}

const sha256File = (f: string) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function readPackage(file: string): any {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return {};
  }
}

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
  const outdated = Object.entries(PINNED).flatMap(([name, want]) => {
    const pkg = path.join(p.runtime, '..', '..', name, 'package.json');
    const have = fs.existsSync(pkg) ? readPackage(pkg).version ?? 'unreadable' : null;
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

export function enablePlan(sys: Sys) {
  const s = semanticStatus(sys);
  return {
    runtime:
      s.runtime === 'not installed'
        ? `${RUNTIME.name}@${RUNTIME.version} from the npm registry, with ${pinList()} pinned (about 285 MB installed, into ${semanticPaths(sys.home).addon})`
        : s.runtime.startsWith('needs security update')
          ? `${s.outdated.map((o) => { const name = o.split(' ')[0]; return `${name} ${PINNED[name]}`; }).join(', ')} from the npm registry, replacing ${s.outdated.join(', ')} (versions with high-severity advisories, or damaged)`
          : null,
    model: s.modelOk ? null : `${SEMANTIC_MODEL} at ${MODEL_COMMIT.slice(0, 7)} from huggingface.co: ${MODEL_FILES.length} files, ${(MODEL_FILES.reduce((n, f) => n + f.bytes, 0) / 1e6).toFixed(1)} MB, each checked against a pinned SHA-256`,
  };
}

export async function enableSemantic(sys: Sys, npmCli: string | null, log: (line: string) => void): Promise<ReturnType<typeof semanticStatus> & { embedded: number }> {
  const p = semanticPaths(sys.home);
  const plan = enablePlan(sys);
  const limit = Number(env('DOWNLOAD_TIMEOUT_MS')) || 600_000;
  const late = (what: string) => new Error(`${what} did not finish within ${Math.round(limit / 1000)} seconds and was stopped; check the network or proxy and run the command again (SYNAPTOME_DOWNLOAD_TIMEOUT_MS sets another limit)`);
  if (plan.runtime && !testEmbedder()) {
    if (!npmCli) throw new Error(`npm was not found next to this Node.js installation; install ${RUNTIME.name}@${RUNTIME.version} manually into ${p.addon}`);
    fs.mkdirSync(p.addon, { recursive: true });
    const manifestPath = path.join(p.addon, 'package.json');
    const existing = readPackage(manifestPath);
    fs.writeFileSync(manifestPath, JSON.stringify({ ...addonManifest, ...existing, overrides: { ...(existing.overrides ?? {}), ...PINNED } }, null, 2) + '\n');
    log(`installing ${RUNTIME.name}@${RUNTIME.version} (${pinList()}) ...`);
    const r = spawnSync(process.execPath, [npmCli, 'install', '--prefix', p.addon, `${RUNTIME.name}@${RUNTIME.version}`, '--no-audit', '--no-fund', '--omit=dev', '--save-exact'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: limit });
    if ((r.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT') throw late('npm install');
    if (r.status !== 0) throw new Error(`npm install failed: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' ')}`);
    const audit = spawnSync(process.execPath, [npmCli, 'audit', '--prefix', p.addon, '--omit=dev', '--json'], { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: Math.min(limit, 60_000) });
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
      const signal = AbortSignal.timeout(limit);
      const buf = await (async () => {
        const res = await fetch(modelUrl(f.file), { redirect: 'follow', signal });
        if (!res.ok) throw new Error(`download of ${f.file} failed: HTTP ${res.status}`);
        return Buffer.from(await res.arrayBuffer());
      })().catch((e) => {
        throw signal.aborted ? late(`the download of ${f.file}`) : e;
      });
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
