import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { checkRegister } from '../audit-check.mjs';

const SHOWN = 10;
const HELD_FOR_THE_SCREEN = 'screen-requirement';

export function buildRecord(tarball) {
  try {
    return JSON.parse(execFileSync('tar', ['-xzOf', path.basename(tarball), 'package/build-info.json'], { cwd: path.dirname(path.resolve(tarball)), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  } catch {
    return null;
  }
}

export function fullScan(record, revision, files, { entries, findings }) {
  const problems = [];
  if (!record) problems.push('the package does not say what it was built from');
  else {
    if (record.sourceDirty !== false) problems.push('the package was built from unsaved changes');
    if (!revision.commit || record.commit !== revision.commit || revision.dirty) problems.push('the scanned source is not the one the package was built from');
    if (record.missingModels?.length !== 0) problems.push('the package has no language models');
  }
  const wrong = checkRegister(files, entries, findings);
  problems.push(...wrong.slice(0, SHOWN), ...(wrong.length > SHOWN ? [`and ${wrong.length - SHOWN} more problems in the register`] : []));
  const waiting = findings.filter((f) => f.status === HELD_FOR_THE_SCREEN);
  if (waiting.length) problems.push(`${waiting.length} findings still wait for the new screen: ${waiting.map((f) => f.id).join(', ')}`);
  const functions = files.reduce((n, f) => n + f.functions.length, 0);
  return { ok: !problems.length, detail: problems.length ? problems.join('\n') : `${files.length} files, ${functions} functions, ${findings.length} findings, none open` };
}
