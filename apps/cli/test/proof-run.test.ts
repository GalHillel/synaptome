import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ENCODER_FILES } from '@synaptome/language';
import { startMockModel } from '../../../scripts/proof/mock-model';
import { aboutRun, canLearn, crowdedSkills, failure, inContainer, runTasks, sessionOf, unpacked } from '../../../scripts/proof/run';
import { tasks as trial } from '../../../scripts/proof/trial-tasks';

const task = { id: 'write', files: { 'a/in.txt': '4' }, prompt: 'double it', check: "if(require('fs').readFileSync('out.txt','utf8')!=='8')process.exit(1)" };
const agent = (script: string) => [process.execPath, '-e', script];
const ASK = "const s=JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);fetch(s.provider.local.options.baseURL+'/chat/completions',{method:'POST',body:JSON.stringify({messages:[{role:'user',content:process.argv.at(-1)}]})}).then(r=>r.json()).then(()=>require('fs').writeFileSync('out.txt',String(2*require('fs').readFileSync('a/in.txt','utf8'))))";
let folder = '';
let mock: Awaited<ReturnType<typeof startMockModel>>;
beforeEach(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'proof-run-'));
  mock = await startMockModel();
});
afterEach(async () => {
  await mock.close();
  fs.rmSync(folder, { recursive: true, force: true });
});
const options = (command: string[], more = {}) => ({ tasks: [task], folder, server: `http://127.0.0.1:${mock.port}`, model: 'm', context: 65536, minutes: 1, arm: 'plain', crowd: 0, command, ...more });

