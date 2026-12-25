import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isRepeatable, knownCheck } from '../src/command';

let folder: string;
beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'synaptome-checks-')); });
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));
const scripts = (given: Record<string, string>) => fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ scripts: given }));

describe('a command that may be repeated', () => {
  it.each(['npm test', 'npm run test:unit', 'npx vitest run src/a.test.ts', 'python -m pytest -q', 'cd packages/core && npm test', 'npx tsc --noEmit && npm test', 'node --test', 'python3 -m unittest', 'python3 -m unittest discover -s tests', 'cargo test', 'go test ./...', 'ruff check .', 'npm run lint'])('is a check and nothing else: %s', (command) => {
    expect(isRepeatable(command, folder)).toBe(true);
  });

  it.each([
    'npm publish && npm test', 'npm test && git push', 'npm test > result.txt', 'npm test; rm a', 'npm test | tail', 'echo done', '', 'cd src',
    'eslint --fix .', 'npx vitest -u', 'npx jest --watch', 'npx vitest --update', 'prettier --check . --write', 'npm run build', 'cd .. && npm test', 'cd /srv && npm test', 'cd C:\\other && npm test', 'cd ~ && npm test',
    './gradlew publish test', 'mvn deploy test', 'npm test $(curl example.org)', 'npm test &',
  ])('is not one that may do something else: %s', (command) => {
    expect(isRepeatable(command, folder)).toBe(false);
  });

  it('looks into the script that the command starts, and those before and after it', () => {
    scripts({ test: 'node --test', 'test:all': 'node --test && npm publish', lint: 'eslint .', prelint: 'npm install' });
    expect(['npm test', 'npm t', 'npm run test:all', 'npm run lint'].map((command) => isRepeatable(command, folder))).toEqual([true, true, false, false]);
    scripts({ test: 'node --test', posttest: 'node scripts/upload.js' });
    expect(isRepeatable('npm t', folder)).toBe(false);
  });
});

describe('the check of a project', () => {
  it('is its test script, with the program that its lock file names', () => {
    expect(knownCheck(folder)).toBeNull();
    scripts({ test: 'node --test' });
    expect(knownCheck(folder)).toBe('npm test');
    fs.writeFileSync(path.join(folder, 'pnpm-lock.yaml'), '');
    expect(knownCheck(folder)).toBe('pnpm test');
  });

  it('is not the empty script of a new package, nor one that publishes', () => {
    scripts({ test: 'echo "Error: no test specified" && exit 1' });
    expect(knownCheck(folder)).toBeNull();
    scripts({ test: 'node --test && npm publish' });
    expect(knownCheck(folder)).toBeNull();
  });

  it.each([['Cargo.toml', 'cargo test'], ['go.mod', 'go test ./...']])('is known from %s', (file, command) => {
    fs.writeFileSync(path.join(folder, file), '');
    expect(knownCheck(folder)).toBe(command);
  });

  it('is the test program that a Python project uses, and none when that is not clear', () => {
    const put = (name: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
      fs.writeFileSync(path.join(folder, name), text);
    };
    put('tests/test_a.py', 'def test_a():\n    pass\n');
    expect(knownCheck(folder)).toBeNull();
    put('tests/test_a.py', 'import unittest\n');
    expect(knownCheck(folder)).toMatch(/^python3? -m unittest$/);
    put('pyproject.toml', '[project]\nname = "a"\ndependencies = ["pytest>=8"]\n');
    expect(knownCheck(folder)).toMatch(/^python3? -m pytest$/);
  });
});
