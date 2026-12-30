import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { type Place, placeIn, projectFiles } from './project-files';

export interface Named { text: string; sent: Record<string, string> }
export interface Part { key: string; state: string; text: string }

export const LARGEST_READ = 512 * 1024;
const MOST_IN_FOLDER = 60;
const SECRET = /(?<![A-Za-z0-9])(?:(?:sk|pk|rk|xox[a-z]|glpat|npm|hf|gh[a-z]|github_pat)[-_]|AKIA|ASIA|AIza|eyJ)[-_A-Za-z0-9.]{12,}|-----BEGIN [A-Z ]*PRIVATE KEY/;

const stateOf = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 16);
const quoted = (text: string) => text.replace(/<(?=\s*\/?\s*project-part)/gi, '&lt;');
export const part = (key: string, about: string, text: string): Part => ({ key, state: stateOf(text), text: `<project-part ${key}${about}>\n${quoted(text)}\n</project-part>` });
export const shown = (place: string) => place.replace(/[\p{C}"<>]/gu, '?');
export const fileKey = (place: string) => `file="${shown(place)}"`;

export function readable(root: string, { place, size }: Pick<Place, 'place' | 'size'>): string | null {
  if (size > LARGEST_READ) return null;
  const bytes = fs.readFileSync(path.join(root, place));
  const text = bytes.toString('utf8').replace(/^\ufeff/, '').replaceAll('\r\n', '\n').replace(/\n+$/, '');
  return bytes.includes(0) || text.includes('\ufffd') || SECRET.test(text) ? null : text;
}

export const wholeProject = (): Place => ({ place: '', isFolder: true, size: 0, rules: [] });

export function filesPart(root: string, folder: string, most = MOST_IN_FOLDER): { files: string[]; all: boolean; list: Part } | null {
  const found = folder ? placeIn(root, folder) : wholeProject();
  if (!found?.isFolder) return null;
  const { files, all } = projectFiles(root, most, found);
  if (!files.length) return null;
  return { files, all, list: part(`folder="${shown(folder) || '.'}"`, all ? ` files="${files.length}"` : ` shown="the first ${most} files"`, files.map(shown).join('\n')) };
}
