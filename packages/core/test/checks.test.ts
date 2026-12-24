import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type SpoolRecord, appendSpool, checksIn, collectHostEvents, tempSystem } from '../src';

describe('which checks a command ran', () => {
  it.each([
    ['npm test', 'tests'], ['npm run test:unit -- --run', 'tests'], ['pnpm -s test', 'tests'], ['pnpm run --silent test', 'tests'], ['npx vitest run src/a.test.ts', 'tests'],
    ['CI=1 yarn test', 'tests'], ['python -m pytest -q "tests/a b.py"', 'tests'], ['uv run pytest', 'tests'], ['node --import tsx --test x.mjs', 'tests'], ['go test ./...', 'tests'],
    ['cargo nextest run', 'tests'], ['./gradlew :app:test', 'tests'], ['mvn -q verify', 'tests'], ['make check', 'tests'],
    ['npx tsc --noEmit', 'types'], ['npm run typecheck', 'types'], ['pnpm check-types', 'types'], ['mypy src', 'types'], ['npm run check:types', 'types'],
    ['npx eslint .', 'lint'], ['npm run lint:fix', 'lint'], ['ruff check .', 'lint'], ['npx prettier src --check', 'lint'],
    ['npm run build', 'build'], ['cargo build --release', 'build'], ['make', 'build'], ['./mvnw package', 'build'],
    ['cd "my app" && npm test 2>&1', 'tests'], ['npm test > out.txt 2>&1', 'tests'], ['npm run lint && npm run build && npm test', 'lint+build+tests'],
    ['npm install', null], ['git commit -m "npm test"', null], ['echo npm test', null], ['npm run testimonials', null], ['cat build.log', null], ['make clean', null],
  ])('%s: %s', (command, kinds) => {
    expect(checksIn(command, 0).join('+') || null).toBe(kinds);
  });

  it.each(['npm test | tail -5', 'npm test || true', 'npm test; echo done', 'npm test &', 'npm test\necho done', 'echo $(npm test)', 'npm test && ', '`npm test`', 'cat <<X && npm test'])('says nothing when the exit code may be of something else: %s', (command) => {
    expect(checksIn(command, 0)).toEqual([]);
  });

  it('blames a failure on a check only when nothing else could have failed', () => {
    expect(checksIn('cd app && npm test', 1)).toEqual(['tests']);
    expect(checksIn('npm ci && npm test', 1)).toEqual([]);
    expect(checksIn('npm ci && npm test', 0)).toEqual(['tests']);
    for (const code of [126, 127, 130, 137, 143]) expect(checksIn('npm test', code)).toEqual([]);
  });

  it('reads a very long or hostile command at once', () => {
    const started = performance.now();
    for (const text of ['a=b '.repeat(990), 'npm run '.repeat(490), 'npx '.repeat(990), '-- '.repeat(1300), 'node '.repeat(790), 'npm test '.repeat(5000), '"\\'.repeat(1900)]) checksIn(text, 0);
    expect(performance.now() - started).toBeLessThan(200);
  });
});

describe('the outcome that the hook observed', () => {
  let sys: ReturnType<typeof tempSystem>;
  beforeEach(() => {
    sys = tempSystem();
    for (const id of [1, 2]) sys.db.run("INSERT INTO route_decisions (id, task, origin, strategy, analysis, selected, excluded, gaps, created_at) VALUES (?, 't', 'hook', 's', '{}', '[]', '[]', '[]', '2026-11-18T10:00:00Z')", id);
  });
  afterEach(() => sys.dispose());
  let clock = Date.parse('2026-11-18T10:00:00Z');
  const spool = (r: Partial<SpoolRecord>) => appendSpool(sys.home, { ts: new Date((clock += 1000)).toISOString(), host: 'claude-code', sid: 's', ...r } as SpoolRecord);
  const check = (subject: string, reason: 'passed' | 'failed', sid = 's') => spool({ ev: 'check', subject, reason, sid });
  const outcome = (id = 1) => {
    collectHostEvents(sys);
    const o = JSON.parse(sys.db.get<{ analysis: string }>('SELECT analysis FROM route_decisions WHERE id = ?', id)!.analysis).outcome;
    return o ? [o.value, o.detail, o.evidence] : null;
  };

  it('follows the last result of every kind of check', () => {
    spool({ ev: 'prompt', decision: 1 });
    expect(outcome()).toBeNull();
    check('lint', 'failed');
    check('tests', 'passed');
    expect(outcome()).toEqual(['partial', 'lint failed, tests passed', 'observed']);
    check('lint+tests', 'passed');
    expect(outcome()).toEqual(['success', 'lint passed, tests passed', 'observed']);
    check('tests', 'failed');
    expect(outcome()).toEqual(['failed', 'lint passed, tests failed', 'observed']);
  });

  it('belongs to the request before it, in the same session', () => {
    check('tests', 'failed');
    spool({ ev: 'prompt', decision: 1 });
    check('tests', 'failed', 'other');
    check('tests', 'passed');
    spool({ ev: 'prompt' });
    check('build', 'passed');
    spool({ ev: 'prompt', decision: 2 });
    check('tests', 'failed');
    expect(outcome(1)).toEqual(['success', 'tests passed, build passed', 'observed']);
    expect(outcome(2)?.[0]).toBe('failed');
  });

  it('reaches the skills that were given, and never replaces what a person recorded', () => {
    sys.db.run("INSERT INTO activations (decision_id, capability_id, host, reason, served_at) VALUES (1, 'c.x', 'claude-code', '', '2026-11-18T10:00:00Z')");
    spool({ ev: 'prompt', decision: 1 });
    check('tests', 'passed');
    collectHostEvents(sys);
    expect(sys.db.get('SELECT outcome, outcome_detail d FROM activations')).toEqual({ outcome: 'success', d: 'tests passed' });
    sys.db.run("UPDATE route_decisions SET analysis = json_set(analysis, '$.outcome', json('{\"value\":\"failed\",\"detail\":\"wrong page\",\"evidence\":\"reported\"}')) WHERE id = 1");
    check('build', 'passed');
    expect(outcome()).toEqual(['failed', 'wrong page', 'reported']);
  });

  it('is not learned from as a verdict on a skill', () => {
    spool({ ev: 'prompt', decision: 1, offered: ['c.x'] });
    check('tests', 'passed');
    collectHostEvents(sys);
    expect(sys.db.all('SELECT kind FROM signals')).toEqual([{ kind: 'offered' }]);
  });
});
