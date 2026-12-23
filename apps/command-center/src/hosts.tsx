import { useEffect, useState } from 'react';
import { Button, Empty, KV, Loaded, PageHeader, ago, useApp, useQuery } from './lib';

const FEATURE: Record<string, string> = { mcp: 'MCP server', skills: 'Skills', instructions: 'Instructions', hooks: 'Prompt hook', agents: 'Agents', commands: 'Commands' };
const STRENGTH: Record<string, number> = { 'end-to-end verified': 4, 'native verified': 3, 'configuration verified': 2, 'contract tested': 1, 'protocol compatible': 1, experimental: 1, blocked: 0, unsupported: 0 };
const SAY: Record<string, string> = { 'end-to-end verified': 'a model used it', 'native verified': 'the real host loaded it', 'configuration verified': 'the host read it', 'contract tested': 'file tests only', 'protocol compatible': 'from the documentation', experimental: 'from the documentation', blocked: 'blocked', unsupported: 'not offered by this host' };

export const Proof = ({ level }: { level: string }) => <span className={`proof p${STRENGTH[level] ?? 0}`} title={`${level}: ${SAY[level]}`}><i /><i /><i /><i /><span className="sr-only">{level}</span></span>;

function Plan({ host, scope }: { host: string; scope: 'project' | 'user' }) {
  const { toast } = useApp();
  const [draft, setDraft] = useState('');
  const [project, setProject] = useState('');
  const q = useQuery<any>(scope === 'user' || project ? 'hosts.plan' : null, { host, scope, project }, { live: false });
  const command = `synaptome hosts connect ${host}${scope === 'user' ? ' --user' : project ? ` --project "${project}"` : ''}`;
  return (
    <>
      {scope === 'project' ? <form className="toolbar" onSubmit={(e) => (e.preventDefault(), setProject(draft.trim()))}><input className="field grow" aria-label="Project folder" placeholder="Path of the project folder" value={draft} onChange={(e) => setDraft(e.target.value)} /><button className="btn">Preview</button></form> : null}
      {scope === 'user' || project ? (
        <Loaded q={q} rows={5}>
          {(p) => (
            <>
              {p.changes.map((c: any) => (
                <figure className="diff" key={c.file}>
                  <figcaption><b>{c.action === 'create' ? 'New file' : c.action === 'add' ? 'Added to' : 'Shared, no change'}</b> <span className="mono">{c.file}</span>{c.action === 'add' ? <small>{c.unchangedLines} other lines stay as they are</small> : null}</figcaption>
                  {c.added.length ? <pre>{c.added.slice(0, 14).map((l: any) => <span key={l.line}><i>{l.line}</i>{l.text}{'\n'}</span>)}{c.added.length > 14 ? <span className="more">{c.added.length - 14} more lines</span> : null}</pre> : null}
                </figure>
              ))}
              {p.notes.map((n: string) => <p className="note" key={n}>{n}</p>)}
              <p className="muted">Connecting edits another program's files, so it is done by you in a terminal. It shows this same preview, and can be undone exactly.</p>
              <div className="cmd"><code>{command}</code><Button onClick={() => navigator.clipboard.writeText(command).then(() => toast('Command copied'))}>Copy</Button></div>
            </>
          )}
        </Loaded>
      ) : null}
    </>
  );
}

