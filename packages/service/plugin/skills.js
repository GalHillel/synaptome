import { run } from './ask.js';

const LIST = /<available_skills>\n([^]*?)[ \t]*<\/available_skills>/;
const ENTRY = /[ \t]*<skill>\s*<name>([^<]*)<\/name>[^]*?<\/skill>[ \t]*\n/g;
const LEAST_SAVED = 1200;
const MOST_TRIES = 3;

const lists = new Map();

export function requested(session, text) {
  const list = lists.get(session);
  if (!list) lists.set(session, { text, tries: 0, near: null, listed: new Set() });
  else if (!list.near?.length) Object.assign(list, { text, tries: 0 });
}

async function choose(list, names) {
  list.tries++;
  const { near, whole } = await run('skill-list', { prompt: list.text, skills: names }).catch(() => ({}));
  if (!Array.isArray(near) || !Array.isArray(whole)) return;
  const kept = new Set(whole);
  Object.assign(list, { near, listed: new Set(names.filter((name) => !kept.has(name))), tries: MOST_TRIES, text: '' });
}

export async function shortened(system, session) {
  const list = lists.get(session);
  const [, before] = (list && LIST.exec(system)) ?? [];
  const entries = [...(before ?? '').matchAll(ENTRY)].map(([text, name]) => ({ text, name }));
  if (!entries.length || entries.map((entry) => entry.text).join('') !== before) return system;
  if (list.tries < MOST_TRIES) await (list.choosing ??= choose(list, entries.map((entry) => entry.name)).finally(() => { list.choosing = undefined; }));
  if (!list.near) return system;
  const whole = entries.filter((entry) => !list.listed.has(entry.name));
  const near = list.near.filter((name) => entries.some((entry) => entry.name === name));
  const others = entries.length - whole.length - near.length;
  const after = [
    ...whole.map((entry) => entry.text),
    near.length ? '  By name only' + (others ? ', the closest to the first request: ' : ': ') + near.join(', ') + '\n' : '',
    others ? '  ' + others + ' more are installed. The skill tool loads each by its name, and Synaptome names those that fit with each message.\n' : '',
  ].join('');
  return before.length - after.length < LEAST_SAVED ? system : system.replace(before, () => after);
}
