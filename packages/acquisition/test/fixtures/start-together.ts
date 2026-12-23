import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';

export function waitForStart(startFile: string) {
  process.stdout.write('ready\n');
  while (!fs.existsSync(startFile)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
}

export function reported(child: ChildProcess, line: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let said = '';
    const listen = (d: unknown) => {
      said += d;
      if (said.includes(`${line}\n`)) resolve();
    };
    child.stdout!.on('data', listen);
    child.stderr!.on('data', (d) => (said += d));
    child.once('error', reject);
    child.once('close', (code) => reject(new Error(`the process ended with ${code} before it said "${line}": ${said}`)));
  });
}

export async function startTogether(commands: string[][], startFile: string, options: { cwd: string; env: NodeJS.ProcessEnv }): Promise<string[]> {
  const children = commands.map((args) => spawn(process.execPath, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 }));
  const outputs = children.map((child) => new Promise<string>((resolve) => {
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', () => resolve(out.replace('ready\n', '').trim()));
  }));
  try {
    await Promise.all(children.map((child) => reported(child, 'ready')));
  } catch (e) {
    for (const child of children) child.kill();
    throw e;
  }
  fs.writeFileSync(startFile, '');
  return Promise.all(outputs);
}
