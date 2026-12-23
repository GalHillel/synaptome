import { expect, it } from 'vitest';
import { assertMayChangeSetting } from '../src/index';

const change = (key: string, value: unknown, current: unknown) => () => assertMayChangeSetting(key, value, current, 'dashboard');

it('anyone may turn a source off or keep providers on this computer, and only the owner may undo it', () => {
  expect(change('discovery.disabledSources', ['npm', 'pypi'], ['npm'])).not.toThrow();
  expect(change('providers.privacy', 'local-only', 'any')).not.toThrow();
  for (const value of [[], ['pypi'], 'npm', null]) expect(change('discovery.disabledSources', value, ['npm']), JSON.stringify(value)).toThrow(/only the owner/);
  expect(change('providers.privacy', 'any', 'local-only')).toThrow(/only the owner/);
});
