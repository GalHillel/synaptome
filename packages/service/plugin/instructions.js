import { shortText } from './tools.js';

const OWN = /^You are (?:opencode|kilo)\b/i;
const END = '\nYou are powered by the model named ';

let written = [];

export function agentsIn(config) {
  written = Object.values(config?.agent ?? {}).map((agent) => agent?.prompt?.trim?.()).filter(Boolean);
}

export function shortInstructions(system) {
  const end = system.indexOf(END);
  if (process.env.SYNAPTOME_INSTRUCTIONS !== 'short' || end < 0 || !OWN.test(system) || written.some((prompt) => system.startsWith(prompt))) return system;
  return shortText(system.slice(0, end), false, true) + system.slice(end);
}
