import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tempSystem } from '@synaptome/core';
import { pluginFiles } from '../src/plugin-folder';
import { shortText } from '../plugin/tools.js';

const DEPLOY = `Puts a build on a server and waits for it.

A deployment is a pleasant thing. The name must be lower case. The port defaults to 8080.

Usage:
- Works with every kind of project
- Never deploy on a Friday (e.g. "deploy --now" on 2026-12-25)
- The name must be lower case
- Never use a name in lower case that holds a dot
  - dots break the certificate, so the server returns an error

Servers to choose from:
- main: The server of the customers. It is large. It accepts at most 5 builds a day.
- lab: The server of the team.

<good-example>
deploy --name shop, which must be lower case
</good-example>

## Notes
Friendly words about servers.

## Examples
- Deploying the shop, if it is ready
  and never before

## Rules
1. Do not stop a deployment when it hangs.
   For example, never press a key.`;

describe('the short text of a tool', () => {
  it('keeps the first sentence, every rule, limit, default and label, and drops examples, repeats and small talk', () => {
    expect(shortText(DEPLOY)).toBe(`Puts a build on a server and waits for it.
The name must be lower case. The port defaults to 8080.
Usage:
- Never deploy on a Friday
- Never use a name in lower case that holds a dot
  - dots break the certificate, so the server returns an error
Servers to choose from:
- main: The server of the customers. It accepts at most 5 builds a day.
- lab: The server of the team.
## Rules
1. Do not stop a deployment when it hangs.`);
  });

  it('keeps of a tool that is hardly used only what it is, its labels and what must or must not be done', () => {
    expect(shortText(DEPLOY, true)).toBe(`Puts a build on a server and waits for it.
The name must be lower case.
Usage:
- Never deploy on a Friday
- Never use a name in lower case that holds a dot
Servers to choose from:
- main: The server of the customers.
- lab: The server of the team.
## Rules
1. Do not stop a deployment when it hangs.`);
  });

  it('keeps a block of code, unless it is an example or the tool is hardly used', () => {
    const text = 'Runs a query.\n```sql\nSELECT 1\n\nFROM x\n```\nExample:\n  ```sql\n  SELECT 2\n  ```\nThe query must end with a semicolon.';
    expect(shortText(text)).toBe('Runs a query.\n```sql\nSELECT 1\nFROM x\n```\nThe query must end with a semicolon.');
    expect(shortText(text, true)).toBe('Runs a query.\nThe query must end with a semicolon.');
  });

  it.each(['It removes the folder for good.', 'Customers are charged at once.', 'The letter is sent to every customer.', 'It publishes the page.'])('keeps a warning even of a tool that is hardly used: %s', (warning) => {
    const text = `Handles a customer. Friendly words about customers. ${warning}`;
    expect(shortText(text)).toBe(`Handles a customer. ${warning}`);
    expect(shortText(text, true)).toBe(`Handles a customer. ${warning}`);
  });

  it('does not take the opposite of a rule for a repeat of it', () => {
    const text = 'Reads a file.\nDo not read a large file at once. Read a large file at once if you must.\nRead a large file at once if you must.';
    expect(shortText(text)).toBe('Reads a file.\nDo not read a large file at once. Read a large file at once if you must.');
  });

  it.each(['Liest eine Datei – größere Dateien nur in Teilen, möglichst mit Angabe der Länge für jede einzelne Fläche.', 'קורא קובץ. קובץ גדול נקרא בחלקים.', 'Reads a file.', '', 'Tool:'])('leaves another language and a text that cannot be shorter as they are: %s', (text) => {
    expect(shortText(text)).toBe(text);
    expect(shortText(text, true)).toBe(text);
  });
});

