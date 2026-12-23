import os from 'node:os';
import path from 'node:path';

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])$/;
const real = globalThis.fetch;

globalThis.fetch = async (input, init) => {
  const { protocol, hostname, host } = new URL(input instanceof Request ? input.url : input);
  if (/^https?:$/.test(protocol) && !LOOPBACK.test(hostname)) throw new TypeError(`a test must not use the network: ${host}`);
  return real(input, init);
};

delete process.env.GITHUB_TOKEN;
delete process.env.GH_TOKEN;
process.env.GH_CONFIG_DIR = path.join(os.tmpdir(), 'synaptome-test-no-gh-account');
