import { ask } from './ask.js';
import { requested, shortened } from './skills.js';
import { toolText, toolUsed } from './tools.js';

const END_LENGTH = 200;

async function server({ client, directory }) {
  const compacted = new Set();
  return {
    'chat.message': async ({ sessionID }, { message, parts }) => {
      const text = parts.filter((part) => part.type === 'text' && !part.synthetic).map((part) => part.text).join('\n');
      if (!text.trim()) return;
      requested(sessionID, text);
      const { context, line } = await ask(text, sessionID, directory, compacted.delete(sessionID));
      if (context) parts.push({ id: parts.at(-1).id + 's', sessionID, messageID: message.id, type: 'text', text: context, synthetic: true });
      if (!line) return;
      if (process.argv.includes('run')) process.stderr.write(line + '\n');
      else client.tui.showToast({ body: { message: line, variant: 'info', duration: 5000 } }).catch(() => {});
    },
    'experimental.session.compacting': async ({ sessionID }) => { compacted.add(sessionID); },
    'tool.definition': async ({ toolID }, output) => {
      output.description = toolText(toolID, output.description);
    },
    'tool.execute.after': async ({ tool, sessionID }) => toolUsed(sessionID, tool),
    'experimental.chat.system.transform': async ({ sessionID }, output) => {
      for (const [i, part] of output.system.entries()) output.system[i] = await shortened(part, sessionID);
    },
  };
}

async function setup({ session, location, tool }) {
  const newest = new Map();
  await tool?.hook('execute.after', (event) => toolUsed(event.sessionID, event.tool));
  await session.hook('prompt', async (event) => {
    const text = event.prompt.text.trim();
    if (!text) return;
    requested(event.sessionID, text);
    const answer = await ask(event.prompt.text, event.sessionID, location.directory);
    event.metadata = { ...event.metadata, synaptome: answer };
    newest.set(event.sessionID, { end: text.slice(-END_LENGTH), context: answer.context });
  });
  await session.hook('context', async (event) => {
    for (const part of event.system ?? []) if (typeof part.text === 'string') part.text = await shortened(part.text, event.sessionID);
    for (const [name, info] of Object.entries(event.tools ?? {})) info.description = toolText(name, info.description);
    const add = (message, context) => { message.content = [...message.content, { type: 'text', text: '\n\n' + context }]; };
    const asked = event.messages.filter((message) => message.role === 'user');
    for (const message of asked) if (message.metadata?.synaptome?.context) add(message, message.metadata.synaptome.context);
    const { end, context } = newest.get(event.sessionID) ?? {};
    if (!context || asked.some((message) => message.metadata?.synaptome?.context === context)) return;
    const summary = asked.findLast((message) => message.content.some((part) => part.type === 'text' && part.text.includes(end)));
    if (summary) add(summary, context);
  });
}

export default { id: 'synaptome', server, setup };
