import { Button, Loaded, Mark, PageHeader, ago, useApp, useQuery } from './lib';
import { Icon } from './icons';

/**
 * Home answers three questions: is anything waiting for me, are my agents connected, and is any of this doing work?
 * The path is the product in one picture: how many capabilities reached each stage, from found to helped. Every number
 * is a count from the registry, and a stage nothing has reached says so.
 */
const STAGE: Record<string, [string, string]> = {
  found: ['Found', 'in sources or on this machine'],
  checked: ['Checked', 'read by the security audit'],
  approved: ['Approved', 'by you or your policy'],
  offered: ['Offered', 'selected for a task'],
  loaded: ['Loaded', 'by an agent, in a session'],
  helped: ['Helped', 'you or a passing check said so'],
};

export function SignalPath({ stages, go }: { stages: { id: string; n: number; view: string }[]; go(v: string): void }) {
  const W = 1080;
  const H = 150;
  const mid = H / 2;
  const max = Math.log1p(Math.max(1, ...stages.map((s) => s.n)));
  const half = (n: number) => (n ? 5 + (Math.log1p(n) / max) * 56 : 1);
  const x = (i: number) => (W / stages.length) * (i + 0.5);
  const edge = (side: 1 | -1) => stages.map((s, i) => [x(i), mid + side * half(s.n)] as const);
  const curve = (p: (readonly [number, number])[]) => p.slice(1).map(([px, py], i) => `C${(p[i][0] + px) / 2} ${p[i][1]} ${(p[i][0] + px) / 2} ${py} ${px} ${py}`).join('');
  const top = edge(-1);
  const bottom = edge(1).reverse();
  const d = `M0 ${top[0][1]}L${top[0][0]} ${top[0][1]}${curve(top)}L${W} ${top.at(-1)![1]}L${W} ${bottom[0][1]}L${bottom[0][0]} ${bottom[0][1]}${curve(bottom)}L0 ${bottom.at(-1)![1]}Z`;
  const reached = stages.filter((s) => s.n > 0).length;
  return (
    <section className="path" aria-label="The path of a capability">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <path className="stream" d={d} />
        <path className="axis" d={`M0 ${mid}H${W}`} />
        {reached > 1 ? <path className="pulse" d={`M${x(0)} ${mid}H${x(reached - 1)}`} pathLength={100} /> : null}
      </svg>
      <ol>
        {stages.map((s) => (
          <li key={s.id} className={s.n ? '' : 'none'}>
            <button onClick={() => go(s.view)}>
              <span className="n">{s.n.toLocaleString('en')}</span>
              <span className="t">{STAGE[s.id][0]}</span>
              <small>{STAGE[s.id][1]}</small>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

export function Home() {
  const { go, events, open } = useApp();
  const path = useQuery<any[]>('system.path');
  const o = useQuery<any>('system.overview');
  const hosts = useQuery<any>('hosts.list');
  const auto = useQuery<any>('autonomy.overview');
  const routes = useQuery<any[]>('routing.decisions', { limit: 6 });
  const waiting = o.data ? ([
    [o.data.pendingApproval, 'to approve', 'Checked, and waiting for your yes', 'queue'],
    [o.data.candidates.updates, 'updated upstream', 'Their source changed since the audit', 'discovery'],
    [o.data.security.blocked, 'blocked', 'Refused by the audit; nothing to do unless you disagree', 'security'],
    [o.data.routing.openGaps, 'gaps', 'Tasks nothing in the registry could help with', 'routing'],
  ] as const).filter((x) => x[0] > 0) : [];
  const here = (hosts.data?.hosts ?? []).filter((h: any) => h.detected.present || h.connections.length);
  return (
    <>
      <PageHeader title="Home" actions={<Button kind="primary" onClick={() => go('routing')}>Route a task</Button>}>
        {o.data ? `${o.data.capabilities.total.toLocaleString('en')} capabilities on this machine` : 'Capabilities for your agents'}
      </PageHeader>
      <Loaded q={path} rows={4}>{(s) => <SignalPath stages={s} go={go} />}</Loaded>
      <div className="home">
        <section>
          <h2 className="sect">Waiting for you</h2>
          {waiting.length ? <ul className="todo">{waiting.map(([n, label, note, view]) => <li key={label}><button onClick={() => go(view)}><b>{n}</b><span>{label}<small>{note}</small></span><Icon name="arrow" size={16} /></button></li>)}</ul> : <p className="calm">Nothing needs a decision.</p>}
          <h2 className="sect">Recent tasks</h2>
          <Loaded q={routes} rows={4}>
            {(rows) => rows.length ? <ul className="tasks">{rows.map((d: any) => <li key={d.id}><button onClick={() => open({ type: 'decision', id: String(d.id) })}><span className="task">{d.task}</span><small>{d.selected.length ? d.selected.map((s: any) => s.name).join(', ') : 'nothing needed'} · {ago(d.createdAt)}</small></button></li>)}</ul> : <p className="calm">No task has been routed yet. Connect an agent, or try one in Routing.</p>}
          </Loaded>
        </section>
        <section>
          <h2 className="sect">Your agents <button className="linkish" onClick={() => go('hosts')}>All agents</button></h2>
          <Loaded q={hosts} rows={3}>
            {() => here.length ? <ul className="agents">{here.map((h: any) => <li key={h.id}><button onClick={() => go('hosts', { id: h.id })}><span className={`dot ${h.connections.length ? 'on' : ''}`} /><span>{h.title}<small>{h.connections.length ? `connected${h.lastSeen ? `, last seen ${ago(h.lastSeen.at)}` : ''}` : 'found, not connected'}</small></span></button></li>)}</ul> : <p className="calm">No supported agent was found on this machine.</p>}
          </Loaded>
          <h2 className="sect">Autonomy <button className="linkish" onClick={() => go('autonomy')}>Decisions</button></h2>
          <Loaded q={auto} rows={2}>
            {(a) => <p className="calm"><Mark s={a.state.emergencyStop || a.state.tripped ? 'fail' : a.state.effective === 'off' ? 'unknown' : 'ok'} label={a.state.emergencyStop ? 'stopped' : a.state.tripped ? 'paused after failures' : a.state.effective} /> {a.state.effective === 'off' ? 'Every approval is yours.' : `${a.state.allowedToday} of ${a.state.dailyBudget} decisions used today; the log is ${a.log.ok ? 'intact' : 'BROKEN'}.`}</p>}
          </Loaded>
          <h2 className="sect">Live</h2>
          {events.length ? <ul className="feed">{events.slice(0, 7).map((e) => <li key={e.id}><time>{e.ts.slice(11, 16)}</time><span>{e.type.replace(/[._]/g, ' ')}<small>{e.subject}</small></span></li>)}</ul> : <p className="calm">Events appear here as they happen.</p>}
        </section>
      </div>
    </>
  );
}