describe('proof run', () => {
  it('gives the agent the task, checks the result and does not run a finished task again', async () => {
    const [first] = await runTasks(options(agent(ASK)));
    expect(first).toMatchObject({ task: 'write', arm: 'plain', solved: true, ended: 'finished' });
    const asked = mock.requests.filter((r) => r.protocol);
    expect(asked).toHaveLength(1);
    expect(first).toMatchObject({ turns: 1, unmetered: undefined });
    expect(Object.values(first.sources!).reduce((a, b) => a + b, 0)).toBe(first.total);
    expect(first.total).toBeGreaterThan(0);
    expect(asked[0].body.messages[0].content).toBe('double it');
    expect(await runTasks(options(agent('process.exit(1)')))).toEqual([first]);
  });

  it('lets a request through that names a skill in the temporary account of the agent', async () => {
    const script = `const s=JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);const skill=process.env.XDG_CONFIG_HOME+'/opencode/skills/helper-0000/SKILL.md';fetch(s.provider.local.options.baseURL+'/chat/completions',{method:'POST',body:JSON.stringify({messages:[{role:'user',content:require('fs').existsSync(skill)?'/tmp/r/x/'+skill.split(/[\\\\/]/).slice(-6).join('/'):'missing'}]})}).then(r=>process.exit(r.status===200?0:9))`;
    const [r] = await runTasks(options(agent(script), { crowd: 1, arm: 'crowded' }));
    expect(r).toMatchObject({ ended: 'finished', turns: 1 });
    expect(mock.requests.filter((x) => x.protocol)[0].body.messages[0].content).toMatch(/account\/.config\/opencode\/skills\/helper-0000\/SKILL.md$/);
  });

  it('gives the agent the skills of a folder in place of the made-up ones', async () => {
    const skills = path.join(folder, 'chosen');
    fs.mkdirSync(path.join(skills, 'tidy', 'more'), { recursive: true });
    fs.writeFileSync(path.join(skills, 'tidy', 'SKILL.md'), 'tidy');
    fs.writeFileSync(path.join(skills, 'tidy', 'more', 'a.md'), 'a');
    await runTasks(options(agent('process.exit(0)'), { crowd: 1, skills, arm: 'crowded' }));
    const placed = path.join(folder, 'write-crowded', 'account', '.config', 'opencode', 'skills');
    expect(fs.readdirSync(placed)).toEqual(['tidy']);
    expect(fs.readFileSync(path.join(placed, 'tidy', 'more', 'a.md'), 'utf8')).toBe('a');
  });

  it('records a wrong result, a failed agent and an agent that is missing as not solved', async () => {
    expect((await runTasks(options(agent("require('fs').writeFileSync('out.txt','9')"))))[0]).toMatchObject({ solved: false, ended: 'finished', turns: 0, unmetered: 'the agent sent nothing to the model' });
    expect((await runTasks(options(agent('process.exit(3)'), { arm: 'failed' })))[0]).toMatchObject({ solved: false, ended: 'exit 3' });
    expect((await runTasks(options([path.join(folder, 'no-such-agent')], { arm: 'missing' })))[0]).toMatchObject({ solved: false, ended: expect.stringContaining('ENOENT') });
  });

  it('stops an agent at the time limit', async () => {
    expect((await runTasks(options(agent('setInterval(()=>{},1000)'), { minutes: 0.02 })))[0]).toMatchObject({ solved: false, ended: 'time limit' });
  });

  it('starts again with a clean folder after a run that was cut off', async () => {
    fs.mkdirSync(path.join(folder, 'write-plain', 'project'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'write-plain', 'project', 'out.txt'), '8');
    expect((await runTasks(options(agent(''))))[0].solved).toBe(false);
  });

  it('connects Synaptome before the agent starts, and a repeated piece of work keeps what it learned', async () => {
    const program = path.resolve('apps/cli/bin/synaptome.mjs');
    const versions = [0, 1].map((version) => ({ ...task, id: `sum-${version}`, family: 'sum', version }));
    const look = "const fs=require('fs');const c=JSON.parse(fs.readFileSync('opencode.json','utf8'));const data=require('path').resolve('..','synaptome');fs.appendFileSync(data+'/seen.txt','x');fs.writeFileSync('out.txt',c.plugin.length&&!c.mcp&&fs.existsSync(data+'/synaptome.db')?'8':'no')";
    const results = await runTasks({ ...options(agent(look), { arm: 'with', synaptome: { program } }), tasks: versions });
    expect(results.map((r) => r.solved)).toEqual([true, true]);
    expect(['sum-0', 'sum-1'].map((id) => fs.readFileSync(path.join(folder, `${id}-with`, 'synaptome', 'seen.txt'), 'utf8'))).toEqual(['x', 'xx']);
    expect(['sum-0', 'sum-1'].map((id) => fs.readdirSync(path.join(folder, `${id}-with`, 'synaptome', 'connections')).filter((f) => f.endsWith('.json')).length)).toEqual([1, 1]);
    const sessions = fs.readFileSync(path.join(folder, 'sessions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(sessions).toMatchObject([{ task: 'sum-0', type: 'sum', environment: 'clean', synaptome: true, round: 1 }, { task: 'sum-1', round: 2 }]);
    await expect(runTasks({ ...options(agent(look), { arm: 'broken', synaptome: { program: path.join(folder, 'missing.mjs') } }) })).rejects.toThrow(/was not connected/);
  }, 60_000);

  it('lets Synaptome know every skill that the agent was given, in each session', async () => {
    const program = path.resolve('apps/cli/bin/synaptome.mjs');
    await runTasks({ ...options(agent(''), { arm: 'crowded', crowd: 3, synaptome: { program } }), tasks: [task, { ...task, id: 'again' }] });
    for (const id of ['write', 'again']) {
      const home = path.join(folder, `${id}-crowded`);
      const list = spawnSync(process.execPath, [program, '--home', path.join(home, 'synaptome'), '--json', 'skills', 'list'], { encoding: 'utf8' });
      expect(JSON.parse(list.stdout).items.map((c: any) => c.name).sort()).toEqual(['helper-0000', 'helper-0001', 'helper-0002']);
    }
  }, 60_000);

  it('switches single settings on for a measurement, and refuses one that does not exist', async () => {
    const program = path.resolve('apps/cli/bin/synaptome.mjs');
    await runTasks(options(agent(''), { arm: 'whole', synaptome: { program, settings: ['code.whole=true'] } }));
    const read = spawnSync(process.execPath, [program, '--home', path.join(folder, 'write-whole', 'synaptome'), 'config', 'get', 'code'], { encoding: 'utf8' });
    expect(JSON.parse(read.stdout)).toEqual({ whole: true, inSearch: false, ahead: false, outline: false, data: false, rename: false, lean: false });
    const look = "require('fs').writeFileSync('out.txt',process.env.SYNAPTOME_INSTRUCTIONS==='short'?'8':'no')";
    const [short] = await runTasks(options(agent(look), { arm: 'instructions', synaptome: { program, settings: ['SYNAPTOME_INSTRUCTIONS=short'] } }));
    expect(short.solved).toBe(true);
    await expect(runTasks(options(agent(''), { arm: 'typo', synaptome: { program, settings: ['code.mpa=true'] } }))).rejects.toThrow(/config set code\.mpa/);
  }, 60_000);

  it('describes a session in the form that the analysis reads', async () => {
    const [r] = await runTasks(options(agent(ASK), { round: 2 }));
    expect(fs.existsSync(path.join(folder, 'write-plain-2', 'result.json'))).toBe(true);
    expect(sessionOf({ ...task, type: 'fix' } as any, r, 450, false, 2)).toEqual({ task: 'write', type: 'fix', environment: 'crowded', synaptome: false, round: 2, solved: true, turns: 1, seconds: r.seconds, total: r.total, unmetered: undefined });
  });

  it('refuses to start an agent on the computer of a person', () => {
    const env = { ...process.env, GITHUB_ACTIONS: '', PROOF_CONTAINER: '' };
    const r = spawnSync(process.execPath, [path.resolve('scripts/proof/run.ts'), '--folder', folder, '--model', 'm'], { encoding: 'utf8', env });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('throw-away machine');
  });

  it('has checks that refuse the untouched files of every trial task', () => {
    for (const t of trial) {
      const project = path.join(folder, t.id);
      for (const [file, text] of Object.entries(t.files)) { fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true }); fs.writeFileSync(path.join(project, file), text); }
      expect(spawnSync(process.execPath, ['-e', t.check], { cwd: project }).status, t.id).not.toBe(0);
    }
    crowdedSkills(path.join(folder, 'skills'), 12);
    expect(fs.readdirSync(path.join(folder, 'skills'))).toHaveLength(12);
  });
});

