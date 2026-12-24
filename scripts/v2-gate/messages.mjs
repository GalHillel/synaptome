import fs from 'node:fs';
import path from 'node:path';

export const KINDS = ['new', 'resumed', 'simple', 'locked', 'missing', 'helper', 'compacted'];
const ALL_PASS = ['codex', 'opencode', 'opencode2'];
const RECORDED = ['gemini-cli', 'qwen-code', 'kimi-code', 'kilo-code', 'pi'];
const BY_HAND = ['claude-code', 'antigravity'];
const NO_HELPERS = ['pi'];
const LEAST = 200;
const STOPPED = /^the agent ended|^the model got no request/;

export function countKinds(messages) {
  const kinds = {};
  for (const { kind, ok } of messages) {
    kinds[kind] ??= [0, 0];
    kinds[kind][1]++;
    if (ok) kinds[kind][0]++;
  }
  return kinds;
}

const total = (kinds, at) => Object.values(kinds).reduce((sum, pair) => sum + pair[at], 0);

export function readRound(file) {
  const [about, ...messages] = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  return { about, messages };
}

function problemsOf(agent, folder, packageSha, rounds) {
  const file = path.join(folder, `${agent}.jsonl`);
  if (!fs.existsSync(file)) return ['no round was recorded'];
  const { about, messages } = readRound(file);
  if (about.agent !== agent || about.package !== packageSha) return ['the round belongs to another agent or package'];
  if (BY_HAND.includes(agent)) return messages.length && messages.every((m) => m.kind === 'by-hand' && m.ok) ? [] : ['the check by hand did not pass'];
  const kinds = countKinds(messages);
  const [passed, tried] = [total(kinds, 0), total(kinds, 1)];
  const wanted = KINDS.filter((kind) => kind !== 'helper' || !NO_HELPERS.includes(agent));
  const problems = [];
  if (new Set(messages.map((m) => m.id)).size !== messages.length) problems.push('a message is counted twice');
  if (tried < LEAST) problems.push(`only ${tried} messages, ${LEAST} are needed`);
  const never = wanted.filter((kind) => !kinds[kind]?.[0]);
  if (never.length) problems.push(`never worked: ${never.join(', ')}`);
  if (ALL_PASS.includes(agent) && passed !== tried) problems.push(`${passed} of ${tried} passed, all are needed`);
  const stopped = messages.filter((m) => ['locked', 'missing'].includes(m.kind) && STOPPED.test(m.why ?? '')).length;
  if (stopped) problems.push(`the agent did not go on ${stopped} times when Synaptome failed`);
  const told = rounds.findLast((r) => r.agent === agent && r.package === packageSha);
  if (JSON.stringify(told?.kinds) !== JSON.stringify(kinds)) problems.push('docs/evidence/host-messages.json does not say the same numbers');
  return problems;
}

export function everyMessage(folder, packageSha, rounds) {
  const agents = [...ALL_PASS, ...RECORDED, ...BY_HAND].map((agent) => ({ agent, problems: problemsOf(agent, folder, packageSha, rounds) }));
  return { ok: agents.every((a) => !a.problems.length), detail: agents.filter((a) => a.problems.length).map((a) => `${a.agent}: ${a.problems.join('; ')}`).join('\n') };
}
