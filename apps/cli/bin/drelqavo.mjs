#!/usr/bin/env node
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.stderr.write('synaptome: the "drelqavo" command is deprecated; use "synaptome"\n');
const here = path.dirname(fileURLToPath(import.meta.url));
await import(pathToFileURL(path.join(here, 'synaptome.mjs')).href);
