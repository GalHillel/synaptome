import { openSystem } from '@synaptome/core';
import { serveStdio } from '../../src/index';

const sys = openSystem(process.argv[2]);
await serveStdio(sys);
sys.db.close();
