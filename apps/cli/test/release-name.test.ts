import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { mayBeNamed } from '../../../scripts/release-name';

const root = path.resolve('.');
const given = { RELEASE_CANDIDATE: 'candidate.tgz', RELEASE_EVIDENCE: 'evidence' };

describe('the name of a release', () => {
  it.each(['1.0.0', '1.9.3', '2.0.0-rc.1', '2.1.0-rc.12'])('%s is built without the gate', (version) => {
    const passes = vi.fn(() => false);
    expect(() => mayBeNamed(version, root, {}, passes)).not.toThrow();
    expect(passes).not.toHaveBeenCalled();
  });

  it.each(['2.0.0', '2.0.1', '3.0.0', '10.0.0'])('%s is refused without a candidate and its evidence', (version) => {
    const passes = vi.fn(() => true);
    for (const env of [{}, { ...given, RELEASE_EVIDENCE: '' }, { ...given, RELEASE_CANDIDATE: undefined }])
      expect(() => mayBeNamed(version, root, env, passes)).toThrow(`${version} needs a candidate that passed every gate`);
    expect(passes).not.toHaveBeenCalled();
  });

  it('is given only when the gate passes for that candidate', () => {
    const passes = vi.fn(() => true);
    mayBeNamed('2.0.0', root, given, passes);
    expect(passes).toHaveBeenCalledWith(root, 'candidate.tgz', 'evidence');
    expect(() => mayBeNamed('2.0.0', root, given, () => false)).toThrow('no package may be called 2.0.0');
  });

  it('asks the real gate, which does not pass for a file that is not a tested package', () => {
    expect(() => mayBeNamed('2.0.0', root, { RELEASE_CANDIDATE: path.join(root, 'package.json'), RELEASE_EVIDENCE: path.join(root, 'docs') })).toThrow('did not pass every gate');
  });
});
