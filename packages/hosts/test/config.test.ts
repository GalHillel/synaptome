import { describe, expect, it } from 'vitest';
import { type ConfigFormat, type EntryAddress, addEntry, addItem, editBetween, parseConfig, readEntry, removeEntry, removeItem, undoItem } from '../src/config';
import { addBlock, readBlock, removeBlock } from '../src/block';

const VALUE = { command: 'node', args: ['C:\\Program Files\\x\\synaptome.mjs', '--home', '/home/user/a b', 'mcp'], env: { A: '1' } };
const at = (format: ConfigFormat, key: string[]): EntryAddress => ({ format, key, name: 'synaptome' });

const FILES: [string, EntryAddress, string][] = [
  ['JSON, two spaces', at('json', ['mcpServers']), '{\n  "mcpServers": {\n    "mine": { "command": "x", "args": [] }\n  },\n  "theme": "dark"\n}\n'],
  ['JSON, tabs and no final newline', at('json', ['mcpServers']), '{\n\t"z": 1,\n\t"mcpServers": {\n\t\t"mine": {\n\t\t\t"url": "https://x.example"\n\t\t}\n\t}\n}'],
  ['JSON, Windows line endings', at('json', ['mcpServers']), '{\r\n    "mcpServers": {\r\n        "mine": {}\r\n    }\r\n}\r\n'],
  ['JSON without the table', at('json', ['mcp', 'servers']), '{\n  "theme": "dark"\n}\n'],
  ['JSONC with comments and a trailing comma', at('jsonc', ['mcp']), '// my settings\n{\n  // keep this\n  "mcp": {\n    "mine": { "type": "local" }, // mine\n  },\n  /* and this */\n  "share": "manual",\n}\n'],
  ['TOML with comments', at('toml', ['mcp_servers']), '# my config\nmodel = "x" # why\n\n[mcp_servers.mine]\ncommand = "npx"\n\n[profiles.fast]\nmodel = "y"\n'],
  ['TOML with an explicit parent table', at('toml', ['mcp_servers']), '[mcp_servers]\n[mcp_servers.mine]\ncommand = "npx"\n'],
  ['TOML, Windows line endings', at('toml', ['mcp_servers']), 'model = "x"\r\n\r\n[a]\r\nb = 1\r\n'],
  ['JSONC, comment on the opening line', at('jsonc', ['mcp']), '{ // settings\n  "mcp": { // servers\n    "mine": {} // last\n  }\n}\n'],
  ['JSON on one line', at('json', ['mcpServers']), '{"theme":"dark"}'],
  ['an empty JSON table', at('json', ['mcpServers']), '{}\n'],
];

