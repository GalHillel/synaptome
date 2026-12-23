import { describe, expect, it } from 'vitest';
import { maskSecrets } from '@synaptome/host-doctor';
import { hasSecret } from '../../../scripts/proof/private-data';
import { privateData } from '../../../scripts/proof/recorder';

const filler = (n: number) => 'a1B2c3D4e5F6g7H8'.repeat(12).slice(0, n);
const key = (...parts: string[]) => parts.join('');
const KEYS: Record<string, string> = {
  'a GitHub token': key('gh', 'p_', filler(36)),
  'a GitHub app token': key('gh', 's_', filler(36)),
  'a GitHub refresh token': key('gh', 'r_', filler(36)),
  'a fine-grained GitHub token': key('github', '_pat_', filler(22), '_', filler(59)),
  'an AWS key': key('AK', 'IA', 'ABCDEFGH23456777'),
  'a temporary AWS key': key('AS', 'IA', 'ABCDEFGH23456777'),
  'a Slack token': key('xo', 'xb-', '123456789012-', filler(24)),
  'a Slack app token': key('xo', 'xe-', '1-', filler(24)),
  'an npm token': key('np', 'm_', filler(36)),
  'an OpenAI key': key('sk', '-', filler(48)),
  'an OpenAI project key': key('sk', '-proj-', filler(20), '_', filler(30), '-', filler(20)),
  'an Anthropic key': key('sk', '-ant-api03-', filler(93)),
  'a Stripe key': key('sk', '_live_', filler(24)),
  'a restricted Stripe key': key('rk', '_test_', filler(24)),
  'a Google key': key('AI', 'za', filler(35)),
  'a GitLab token': key('gl', 'pat-', filler(20)),
  'a Hugging Face token': key('hf', '_', filler(34)),
  'a signed token': key('eyJ', filler(17), '.eyJ', filler(24), '.', filler(43)),
};

describe('keys and passwords', () => {
  it.each(Object.entries(KEYS))('%s stops a request and is hidden in a report', (_, value) => {
    expect(hasSecret(`x ${value} y`)).toBe(true);
    expect(privateData(JSON.stringify({ text: `run ${value}` }), [])).toBe('a key');
    expect(maskSecrets(`serve ${value} now`)).not.toContain(value.slice(-12));
  });

  it('a private key and a password in an address stop a request', () => {
    expect(hasSecret(key('-----BEGIN ', 'OPENSSH PRIVATE', ' KEY-----'))).toBe(true);
    expect(hasSecret(`postgres://${key('admin', ':', filler(16))}@db.example.com/app`)).toBe(true);
  });

  it.each([
    'commit 9f2c1e7ab04d5c6e8f1029384756aabbccddeeff',
    `"integrity": "sha512-${filler(86)}=="`,
    'export API_KEY=your-api-key-here',
    'http://username:password@proxy.example.com:8080',
    'postgres://postgres:postgres@localhost/test',
    'https://user:${PASSWORD}@host/',
    'token: ${{ secrets.TOKEN }}',
    'const risk_test_results = task_live_status;',
    'sk-learn and a mask-image-with-a-long-name-in-the-style-sheet',
  ])('harmless text passes: %s', (text) => {
    expect(hasSecret(text)).toBe(false);
  });
});