it('an agent in a container gets its project and its account, and nothing else of the computer', () => {
  const command = inContainer({ image: 'agent', network: 'closed', address: '10.0.0.1' }, 'one', { '/work': '/runs/a/project', '/account': '/runs/a/account' }, { HOME: '/account', SETTINGS: 'long text' }, ['opencode', 'run', 'do it']);
  const values = (flag: string) => command.flatMap((part, i) => (part === flag ? [command[i + 1]] : []));
  expect(values('-v')).toEqual(['/runs/a/project:/work', '/runs/a/account:/account']);
  expect(values('--network')).toEqual(['closed']);
  expect(values('-e')).toEqual(['HOME', 'SETTINGS']);
  expect(command.join(' ')).not.toMatch(/long text|docker\.sock|privileged/);
  expect(command.slice(command.indexOf('agent'))).toEqual(['agent', 'opencode', 'run', 'do it']);
});

describe('the reason a check gives', () => {
  const fails = (code: string) => failure(spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' }).stderr);

  it('begins with the error and not with the text of the check', () => {
    const said = fails("const hidden = 'the answer'; throw new Error('got 1 instead of 2')");
    expect(said).toMatch(/^Error: got 1 instead of 2/);
    expect(said).not.toContain('the answer');
  });

  it('keeps what was found and what was wanted when both are long', () => {
    const said = fails("throw new Error('got ' + 'a'.repeat(5000) + ' instead of ' + 'b'.repeat(5000) + ' at the end')");
    expect(said).toMatch(/^Error: got a+ … /);
    expect(said.length).toBeLessThan(3000);
  });

  it('keeps the whole report of a python check, and any other text', () => {
    expect(failure('Traceback (most recent call last):\n  File "<string>", line 1\nAssertionError: 3\n')).toBe('Traceback (most recent call last):\n  File "<string>", line 1\nAssertionError: 3');
    expect(failure('exit 3')).toBe('exit 3');
  });
});

describe('the package that a session runs with', () => {
  const FILES = ['synaptome.mjs', 'encoder/model.onnx', 'encoder/table.bin', 'plugin/server.js'];
  const packed = (files: string[]) => {
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(folder, 'package', f)), { recursive: true });
      fs.writeFileSync(path.join(folder, 'package', f), f);
    }
    expect(spawnSync('tar', ['-czf', 'one.tgz', 'package'], { cwd: folder }).status).toBe(0);
    return path.join(folder, 'one.tgz');
  };

  it('is taken out of the archive that was given', () => {
    const program = unpacked(packed(FILES));
    expect(fs.readFileSync(program, 'utf8')).toBe('synaptome.mjs');
    expect(path.dirname(program).startsWith(folder)).toBe(false);
    fs.rmSync(path.dirname(path.dirname(program)), { recursive: true });
  });

  it('may lack the ranking only when the measurement says so', () => {
    const archive = packed(['synaptome.mjs', 'plugin/server.js']);
    expect(() => unpacked(archive)).toThrow(/encoder/);
    fs.rmSync(path.dirname(path.dirname(unpacked(archive, false))), { recursive: true });
  });

  it('is asked to learn skills only when it has every file of the language model', () => {
    const answers = [['encoder/ort-wasm-simd-threaded.wasm', 'plugin/server.js', 'synaptome.mjs'], ['encoder/model.onnx'], ['encoder/table.bin']].map((files) => {
      packed(files);
      return canLearn(path.join(folder, 'package', 'synaptome.mjs'));
    });
    expect(answers).toEqual([false, false, true]);
  });

  it.each(FILES)('is refused without %s', (absent) => {
    const archive = packed(FILES.filter((f) => f !== absent));
    expect(() => unpacked(archive)).toThrow(/is not a complete package: package/);
  });
});

