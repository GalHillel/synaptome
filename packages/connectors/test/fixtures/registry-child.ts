import { openSystem } from '@synaptome/core';
import { ConnectorRegistry, scan, syncSources } from '@synaptome/discovery';
import { createMcpRegistryConnector } from '../../src/index';

const [home, base] = process.argv.slice(2);
const sys = openSystem(home);
if (!sys) throw new Error(`no home at ${home}`);
const reg = new ConnectorRegistry().register(createMcpRegistryConnector({ base, fetchImpl: globalThis.fetch as any }));
syncSources(sys, reg);
process.stdout.write('started\n');
scan(sys, reg.get('mcp-registry'), { mode: 'full', origin: 'test-child' }).then((r) => process.stdout.write(`finished ${r.status}\n`));
