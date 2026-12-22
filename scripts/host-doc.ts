/** Writes the compatibility matrix into docs/HOSTS.md from the recorded evidence. `npx tsx scripts/host-doc.ts` */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hostMatrix, loadHosts, matrixMarkdown } from '@synaptome/hosts';

export const block = () => `<!-- matrix:start -->\n${matrixMarkdown(hostMatrix(loadHosts().hosts, loadHosts().evidence)).trim()}\n<!-- matrix:end -->`;
export const docFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs', 'HOSTS.md');
export const withMatrix = (text: string) => text.replace(/<!-- matrix:start -->[\s\S]*<!-- matrix:end -->/, () => block());

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) fs.writeFileSync(docFile, withMatrix(fs.readFileSync(docFile, 'utf8').replace(/\r\n/g, '\n')));