describe('the build that a proof on GitHub keeps', () => {
  const workflow = fs.readFileSync(path.join(import.meta.dirname, '../../../.github/workflows/proof-trial.yml'), 'utf8');

  it('leaves out every file of the language model, and runs for the proof branch only', () => {
    const kept = workflow.split('\n').find((line) => line.includes('candidate/dist.tar.gz -C dist'))!;
    for (const file of ENCODER_FILES) expect(kept).toContain(`--exclude=./encoder/${file} `);
    expect(workflow).toMatch(/^on:\n {2}push:\n {4}branches: \[v2-proof\]\n/m);
    expect(workflow).toMatch(/^permissions:\n {2}contents: read\n/m);
    expect(workflow).not.toContain('secrets.');
  });

  it('stops a session whose model was not told the effort that the request names, and says in the record that it was another one', () => {
    expect(workflow).toContain("LLAMA_ARG_REASONING_EFFORT: ${{ matrix.job.effort || 'default' }}");
    expect(workflow).toContain('[ "$LLAMA_ARG_REASONING_EFFORT" = default ] || grep -q "Reasoning: $LLAMA_ARG_REASONING_EFFORT" "$results/template.json"');
    const about = (effort?: string, changed?: string[]) => aboutRun({ arm: 'off', context: 1, minutes: 1, changed }, {}, { LLAMA_ARG_REASONING_EFFORT: effort }) as { changed?: string[] };
    expect([about().changed, about('default').changed, about('low').changed]).toEqual([undefined, undefined, ['effort low']]);
    expect(about('low', ['code.whole=true']).changed).toEqual(['code.whole=true', 'effort low']);
  });

  it('starts no measurement before the tools of the agent were used, or when the request does not say whether it ranks', () => {
    expect(workflow).toMatch(/^ {2}run:\n {4}needs: \[plan, skills, package, tools\]\n {4}if: .*needs\.tools\.result == 'success'/m);
    expect(workflow).toContain('run.ts --tools-only ');
    expect(workflow).toContain(`for settings in $(jq -r '[.jobs[].settings // "none"] + ["none"] | unique[]' scripts/proof/trial-request.json)`);
    expect(workflow).toContain(`jq -e '.ranking | type == "boolean"' scripts/proof/trial-request.json`);
    expect(workflow).toContain(`jq -e 'all(.jobs[]; (.crowd // 0) == 0 or .skills == true)' scripts/proof/trial-request.json`);
    expect(workflow).not.toMatch(/ranking [!=]=/);
    expect(typeof JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../../../scripts/proof/trial-request.json'), 'utf8')).ranking).toBe('boolean');
  });
});
