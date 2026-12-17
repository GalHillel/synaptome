import { runHook } from './hook';

/**
 * Entry of the small hook bundle (`hook.mjs`). The launcher loads it instead of the whole command line when it is
 * asked to run `hook <event>`, which a host does on every prompt (plan NG, M2). Arguments: [--home <dir>] hook <event>.
 */
export async function main(argv: string[]) {
  const args = argv.slice(2);
  let home: string | undefined;
  let wrap: string | undefined;
  let host: string | undefined;
  let plain = false;
  const rest: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--home') home = args[++i];
    else if (args[i] === '--wrap') wrap = args[++i];
    else if (args[i] === '--host') host = args[++i];
    else if (args[i] === '--plain') plain = true;
    else if (args[i].startsWith('--home=')) home = args[i].slice(7);
    else rest.push(args[i]);
  }
  const at = rest.indexOf('hook');
  await runHook(at >= 0 ? (rest[at + 1] ?? '') : '', home, { launcher: argv[1], wrap, host, plain });
}
