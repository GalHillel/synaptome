import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentsIn, shortInstructions } from '../plugin/instructions.js';

const OWN = `You are OpenCode, a helper for people who write programs.

You are a warm and thoughtful colleague. You think about the nuances of every line.

## Changes
- The best changes are small.
- You should go ahead and make the change. It is a pleasure to work together.
- Never undo what the user did.
- You may meet changes that you did not make. If they are in your way, ask.
- People differ. These people like tea. In these cases you must wait.
- Some repositories are large. Otherwise, go on with the task.`;
const REST = `
You are powered by the model named small-1. The exact model ID is local/small-1
<env>
  Working directory: /work
</env>
Instructions from: /work/AGENTS.md
The best changes are small. People like tea.`;

beforeEach(() => vi.stubEnv('SYNAPTOME_INSTRUCTIONS', 'short'));
afterEach(() => {
  vi.unstubAllEnvs();
  agentsIn({});
});

describe('the instructions that the agent itself brings', () => {
  it('lose talk about character, and keep every sentence that says what to do together with the one it points back to', () => {
    expect(shortInstructions(OWN + REST)).toBe(`You are OpenCode, a helper for people who write programs.
## Changes
- You should go ahead and make the change.
- Never undo what the user did.
- You may meet changes that you did not make. If they are in your way, ask.
- People differ. These people like tea. In these cases you must wait.
- Some repositories are large. Otherwise, go on with the task.${REST}`);
  });

  it('are the same text on every turn', () => {
    expect(shortInstructions(OWN + REST)).toBe(shortInstructions(OWN + REST));
  });

  it.each([
    ['nothing asks for it', OWN + REST, undefined, ''],
    ['the end of the own part is not found', OWN, undefined, 'short'],
    ['another author wrote them', OWN.replace('OpenCode', 'Mira') + REST, undefined, 'short'],
    ['the user gave the agent this text', OWN + REST, { agent: { build: { prompt: `${OWN}\n` }, plan: { model: 'x' }, off: null } }, 'short'],
  ])('stay whole when %s', (_, text, config, asked) => {
    vi.stubEnv('SYNAPTOME_INSTRUCTIONS', asked);
    agentsIn(config);
    expect(shortInstructions(text)).toBe(text);
  });
});
