import { Command, CommanderError } from 'commander';
import { PRODUCT } from '@synaptome/core';
import { CliError, EXIT, reportError } from './ctx';
import { registerAcquisition, registerPolicy } from './commands/acquisition';
import { registerAutonomy } from './commands/autonomy';
import { registerDiscovery } from './commands/discovery';
import { registerHosts } from './commands/hosts';
import { registerDemo } from './commands/demo';
import { registerForge } from './commands/forge';
import { registerMigrate } from './commands/migrate';
import { registerRouting } from './commands/routing';
import { registerCapsules } from './commands/capsules';
import { registerUsage } from './commands/usage';
import { registerRename } from './commands/rename';
import { registerRun } from './commands/run';
import { registerSetup } from './commands/setup';
import { registerUpgrade } from './commands/upgrade';
import { registerUpdate } from './commands/update';
import { registerSystem } from './commands/system';
import { registerUi } from './commands/ui';
import { registerAgents } from './commands/agents';
import { registerProviders } from './commands/providers';
import { registerWorkflow } from './commands/workflow';

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + Number(a[i - 1] !== b[j - 1])));
    row = next;
  }
  return row[b.length];
}

function refuseUnknownWords(group: Command, path: string[]) {
  const names = group.commands.flatMap((c) => [c.name(), ...c.aliases()]);
  for (const c of group.commands) {
    if (c.commands.length) refuseUnknownWords(c, [...path, c.name()]);
    if (c.registeredArguments.at(-1)?.variadic) continue;
    c.hook('preAction', (_, run) => {
      if (run !== c || c.args.length <= c.registeredArguments.length) return;
      const extra = c.args[c.registeredArguments.length];
      const viaDefault = ![c.name(), ...c.aliases()].includes(group.args[0]);
      const near = viaDefault ? names.map((n) => ({ n, d: distance(extra, n) })).sort((x, y) => x.d - y.d)[0] : undefined;
      throw new CliError(viaDefault ? `unknown command "${extra}"` : `unexpected argument "${extra}" for ${[...path, c.name()].join(' ')}`, EXIT.usage, near && near.d <= Math.max(1, Math.floor(extra.length / 3)) ? `did you mean "${[...path, near.n].join(' ')}"?` : `see: ${path.join(' ')} --help`);
    });
  }
}

export function buildProgram(): Command {
  const program: Command = new Command(PRODUCT.bin)
    .description(`${PRODUCT.name} — ${PRODUCT.tagline}`)
    .version(PRODUCT.version)
    .option('--home <dir>', `${PRODUCT.name} home directory (default: the ${PRODUCT.envPrefix}_HOME variable, else the per-user data directory)`)
    .option('--json', 'machine-readable JSON output')
    .showHelpAfterError('(run with --help for usage)')
    .allowExcessArguments()
    .exitOverride()
    .configureOutput({ writeErr: (text) => void (program.opts().json || process.stderr.write(text)) });
  registerSystem(program);
  registerSetup(program);
  registerDemo(program);
  registerUpgrade(program);
  registerUpdate(program);
  registerHosts(program);
  registerDiscovery(program);
  registerAcquisition(program);
  registerAutonomy(program);
  registerPolicy(program);
  registerRouting(program);
  registerRename(program);
  registerRun(program);
  registerCapsules(program);
  registerUsage(program);
  registerForge(program);
  registerUi(program);
  registerMigrate(program);
  registerWorkflow(program);
  registerProviders(program);
  registerAgents(program);
  refuseUnknownWords(program, [PRODUCT.bin]);
  return program;
}

export async function main(argv: string[]) {
  process.env.NoDefaultCurrentDirectoryInExePath = '1';
  const program = buildProgram();
  const json = () => !!program.opts().json;
  try {
    await program.parseAsync(argv);
  } catch (e) {
    if (!(e instanceof CommanderError)) return reportError(e, json(), program.opts().home);
    process.exitCode = e.exitCode === 0 ? EXIT.ok : EXIT.usage;
    if (e.exitCode !== 0 && json()) reportError(new CliError(e.code === 'commander.help' ? 'a command is missing' : e.message.replace(/^error: /, ''), EXIT.usage, 'add --help for usage'), true);
  }
}
