import { expect, it } from 'vitest';
import { observedRecord } from '../src/hook';

const passed = (command: string, more: object = {}) => ({ session_id: 's', cwd: 'C:/work', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, tool_response: { stdout: 'secret output', stderr: '', interrupted: false, isImage: false }, ...more });
const failed = (command: string, error = 'Exit code 1\nsecret output', more: object = {}) => ({ session_id: 's', cwd: 'C:/work', hook_event_name: 'PostToolUseFailure', tool_name: 'Bash', tool_input: { command }, error, is_interrupt: false, ...more });
const seen = (p: object) => {
  const r = observedRecord(p);
  return r && [r.ev, r.subject, r.reason];
};

it('keeps which check ran and whether it passed, and nothing of the command or its output', () => {
  const record = observedRecord(passed('API_KEY=secret npm test -- --grep secret'))!;
  expect(record).toMatchObject({ sid: 's', ev: 'check', subject: 'tests', reason: 'passed' });
  expect(JSON.stringify(record)).not.toMatch(/secret|npm/);
  expect(seen(failed('npm test'))).toEqual(['check', 'tests', 'failed']);
  expect(seen({ ...passed('npm run build'), tool_name: 'PowerShell' })).toEqual(['check', 'build', 'passed']);
});

it('keeps nothing about other commands, or a check without a clear end', () => {
  expect(seen(passed('ls -la'))).toBeNull();
  expect(seen(failed('ls missing'))).toBeNull();
  expect(seen(passed('npm test', { tool_response: { interrupted: true } }))).toBeNull();
  expect(seen(passed('npm test', { tool_response: { backgroundTaskId: 'b1' } }))).toBeNull();
  expect(seen(passed('npm test', { tool_input: { command: 'npm test', run_in_background: true } }))).toBeNull();
  expect(seen(failed('npm test', 'Exit code 143\nCommand timed out after 2m 0s'))).toBeNull();
  expect(seen(failed('npm test', 'Exit code 1\nCommand timed out after 2m 0s'))).toBeNull();
  expect(seen(failed('npm test', 'could not start the shell'))).toBeNull();
  expect(seen(failed('npm test', 'Exit code 1', { is_interrupt: true }))).toBeNull();
  expect(seen({ ...passed('npm test'), tool_input: null })).toBeNull();
});

it('still keeps a skill that could not be loaded', () => {
  expect(seen({ session_id: 's', hook_event_name: 'PostToolUseFailure', tool_name: 'Skill', tool_input: { skill: 'syn-x' }, error: 'x' })).toEqual(['tool-failed', 'syn-x', undefined]);
  expect(seen({ session_id: 's', hook_event_name: 'PostToolUse', tool_name: 'Skill', tool_input: { skill: 'syn-x' } })).toBeNull();
});
