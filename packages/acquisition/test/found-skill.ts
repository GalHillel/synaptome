import { type tempSystem, upsertCapability, writeSnapshot } from '@synaptome/core';
import { auditPackage } from '@synaptome/security';
import { storeAudit } from '../src/index';

type Skipped = { path: string; reason: string }[];

export function addFoundSkill(sys: ReturnType<typeof tempSystem>, id: string, more = '', skipped: Skipped = []) {
  const [holder, name] = id.split('.') as [string, string];
  const description = 'Write clear release notes from a list of merged changes.';
  const text = `---\nname: ${name}\ndescription: ${description}\n---\n# Notes\n\nGroup the changes by their type and begin with what a person who uses the product will see. ${'Explain each point in plain words. '.repeat(12)}\n${more}`;
  const files = [{ path: 'SKILL.md', content: text, size: 1 }, { path: 'LICENSE', content: 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software', size: 1 }];
  const snap = writeSnapshot(sys, id, files);
  const candidateId = `c-${id}`;
  sys.db.run("INSERT INTO candidates (id, source_id, external_id, kind, name, description, publisher, repo, publisher_key, state, capability_id, content_hash, first_seen_at, last_seen_at) VALUES (?,'github',?,'skill',?,'',?,?,?,'registered',?,?,'x','x')", candidateId, `${holder}/skills:${name}`, name, holder, `${holder}/skills`, `github:${holder}`, id, snap.contentHash);
  upsertCapability(sys, { id, name, description, kind: 'skill', domain: 'docs', entryFile: 'SKILL.md', publisher: holder, license: { spdx: 'MIT', compatible: 'yes', evidence: 'LICENSE' }, provenance: { verified: true, method: 'fixture', url: 'https://example.test' }, security: { tier: 'A', trust: 'REVIEWED_COMMUNITY' } }, { status: 'registered', origin: 'discovered', candidateId, ...snap, body: text });
  storeAudit(sys, 'candidate', candidateId, snap.contentHash, auditPackage({ kind: 'skill', files, skipped, publisher: holder, provenanceVerified: true, settings: sys.settings() }));
  return { candidateId, contentHash: snap.contentHash };
}
