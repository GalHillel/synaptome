# Synaptome

**Your AI agent gets the right skill for the task, without you asking for it.**

Synaptome runs on your machine, between your AI coding agents and the thousands of skills, agents and MCP servers made
for them. It finds capabilities, checks them before anything can run, and gives each task the few that fit.

## See it in ten seconds

Needs Node.js 24 or later.

```
npm install -g synaptome
synaptome demo
```

The demo runs in a folder of its own: no network, no account, nothing of yours is read.

## Use it

```
synaptome init                                   # its own data folder; changes nothing else
synaptome inventory                              # audits the skills you already have (reads only)
synaptome hosts list                             # which agents are on this machine
synaptome hosts connect opencode --project .     # shows every change, then asks
```

Then work as usual. `synaptome` opens the terminal interface, `synaptome dashboard` the browser one, and every command
takes `--json`. `synaptome hosts disconnect` takes out exactly what was put in.

## What to expect

- 26 agent hosts are described, and how far each is proven differs a lot:
  [the table](https://github.com/GalHillel/synaptome/blob/main/docs/HOSTS.md).
- Downloaded content is quarantined, never executed, and never treated as instructions. An audit lowers the risk of a
  hostile skill; it cannot rule it out.
- Nothing is approved or installed without you, unless you sign a policy that covers it.
- Data stays in one folder: `%LOCALAPPDATA%\synaptome` on Windows, `~/.synaptome` elsewhere, or where `SYNAPTOME_HOME`
  or `--home` points.

[Documentation](https://github.com/GalHillel/synaptome#readme) ·
[Measured results, with the weak ones](https://github.com/GalHillel/synaptome/blob/main/docs/BENCHMARKS.md) ·
[Changelog](https://github.com/GalHillel/synaptome/blob/main/CHANGELOG.md)

Apache-2.0.