function Detail({ h }: { h: any }) {
  const { run, confirm } = useApp();
  const [scope, setScope] = useState<'project' | 'user'>(h.scopes[0] ?? 'project');
  useEffect(() => setScope(h.scopes[0] ?? 'project'), [h.id]);
  return (
    <article className="hostdetail" aria-label={h.title}>
      <header><h2>{h.title}</h2><p className="muted">{h.vendor}{h.detected.present ? '' : ' · not found on this machine'} · <a href={h.docs} target="_blank" rel="noreferrer">documentation</a></p></header>
      {h.note ? <p className="note">{h.note}</p> : null}
      {h.connections.map((c: any) => (
        <section className="conn" key={c.id}>
          <div><b>{c.status === 'applying' ? 'Interrupted while connecting' : 'Connected'}</b> <span className="muted">{c.scope === 'user' ? 'for your account' : c.project}</span>{c.parts.some((p: any) => p.state !== 'ok') ? <p className="note warn">{c.parts.filter((p: any) => p.state !== 'ok').map((p: any) => `${p.part}: ${p.state}`).join(', ')}</p> : null}{c.outdated ? <p className="note warn">{c.outdated}. Renew it with <span className="mono">synaptome repair --fix</span>.</p> : null}</div>
          <Button kind="danger" onClick={async () => { if (await confirm({ title: `Disconnect ${h.title}?`, consequences: ['Everything Synaptome wrote and you did not change is removed', 'Anything you changed since stays, and is listed'], confirmLabel: 'Disconnect', danger: true })) await run('hosts.disconnect', { id: c.id }, (r: any) => (r.gone ? `${r.gone} no longer exists; the connection was forgotten` : `Disconnected; ${r.removed.length} removed, ${r.kept.length} kept`)); }}>Disconnect</Button>
        </section>
      ))}
      {h.leftovers.map((c: any) => (
        <section className="conn" key={c.id}>
          <div><b>Still there after disconnecting</b> <span className="muted">You changed these, so they were not removed. Take them out by hand if you do not want them.</span>{c.parts.filter((p: any) => p.state !== 'missing').map((p: any) => <p className="mono" key={p.file + p.part}>{p.file}</p>)}</div>
        </section>
      ))}
      <h3>What is proven</h3>
      <ul className="proofs">{h.features.map((f: any) => <li key={f.feature}><Proof level={f.level} /><div><b>{FEATURE[f.feature]}</b> <span className="muted">{SAY[f.level]}{f.version ? `, version ${f.version}` : ''}</span><small>{f.detail}</small></div></li>)}</ul>
      <KV items={[['Program', h.detected.program ?? 'not found'], ['Settings', h.detected.folder ?? 'not found'], ['Last connection', h.lastSeen ? `${ago(h.lastSeen.at)}, ${h.lastSeen.client} ${h.lastSeen.clientVersion ?? ''}, MCP ${h.lastSeen.protocol}` : 'never'], ['Manifest checked', h.checked]]} />
      {h.scopes.length ? (
        <>
          <h3>{h.connections.length ? 'Connect somewhere else' : 'What connecting changes'}</h3>
          {h.scopes.length > 1 ? <div className="seg" role="group" aria-label="Where">{h.scopes.map((s: any) => <button key={s} aria-pressed={scope === s} onClick={() => setScope(s)}>{s === 'user' ? 'Every project' : 'One project'}</button>)}</div> : null}
          <Plan key={`${h.id}-${scope}`} host={h.id} scope={scope} />
        </>
      ) : null}
    </article>
  );
}

export function Hosts() {
  const { params } = useApp();
  const q = useQuery<any>('hosts.list');
  const [id, setId] = useState<string | null>(params.id ?? null);
  useEffect(() => { if (params.id) setId(params.id); }, [params.id]);
  return (
    <>
      <PageHeader title="Agents">Every agent Synaptome can work with, and what has actually been seen working.</PageHeader>
      <Loaded q={q}>
        {({ hosts, problems }) => {
          const live = hosts.filter((h: any) => h.lifecycle !== 'discontinued');
          const here = live.filter((h: any) => h.detected.present || h.connections.length);
          const rest = live.filter((h: any) => !here.includes(h));
          const current = hosts.find((h: any) => h.id === id) ?? here[0] ?? live[0];
          const Row = (h: any) => <li key={h.id}><button aria-current={current?.id === h.id ? 'true' : undefined} onClick={() => setId(h.id)}><span className={`dot ${h.connections.length ? 'on' : ''}`} /><span className="who">{h.title}</span><Proof level={h.features.find((f: any) => f.feature === 'mcp').level} /></button></li>;
          return (
            <div className="hosts">
              <nav aria-label="Agents">
                <h2 className="sect">On this machine <span className="n">{here.length}</span></h2>
                {here.length ? <ul>{here.map(Row)}</ul> : <p className="calm">None found.</p>}
                <h2 className="sect">Also supported <span className="n">{rest.length}</span></h2>
                <ul>{rest.map(Row)}</ul>
                <h2 className="sect">Discontinued</h2>
                <ul>{hosts.filter((h: any) => h.lifecycle === 'discontinued').map((h: any) => <li key={h.id} className="gone"><span className="who">{h.title}</span><small>{h.note}</small></li>)}</ul>
              </nav>
              {current ? <Detail h={current} /> : <Empty title="No agents" />}
              {problems.map((p: any) => <p className="note danger" key={p.file}>{p.file}: {p.message}</p>)}
            </div>
          );
        }}
      </Loaded>
    </>
  );
}
