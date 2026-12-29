import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { realPathOf, tempSystem } from '@synaptome/core';
import { connectHost, connectionOf, disconnectHost, planHost } from '@synaptome/service';
import { applyBootstrap, planBootstrap } from '../src/bootstrap';
import { depsFor } from '../src/commands/acquisition';
import { bridgeInit, bridgeStatus } from '../src/commands/bridge';
import { buildProgram } from '../src/main';

let sys: ReturnType<typeof tempSystem>;
let base: string;
let project: string;
const inProject = () => path.join(project, '.claude', 'settings.local.json');

function prompts(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  const groups: { hooks: { command: string }[] }[] = JSON.parse(fs.readFileSync(file, 'utf8')).hooks?.UserPromptSubmit ?? [];
  return groups.flatMap((g) => g.hooks.map((h) => h.command)).filter((c) => c.includes('hook user-prompt'));
}

beforeEach(() => {
  sys = tempSystem();
  base = realPathOf(fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-connected-')));
  project = path.join(base, 'project');
  fs.mkdirSync(project);
  vi.stubEnv('SYNAPTOME_HOST_HOME', path.join(base, 'person'));
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(base, 'person', '.claude'));
  vi.stubEnv('SYNAPTOME_CLAUDE_ROOT', path.join(base, 'person', '.claude'));
  vi.stubEnv('SYNAPTOME_LAUNCHER', path.join(base, 'synaptome.mjs'));
});
afterEach(() => {
  vi.unstubAllEnvs();
  sys.dispose();
  fs.rmSync(base, { recursive: true, force: true });
});

describe('a project that "hosts connect" connected', () => {
  const forProject = () => ({ host: 'claude-code', scope: 'project' as const, project });
  const forAccount = { host: 'claude-code', scope: 'user' as const };

  it('gets no second hook from the bridge', () => {
    connectHost(sys, forProject());
    expect(prompts(inProject())).toHaveLength(1);
    expect(() => bridgeInit(sys, project, { hook: true })).toThrow(/already connected/);
    expect(() => bridgeInit(sys, project, { hook: false, observe: true })).toThrow(/already connected/);
    expect(prompts(inProject())).toHaveLength(1);
    expect(bridgeStatus(project, sys.home).connected).toBe(false);
  });

  it('takes the bridge when only the account is connected, which has no hooks', () => {
    connectHost(sys, { ...forAccount, expect: planHost(sys, forAccount).fingerprint });
    bridgeInit(sys, project, { hook: true });
    expect(prompts(inProject())).toHaveLength(1);
  });

  it('gets no second hook from bootstrap', () => {
    connectHost(sys, forProject());
    const plan = planBootstrap(sys, project);
    expect(plan.bridged).toBe(true);
    applyBootstrap(sys, depsFor(sys), plan);
    expect(prompts(inProject())).toHaveLength(1);
  });

  it('is shown as connected by init, with the command that takes it back', async () => {
    connectHost(sys, forProject());
    const said = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    await buildProgram().parseAsync(['node', 'synaptome', '--home', sys.home, 'init', '--project', project]);
    const text = said.mock.calls.map(([t]) => String(t)).join('');
    said.mockRestore();
    expect(text).toContain(`was already connected: ${project} (prompt hook)`);
    expect(text).toContain(`undo: synaptome hosts disconnect claude-code --project "${project}"`);
    expect(prompts(inProject())).toHaveLength(1);
  });

  it('may still get the MCP server alone, and hooks after it was disconnected', () => {
    connectHost(sys, forProject());
    bridgeInit(sys, project, { hook: false, observe: false, mcp: true });
    expect(prompts(inProject())).toHaveLength(1);
    const other = path.join(base, 'other');
    fs.mkdirSync(other);
    bridgeInit(sys, other, { hook: true });
    expect(prompts(path.join(other, '.claude', 'settings.local.json'))).toHaveLength(1);
    disconnectHost(sys, connectionOf(sys, forProject()));
    expect(prompts(inProject())).toEqual([]);
  });
});
