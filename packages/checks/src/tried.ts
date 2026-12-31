import fs from 'node:fs';
import path from 'node:path';
import { knownCheck } from './command';

const CAN_RUN = /(?<!\.d)\.(?:[cm]?[jt]s|py|rb|php|sh|go|pl|lua)$/i;
const SETTINGS = /\.config\.[cm]?[jt]s$/i;
const RUN_IT = '[Synaptome] Nothing has run this code yet. Before you finish, run it once on an example from the request and compare what it does with what was asked.';

const isInside = (project: string, file: string) => {
  const from = path.relative(project, file);
  return !from.startsWith('..') && !path.isAbsolute(from);
};

export function notRunYet(project: string, files: string[]): string | null {
  const isNew = files.map((name) => path.resolve(project, name)).some((file) => CAN_RUN.test(file) && !SETTINGS.test(file) && isInside(project, file) && fs.existsSync(file));
  return isNew && !knownCheck(project) ? RUN_IT : null;
}
