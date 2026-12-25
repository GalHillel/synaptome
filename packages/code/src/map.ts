import fs from 'node:fs';
import path from 'node:path';
import { MOST_IN_FOLDER, type Part, part, shown, wholeProject } from './parts';
import { isProjectFolder, projectFiles } from './project-files';

const MOST_WALKED = 1000;
const LONGEST = 2000;

function sizeOf(file: string): string {
  const { size } = fs.lstatSync(file);
  return size < 1024 ? `${size} B` : `${Math.round(size / 1024)} KB`;
}

function rowsOfFiles(root: string, folders: Map<string, string[]>): string[] {
  return [...folders].map(([folder, files]) => `${shown(folder) || '.'}: ${files.map((file) => `${shown(path.posix.basename(file))} (${sizeOf(path.join(root, file))})`).join(', ')}`);
}

const rowsOfFolders = (folders: Map<string, string[]>) => [...folders].map(([folder, files]) => `${shown(folder) || '.'}: ${files.length} ${files.length === 1 ? 'file' : 'files'}`);

export function projectMap(root: string): { files: string[]; part: Part } | null {
  if (!isProjectFolder(root)) return null;
  const { files, all } = projectFiles(root, MOST_WALKED, wholeProject());
  if (!files.length) return null;
  const folders = Map.groupBy(files, (file) => (file.includes('/') ? path.posix.dirname(file) : ''));
  const isSmall = all && files.length <= MOST_IN_FOLDER;
  const rows = isSmall ? rowsOfFiles(root, folders) : rowsOfFolders(folders);
  const kept = rows.filter((_, i) => rows.slice(0, i + 1).join('\n').length <= LONGEST);
  const left = rows.length - kept.length;
  if (left) kept.push(`${left} more folders are not listed`);
  return { files, part: part('map="this project"', all ? ` files="${files.length}"` : ` files="more than ${MOST_WALKED}"`, kept.join('\n')) };
}
