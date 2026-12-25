import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Command } from 'commander';
import { PRODUCT, appendSpool, launchCommand, resolveHome, terminalText } from '@synaptome/core';
import { type HostManifest, detectHost, hostEnv, loadHosts } from '@synaptome/hosts';
import { keptOutput } from '@synaptome/output';
import { CliError, EXIT, print, printJson } from '../ctx';
import { answerFor } from '../hook';
import { lineFor } from '../hook-line';
import { type NotRun, closedReason, failedReason } from '../hook-state';
import { launcherPath } from './bridge';

const LONGEST_ARGUMENT = 7_000;

async function chosenFor(home: string | undefined, host: string, text: string): Promise<{ line: string; context: string }> {
  const failed = (notRun: NotRun) => ({ line: lineFor({ kind: 'failed', ...notRun }, text), context: '' });
  try {
    const answer = await answerFor(home, { text, launcher: launcherPath(), project: process.cwd(), host: { id: host, event: 'UserPromptSubmit', plain: false, shown: true } }, performance.now());
    if (answer.closed || !answer.output) return failed(closedReason(home));
    const { systemMessage, hookSpecificOutput } = JSON.parse(answer.output);
    return { line: systemMessage, context: hookSpecificOutput?.additionalContext ?? '' };
  } catch (e) {
    return failed(failedReason(e));
  }
}

export interface Launch { file: string; args: string[]; options: { windowsVerbatimArguments?: boolean }; folder?: string }

export function launchWith(program: string, args: string[], message: string): Launch {
  const saying = (text: string) => launchCommand(program, args.map((a) => (a === '$message' ? text : a)));
  if (message.length <= LONGEST_ARGUMENT) {
    try {
      return saying(message);
    } catch {
    }
  }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), `${PRODUCT.bin}-run-`));
  const file = path.join(folder, 'request.md');
  fs.writeFileSync(file, message);
  return { ...saying(`Read the file ${file} and do what it asks.`), folder };
}

const running = ({ file, args, options }: Launch) => new Promise<number>((resolve, reject) => {
  const stay = () => undefined;
  process.on('SIGINT', stay);
  const child = spawn(file, args, { stdio: 'inherit', ...options });
  child.on('error', reject);
  child.on('close', (code) => {
    process.off('SIGINT', stay);
    resolve(code ?? EXIT.error);
  });
});

function agentCalled(name: string, home: string): HostManifest {
  const { hosts } = loadHosts(home);
  const host = hosts.find((h) => h.id === name || h.detect.programs.includes(name));
  const startable = hosts.filter((h) => h.start).map((h) => h.id).join(', ');
  if (!host) throw new CliError(`No agent "${name}"`, EXIT.notFound, `use one of: ${startable}`);
  if (host.start) return host;
  if (host.hooks) {
    const onRequest = Object.values(host.hooks).some((hook) => hook?.contract === 'after-tool') ? ' --hook' : '';
    throw new CliError(`${host.title} asks ${PRODUCT.name} about every message by itself, once it is connected`, EXIT.usage, `${PRODUCT.bin} hosts connect ${host.id} --project .${onRequest} --yes`);
  }
  throw new CliError(`${host.title} documents no way to be started with a request`, EXIT.usage, `use one of: ${startable}`);
}

function partOf(text: string, { lines, find }: { lines?: string; find?: string }): string {
  if (!lines && !find) return text;
  const [, from, to] = /^(\d+)(?:-(\d+))?$/.exec(lines ?? '1-9999999') ?? [];
  if (!from) throw new CliError('--lines must look like 40-80', EXIT.usage);
  const numbered = text.replace(/\n$/, '').split('\n').map((line, i) => ({ line, at: i + 1 }));
  const wanted = numbered.filter(({ line, at }) => at >= Number(from) && at <= Number(to ?? from) && line.includes(find ?? ''));
  return wanted.map(({ line, at }) => (find ? `${at}: ${line}\n` : `${line}\n`)).join('');
}

export function registerRun(program: Command) {
  program
    .command('output <key>')
    .description('print the whole output of a command that was shortened for an agent')
    .option('--lines <from-to>', 'only these lines, such as 40-80')
    .option('--find <text>', 'only the lines that hold this text, with their numbers')
    .action((key: string, opts: { lines?: string; find?: string }, cmd: Command) => {
      const home = resolveHome(cmd.optsWithGlobals().home);
      const text = keptOutput(home, key);
      if (text === null) throw new CliError(`No output "${key}" is kept`, EXIT.notFound, 'the last 200 are kept for 30 days; run the command again');
      appendSpool(home, { ts: new Date().toISOString(), sid: '', host: PRODUCT.bin, ev: 'output-read', subject: key });
      process.stdout.write(partOf(text, opts));
    });
  program
    .command('run <agent> <request>')
    .description('choose a skill for a request, then start an agent that has no hook with both')
    .option('--dry-run', 'show what the agent would get, and start nothing')
    .action(async (name: string, request: string, opts: { dryRun?: boolean }, cmd: Command) => {
      const g = cmd.optsWithGlobals();
      const host = agentCalled(name, resolveHome(g.home));
      const text = request.trim();
      if (!text || text.startsWith('-')) throw new CliError('The request must be text that does not start with "-"', EXIT.usage);
      const agent = detectHost(host, hostEnv(process.cwd())).program;
      if (!agent && !opts.dryRun) throw new CliError(`${host.title} was not found on PATH`, EXIT.notFound, host.docs);
      const { line, context } = await chosenFor(g.home, host.id, text);
      const message = context ? `${text}\n\nNote from ${PRODUCT.name}, which looked for skills that fit this request:\n${context}` : text;
      if (opts.dryRun) return g.json ? printJson({ agent: host.id, program: agent, args: host.start!.args, line, message }) : print(`${line}\n\n${[host.detect.programs[0], ...host.start!.args].join(' ')}\n\n${message}`);
      process.stderr.write(`${terminalText(line)}\n`);
      const launch = launchWith(agent!, host.start!.args, message);
      try {
        process.exitCode = await running(launch);
      } finally {
        if (launch.folder) fs.rmSync(launch.folder, { recursive: true, force: true });
      }
    });
}
