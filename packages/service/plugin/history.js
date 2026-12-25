const CODE = /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|kts|swift|c|cc|cpp|h|hpp|cs|php|scala|lua|sh|ps1|sql|vue|svelte|css|scss|html?|dart|ex|exs|zig)$/i;
const FROM_AGENTS = new Set(['task', 'skill', 'todowrite', 'question']);
const EDGE = 300;
const DATA = { length: 3000, turns: 2 };
const SOURCE = { length: 12_000, turns: 4 };
const READ_AGAIN = { length: 1500, turns: 1 };
const TURNS_AHEAD = 6;
const CACHED = 0.1;
const WRITTEN = 1.15;
const shortened = new Map();

const placeOf = ({ tool, state }) => (tool === 'read' ? JSON.stringify([state.input?.filePath, state.input?.offset, state.input?.limit]) : null);

function limitsFor(part, readLater) {
  if (part.tool !== 'read') return DATA;
  if (readLater.has(placeOf(part))) return READ_AGAIN;
  return CODE.test(part.state.input?.filePath ?? '') ? SOURCE : DATA;
}

const isWhole = (part) =>
  part.type === 'tool' && part.state?.status === 'completed' && typeof part.state.output === 'string' && !part.state.time?.compacted && !FROM_AGENTS.has(part.tool) && !part.state.output.includes('[Synaptome');

function cut(text, tool) {
  const start = text.slice(0, EDGE).replace(/[\uD800-\uDBFF]$/, '');
  const end = text.slice(-EDGE).replace(/^[\uDC00-\uDFFF]/, '');
  const again = tool === 'read' ? 'Read that part of the file again' : 'Run the call again';
  return `${start}\n[Synaptome left out ${text.length - start.length - end.length} characters here that you saw earlier in this session. ${again} if you need them.]\n${end}`;
}

export function shortenHistory(messages) {
  const session = messages[0]?.info.sessionID;
  const before = shortened.get(session) ?? new Set();
  const readLater = new Set();
  let turns = 0;
  let cachedBehind = 0;
  for (const { info, parts } of messages.toReversed()) {
    for (const part of parts.toReversed()) {
      const text = part.type === 'tool' ? part.state?.output : part.text;
      const size = (typeof text === 'string' ? text.length : 0) + (part.type === 'tool' ? JSON.stringify(part.state?.input ?? '').length : 0);
      const isNew = turns === 0;
      if (!isWhole(part)) {
        if (!isNew) cachedBehind += size;
        continue;
      }
      const limits = limitsFor(part, readLater);
      const place = placeOf(part);
      if (place) readLater.add(place);
      const short = text.length > READ_AGAIN.length ? cut(text, part.tool) : text;
      const pays = CACHED * (text.length - short.length) * TURNS_AHEAD > WRITTEN * (cachedBehind + short.length);
      if (before.has(part.callID) || (turns >= limits.turns && text.length > limits.length && pays)) {
        before.add(part.callID);
        part.state = { ...part.state, output: short };
        if (!isNew) cachedBehind += short.length;
      } else if (!isNew) cachedBehind += size;
    }
    if (info.role === 'assistant') turns++;
  }
  shortened.set(session, before);
}
