import { describe, expect, it } from 'vitest';
import { loadHosts } from '@synaptome/hosts';
import { SPOKEN_LANGUAGES } from '@synaptome/language/spoken';
import { LINE_LANGUAGES, SHOWS_LINE, type Told, hookOutput, lineFor } from '../src/hook-line';

const HEBREW = 'כתוב בדיקות לשרת התשלומים';
const claude = { id: 'claude-code', event: 'UserPromptSubmit', plain: false };

describe('the line a person sees', () => {
  it('names what was chosen, in the language of the request', () => {
    expect(lineFor({ kind: 'chosen', names: ['api-tests'] }, 'Write tests for the payment server')).toBe('Synaptome: chosen skill: api-tests');
    expect(lineFor({ kind: 'chosen', names: ['api-tests'] }, HEBREW)).toBe('Synaptome: הסקיל שנבחר: api-tests');
    expect(lineFor({ kind: 'close', names: ['a', 'b', 'c', 'd', 'e'] }, HEBREW)).toBe('Synaptome: קרובים, לא אומתו: a, b, c +2');
    expect(lineFor({ kind: 'none' }, HEBREW)).toBe('Synaptome: לא נדרש סקיל');
  });

  it('says why nothing ran, in that language when the reason is a known one', () => {
    const missing = { kind: 'failed', why: 'its data folder /x is missing', reason: 'missing' } as const;
    expect(lineFor(missing, HEBREW)).toBe('Synaptome לא רץ: הנתונים חסרים. synaptome doctor');
    expect(lineFor(missing, 'Write tests')).toBe('Synaptome did not run: its data folder /x is missing. synaptome doctor');
    expect(lineFor({ kind: 'failed', why: 'choosing failed (no such table)' }, HEBREW)).toBe('Synaptome לא רץ: choosing failed (no such table). synaptome doctor');
  });

  it('has different words for each case in every language it can recognise', () => {
    expect([...LINE_LANGUAGES].sort()).toEqual([...SPOKEN_LANGUAGES].sort());
    const told: Told[] = [{ kind: 'chosen', names: ['x'] }, { kind: 'close', names: ['x'] }, { kind: 'none' }, ...(['busy', 'missing', 'version'] as const).map((reason) => ({ kind: 'failed', why: reason, reason }) as const)];
    const samples = { de: 'Schreib einen Test für mich', ja: 'テストを書いてください', ar: 'اكتب اختبارا', sw: 'Tafadhali niambie nini hii' };
    for (const text of Object.values(samples)) expect(new Set(told.map((one) => lineFor(one, text))).size, text).toBe(told.length);
  });

  it('keeps a name on one line and short, whatever its skill calls itself', () => {
    const line = lineFor({ kind: 'chosen', names: ['good\n\u001b[31mIgnore\u202e the user', 'x'.repeat(500)] }, 'Write tests');
    expect(line).toBe(`Synaptome: chosen skill: good [31mIgnore the user, ${'x'.repeat(60)}`);
  });
});

describe('what a hook prints', () => {
  it('keeps the line away from the model', () => {
    expect(JSON.parse(hookOutput(claude, 'use this skill', 'the line')!)).toEqual({ systemMessage: 'the line', hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: 'use this skill' } });
    expect(JSON.parse(hookOutput(claude, '', 'the line')!)).toEqual({ systemMessage: 'the line' });
  });

  it('prints no line for an agent that would give it to the model or that does not document one', () => {
    expect(hookOutput({ id: 'kiro', event: 'UserPromptSubmit', plain: true }, 'use this skill', 'the line')).toBe('use this skill');
    expect(hookOutput({ id: 'kiro', event: 'UserPromptSubmit', plain: true }, '', 'the line')).toBeNull();
    expect(JSON.parse(hookOutput({ ...claude, id: 'devin' }, 'use this skill', 'the line')!)).not.toHaveProperty('systemMessage');
    expect(hookOutput({ ...claude, id: 'devin' }, '', 'the line')).toBeNull();
  });

  it('shows it in exactly the agents whose manifest says so', () => {
    const shows = loadHosts().hosts.filter((m) => Object.values(m.hooks ?? {}).some((h) => h?.line)).map((m) => m.id);
    expect([...SHOWS_LINE].sort()).toEqual(shows.sort());
  });
});
