import { expect, it } from 'vitest';
import { answerWith, textOf } from '../src/tool-answer';

const answered = (response: unknown, shorter: string | null, more: string | null = null) => JSON.parse(answerWith('PostToolUse', response, { more, shorter })!).hookSpecificOutput;

it('gives a shorter result in the shape in which the agent gave the long one', () => {
  const whole = { stdout: 'long', stderr: 'a warning', interrupted: false };
  expect(answered('long', 'short')).toEqual({ hookEventName: 'PostToolUse', updatedToolOutput: 'short' });
  expect(answered(whole, 'short').updatedToolOutput).toEqual({ ...whole, stdout: 'short' });
  expect(answered({ output: 'long', exit: 1 }, 'short').updatedToolOutput).toEqual({ output: 'short', exit: 1 });
});

it('says nothing when there is nothing to add, and leaves out what is missing', () => {
  expect(answerWith('PostToolUse', 'long', { more: null, shorter: null })).toBeNull();
  expect(answered('long', null, 'more')).toEqual({ hookEventName: 'PostToolUse', additionalContext: 'more' });
});

it('reads the text of a result in every known shape', () => {
  expect([textOf('a'), textOf({ stdout: 'b' }), textOf({ output: 'c' }), textOf({ content: 'd' }), textOf({ filenames: ['e', 'f'] })]).toEqual(['a', 'b', 'c', 'd', 'e\nf']);
  expect([textOf(undefined), textOf({ content: [{ type: 'image' }] }), textOf({ stdout: '' })]).toEqual(['', '', '']);
});
