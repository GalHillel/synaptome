import { buildAdapterRegistry } from '@synaptome/adapters';
import { openSystem } from '@synaptome/core';
import { ConnectorRegistry } from '@synaptome/discovery';
import { install } from '../../src/index';
import { waitForStart } from './start-together';

const [home, claudeRoot, capabilityId, startFile] = process.argv.slice(2);
const sys = openSystem(home);
const deps = { connectors: new ConnectorRegistry(), adapters: buildAdapterRegistry({ claudeRoot }) };
waitForStart(startFile);
try {
  const r = install(sys, deps, capabilityId, { host: 'claude-code', scope: 'sandbox', by: 'worker' });
  process.stdout.write(JSON.stringify({ ok: true, id: r.id }));
} catch (e: any) {
  process.stdout.write(JSON.stringify({ ok: false, code: e.code ?? null, message: e.message }));
} finally {
  sys.close();
}