describe('one entry in a person\'s configuration file', () => {
  it.each(FILES)('%s: adding keeps every other byte meaningful, removing gives the file back', (_n, a, text) => {
    const added = addEntry(text, a, VALUE);
    expect(readEntry(added, a)).toEqual(VALUE);
    for (const line of text.split(/\r?\n/).filter((l) => /\/\/|#|\/\*/.test(l))) expect(added).toContain(line);
    expect(added.includes('\r\n')).toBe(text.includes('\r\n'));
    const removed = removeEntry(added, a);
    expect(parseConfig(removed, a.format)).toEqual(parseConfig(text, a.format));
    expect(removed).toBe(text);
  });

  it('YAML keeps comments and values, and drops only its own entry', () => {
    const a = at('yaml', ['extensions']);
    const text = '# goose\nprovider: ollama # local\nextensions:\n  # built in\n  developer:\n    enabled: true\n    type: builtin\n';
    const added = addEntry(text, a, VALUE);
    for (const c of ['# goose', '# local', '# built in']) expect(added).toContain(c);
    expect(removeEntry(added, a)).toBe(text);
    const fresh = addEntry('', a, VALUE);
    expect(readEntry(fresh, a)).toEqual(VALUE);
    expect(removeEntry(fresh, a).trim()).toBe('');
  });

  it('keeps the comments a person wrote around the entry', () => {
    const at = { format: 'jsonc' as const, key: ['mcp'], name: 'synaptome' };
    const cases = [
      ['{\n  "mcp": {\n    "a": {}, // keep: my server\n    /* and this */\n    "synaptome": {}\n  }\n}\n', '{\n  "mcp": {\n    "a": {} // keep: my server\n    /* and this */\n  }\n}\n'],
      ['{"mcp":{"a":{}, // keep\n "synaptome":{}}}', '{"mcp":{"a":{} // keep\n}}'],
      ['{\n  "mcp": {\n    "synaptome": {} /* one, two */,\n    // about b\n    "b": {}\n  }\n}\n', '{\n  "mcp": {\n    /* one, two */\n    // about b\n    "b": {}\n  }\n}\n'],
      ['{"mcp":{"a":1, "synaptome":{}, "b":2}}', '{"mcp":{"a":1, "b":2}}'],
    ];
    for (const [before, after] of cases) expect(removeEntry(before, at)).toBe(after);
  });

  it('keeps the comments a person wrote around an item of a list', () => {
    const at = { format: 'jsonc' as const, key: ['on'] };
    const ours = { run: 'synaptome' };
    const cases = [
      ['{"on": [\n  {"u":1}, // mine\n  {"run":"synaptome"}\n]}', '{"on": [\n  {"u":1} // mine\n]}'],
      ['{"on": [\n  {"run":"synaptome"}, // about u\n  {"u":1}\n]}', '{"on": [\n  // about u\n  {"u":1}\n]}'],
      ['{"on": [{"u":1}, {"run":"synaptome"}, {"v":1}]}', '{"on": [{"u":1}, {"v":1}]}'],
    ];
    for (const [before, after] of cases) expect(removeItem(before, at, ours)).toBe(after);
  });

  it('adds and removes one table of a TOML list, and keeps the tables of the person around it', () => {
    const hooks = { format: 'toml' as const, key: ['hooks'] };
    const [ours, helper] = [{ event: 'UserPromptSubmit', command: 'synaptome "x"', timeout: 20 }, { event: 'PreToolUse', command: 'synaptome "x"', timeout: 20 }];
    const mine = '# mine\n[[hooks]]\nevent = "Stop" # when it stops\ncommand = "beep"\n\n[hooks.more]\nloud = true\n';
    for (const text of ['', 'model = "x"\n', mine, mine.replaceAll('\n', '\r\n'), `${mine}\n[theme]\nname = "dark"`]) {
      const added = addItem(addItem(text, hooks, ours), hooks, helper);
      expect(parseConfig(added, 'toml').hooks).toEqual([...((parseConfig(text, 'toml').hooks as unknown[]) ?? []), ours, helper]);
      expect(added.startsWith(text)).toBe(true);
      expect(/[^\r]\n/.test(added)).toBe(!text.includes('\r\n'));
      expect(parseConfig(removeItem(removeItem(added, hooks, ours), hooks, helper), 'toml')).toEqual(parseConfig(text, 'toml'));
      const later = `${added}\n# later\n[[hooks]]\nevent = "Notification"\ncommand = "ring"\n`;
      const left = removeItem(removeItem(later, hooks, ours), hooks, helper);
      expect((parseConfig(left, 'toml').hooks as any[]).map((x) => x.event)).toEqual(text.includes('Stop') ? ['Stop', 'Notification'] : ['Notification']);
      for (const kept of ['# later', ...(text.includes('Stop') ? ['# mine', '# when it stops'] : [])]) expect(left).toContain(kept);
    }
    const once = addItem(mine, hooks, ours);
    expect(undoItem(once, editBetween(mine, once), hooks, ours)).toBe(mine);
    expect(removeItem(mine, hooks, ours)).toBe(mine);
    expect(() => addItem(once, hooks, ours)).toThrow(/already has/);
    expect(() => addItem('hooks = [{ event = "Stop" }]\n', hooks, ours)).toThrow(/left exactly as it is.*Add this by hand[\s\S]*\[\[hooks\]\]/);
    expect(() => removeItem('hooks = [{ event = "UserPromptSubmit", command = "synaptome \\"x\\"", timeout = 20 }]\n', hooks, ours)).toThrow(/remove it by hand/);
  });

  it('puts one value into a TOML table that is there or not, and takes only that value out', () => {
    const line = { format: 'toml' as const, key: ['status_line'], name: 'command' };
    const cases = ['', 'theme = "dark"\n', 'theme = "dark"\n\n[status_line]\nitems = ["git"] # mine\n\n[editor]\ncommand = "vi"\n', '[status_line]', '[status_line]\r\nitems = []\r\n'];
    for (const text of cases) {
      const added = addEntry(text, line, 'node "a b" line');
      expect(readEntry(added, line)).toBe('node "a b" line');
      const removed = removeEntry(added, line, 'x', text.includes('[status_line]') ? 1 : 0);
      expect(parseConfig(removed, 'toml')).toEqual(parseConfig(text, 'toml'));
      expect(removed.trim()).toBe(text.trim());
      expect(added.includes('\r\n')).toBe(text.includes('\r\n'));
    }
    expect(() => addEntry('status_line = { items = [] }\n', line, 'x')).toThrow(/left exactly as it is/);
    expect(() => removeEntry('status_line = { command = "x" }\n', line)).toThrow(/remove it by hand/);
  });

  it('never replaces an entry of the same name, and never edits a file it cannot read', () => {
    expect(() => addEntry('{"mcpServers":{"synaptome":{"command":"theirs"}}}', at('json', ['mcpServers']), VALUE)).toThrow(/already has/);
    expect(() => addEntry('{"mcpServers": {', at('json', ['mcpServers']), VALUE)).toThrow(/not valid JSON/);
    expect(() => addEntry('{"a":1} // c', at('json', ['mcpServers']), VALUE)).toThrow(/not valid JSON/);
    expect(() => addEntry('{"mcpServers": []}', at('json', ['mcpServers']), VALUE)).toThrow(/not a table/);
    expect(() => addEntry('[1]', at('json', ['mcpServers']), VALUE)).toThrow(/table of settings/);
    expect(() => addEntry('mcp_servers = { a = { command = "x" } }\n', at('toml', ['mcp_servers']), VALUE)).toThrow(/nothing was written|left exactly|not valid/);
    expect(() => addEntry('a: [1', at('yaml', ['extensions']), VALUE)).toThrow(/not valid YAML/);
  });

  it('names that look special are only data (prototype keys, dots, quotes)', () => {
    const a = { ...at('json', ['mcpServers']), name: '__proto__' };
    expect(readEntry('{"mcpServers":{}}', a)).toBeUndefined();
    const dotted = { ...at('toml', ['mcp_servers']), name: 'a.b "c"' };
    const t = addEntry('x = 1\n', dotted, VALUE);
    expect(readEntry(t, dotted)).toEqual(VALUE);
    expect(removeEntry(t, dotted)).toBe('x = 1\n');
  });

  it('holds for 400 generated files in every format (seeded)', () => {
    let seed = 20261217;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
    const word = () => ['alpha', 'b-c', 'x_y', 'é', 'a b', 'true', '1', 'n/a'][rnd(8)] + rnd(50);
    const val = (d: number): any => (d > 2 || rnd(3) ? [word(), rnd(1000), !!rnd(2), [word(), word()]][rnd(4)] : Object.fromEntries(Array.from({ length: 1 + rnd(3) }, () => [word(), val(d + 1)])));
    for (let i = 0; i < 400; i++) {
      const format = (['json', 'jsonc', 'toml', 'yaml'] as const)[i % 4];
      const a = at(format, i % 3 ? ['mcpServers'] : ['deep', 'servers']);
      const data: any = Object.fromEntries(Array.from({ length: rnd(5) }, () => [word(), val(0)]));
      if (rnd(2)) data[a.key[0]] = a.key[1] ? { [a.key[1]]: { other: { command: word() } } } : { other: { command: word() } };
      let text = '{}';
      for (const k of Object.keys(data)) text = JSON.stringify(data, null, 1 + rnd(4)) + (k ? '\n' : '');
      if (format === 'toml' || format === 'yaml') {
        text = '';
        for (const [k, v] of Object.entries(data)) if (v && typeof v === 'object' && !Array.isArray(v)) continue; else text = addEntry(text || (format === 'toml' ? '# t\n' : '# t\n'), { format, key: ['plain'], name: k }, { v } as any);
      }
      const added = addEntry(text, a, VALUE);
      expect(readEntry(added, a), `${format} #${i}\n${text}`).toEqual(VALUE);
      expect(parseConfig(removeEntry(added, a), format)).toEqual(parseConfig(text, format));
    }
  });
});

describe('the block in an instruction file', () => {
  it.each(['# Project\n\nRules.\n', '# Project', '', '# P\r\n\r\nRules.\r\n'])('is added at the end and removed without a trace: %j', (text) => {
    const added = addBlock(text, 'Use it.\nWell.');
    expect(readBlock(added)).toContain('Use it.');
    expect(added.startsWith(text)).toBe(true);
    const removed = removeBlock(added);
    expect(removed === text || removed === `${text}\n`).toBe(true);
  });
  it('refuses damaged markers', () => {
    const added = addBlock('x\n', 'y');
    expect(() => removeBlock(added.replace('<!-- synaptome:end -->', ''))).toThrow(/incomplete/);
    expect(() => removeBlock(added + added)).toThrow(/repeated/);
  });
});
