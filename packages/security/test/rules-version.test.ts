import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { AUDIT_RULES } from '@synaptome/core';

it('names the audit rules by their content, so stored audits made with older rules are recognised', () => {
  const dir = path.resolve(import.meta.dirname, '..', 'src');
  const hash = crypto.createHash('sha256');
  for (const name of fs.readdirSync(dir).sort()) hash.update(`${name}\n${fs.readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n')}\n`);
  expect(AUDIT_RULES, 'the audit rules changed: put this value into packages/core/src/audit-rules.ts').toBe(hash.digest('hex').slice(0, 12));
});