describe('the plugin that shortens them', () => {
  let sys: ReturnType<typeof tempSystem>;
  beforeEach(() => { sys = tempSystem(); });
  afterEach(() => {
    vi.unstubAllEnvs();
    sys.dispose();
  });
  const remembered = () => path.join(sys.home, 'cache', 'tools-opencode.json');
  let copies = 0;
  const load = async () => {
    const files = pluginFiles(sys.home, 'opencode');
    const folder = path.join(sys.home, 'plugins', `copy-${copies++}`, 'opencode');
    fs.mkdirSync(folder, { recursive: true });
    for (const [file, text] of files) fs.writeFileSync(path.join(folder, path.basename(file)), text.replace("path.join(here, '..', '..')", "path.join(here, '..', '..', '..')"));
    return (await import(/* @vite-ignore */ pathToFileURL(path.join(folder, 'server.js')).href)).default;
  };
  const texts = async (plugin: any, ...tools: string[]) => {
    const hooks = await plugin.server({ client: {}, directory: sys.home });
    const shown = await Promise.all(tools.map(async (toolID) => {
      const output = { description: DEPLOY, parameters: { type: 'object' } };
      await hooks['tool.definition']({ toolID }, output);
      expect(output.parameters).toEqual({ type: 'object' });
      return output.description;
    }));
    return { hooks, shown };
  };
  const [SHORT, RARE] = [shortText(DEPLOY), shortText(DEPLOY, true)];

  it('starts with the tools that are hardly ever used, and gives a used one its rules back from the next start on', async () => {
    const first = await load();
    const { hooks, shown } = await texts(first, 'bash', 'webfetch', 'deploy');
    expect(shown).toEqual([SHORT, RARE, SHORT]);
    for (const [sessionID, tool] of [['a', 'webfetch'], ['a', 'webfetch'], ['b', 'bash'], ['a', 'bash']]) await hooks['tool.execute.after']({ tool, sessionID }, {});
    expect(JSON.parse(fs.readFileSync(remembered(), 'utf8'))).toEqual([{ id: 'a', tools: ['webfetch', 'bash'] }, { id: 'b', tools: ['bash'] }]);
    expect((await texts(first, 'webfetch')).shown).toEqual([RARE]);
    expect((await texts(await load(), 'webfetch', 'task', 'deploy')).shown).toEqual([SHORT, RARE, SHORT]);
  });

  describe('with SYNAPTOME_TOOLS=used', () => {
    const settled = async (config: object) => {
      const { hooks } = await texts(await load());
      await hooks.config(config);
      return config;
    };
    beforeEach(() => vi.stubEnv('SYNAPTOME_TOOLS', 'used'));

    it('leaves out the two helpers that nothing used, after every rule of the person', async () => {
      expect(await settled({})).toEqual({ permission: { task: 'deny', todowrite: 'deny' } });
      expect(await settled({ permission: 'ask' })).toEqual({ permission: { '*': 'ask', task: 'deny', todowrite: 'deny' } });
      expect(Object.keys((await settled({ permission: { bash: 'ask', '*': 'allow' } }) as any).permission)).toEqual(['bash', '*', 'task', 'todowrite']);
    });

    it('keeps a helper from the next start on once a session used it', async () => {
      const { hooks } = await texts(await load());
      await hooks['tool.execute.after']({ tool: 'todowrite', sessionID: 'a' }, {});
      expect(await settled({})).toEqual({ permission: { task: 'deny' } });
    });

    it.each([
      [{ permission: { task: 'ask', todowrite: 'allow' } }],
      [{ tools: { task: true, todowrite: true } }],
      [{ agent: { mine: { permission: { task: 'allow', todowrite: 'allow' } } } }],
      [{ agent: { mine: { tools: { task: true, todowrite: true } } } }],
    ])('changes nothing where the person has a rule of their own: %j', async (config) => {
      const before = structuredClone(config);
      expect(await settled(config)).toEqual(before);
    });

    it.each([[{ agent: { reviewer: { mode: 'subagent' } } }], [{ agent: { any: { prompt: 'Review.' } } }], [{ command: { look: { template: 'Look.', subtask: true } } }]])('keeps the helper that starts other agents for the agents and commands of the person: %j', async (own) => {
      expect(await settled(own)).toEqual({ ...own, permission: { todowrite: 'deny' } });
    });

    it('does nothing when it is off', async () => {
      vi.stubEnv('SYNAPTOME_TOOLS', '');
      expect(await settled({})).toEqual({});
    });
  });

  it('after twenty sessions takes every tool that none of them used for one that is hardly used', async () => {
    const { hooks } = await texts(await load());
    for (let i = 0; i < 25; i++) await hooks['tool.execute.after']({ tool: i ? 'bash' : 'deploy', sessionID: `s${i}` }, {});
    expect(JSON.parse(fs.readFileSync(remembered(), 'utf8'))).toHaveLength(20);
    expect((await texts(await load(), 'bash', 'deploy')).shown).toEqual([SHORT, RARE]);
  });

  it.each(['not json', '{}', '[1, {"id": "a"}, null]'])('starts anew when what it remembers cannot be read: %s', async (text) => {
    fs.mkdirSync(path.dirname(remembered()), { recursive: true });
    fs.writeFileSync(remembered(), text);
    expect((await texts(await load(), 'bash', 'webfetch')).shown).toEqual([SHORT, RARE]);
  });

  it('goes on when it cannot remember, and leaves every text alone when told so', async () => {
    fs.rmSync(path.join(sys.home, 'cache'), { recursive: true, force: true });
    fs.writeFileSync(path.join(sys.home, 'cache'), 'a file in its place');
    const { hooks } = await texts(await load());
    await hooks['tool.execute.after']({ tool: 'bash', sessionID: 'a' }, {});
    vi.stubEnv('SYNAPTOME_TOOL_TEXT', 'whole');
    expect((await texts(await load(), 'bash', 'webfetch')).shown).toEqual([DEPLOY, DEPLOY]);
  });

  it('adds to what another start of the agent has written since', async () => {
    const [{ hooks: one }, { hooks: two }] = [await texts(await load()), await texts(await load())];
    await one['tool.execute.after']({ tool: 'bash', sessionID: 'a' }, {});
    await two['tool.execute.after']({ tool: 'read', sessionID: 'b' }, {});
    expect(JSON.parse(fs.readFileSync(remembered(), 'utf8'))).toEqual([{ id: 'a', tools: ['bash'] }, { id: 'b', tools: ['read'] }]);
  });

  it('leaves a tool without a text alone', async () => {
    const { hooks } = await texts(await load());
    const output = { description: undefined };
    await hooks['tool.definition']({ toolID: 'bare' }, output);
    expect(output.description).toBeUndefined();
  });

  it('does the same in version 2', async () => {
    const hooks: Record<string, (event: any) => unknown> = {};
    const hook = async (name: string, fn: any) => { hooks[name] = fn; };
    await (await load()).setup({ location: { directory: sys.home }, session: { hook }, tool: { hook } });
    hooks['execute.after']({ tool: 'bash', sessionID: 'a' });
    expect(JSON.parse(fs.readFileSync(remembered(), 'utf8'))).toEqual([{ id: 'a', tools: ['bash'] }]);
    const event = { sessionID: 'a', messages: [], system: [], tools: { bash: { description: DEPLOY, input: {} }, task: { description: DEPLOY, input: {} } } };
    await hooks.context(event);
    expect(Object.values(event.tools).map((t) => t.description)).toEqual([SHORT, RARE]);
  });
});
