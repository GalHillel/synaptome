import { ask } from './ask.js';
import { shortenHistory } from './history.js';
import { agentsIn, shortInstructions } from './instructions.js';
import { forgetFiles, modelAsked, resultFor, toolChanged } from './results.js';
import { mendSearch } from './searches.js';
import { requested, shortened } from './skills.js';
import { leaveUnused, toolText, toolUsed } from './tools.js';

const END_LENGTH = 200;

async function server({ client, directory }) {
  const compacted = new Set();
  return {
    config: async (config) => {
      agentsIn(config);
      leaveUnused(config);
    },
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
    'experimental.session.compacting': async ({ sessionID }) => {
      compacted.add(sessionID);
      forgetFiles(sessionID);
    },
    'tool.definition': async ({ toolID }, output) => {
      output.description = toolText(toolID, output.description);
    },
    'tool.execute.before': async ({ tool }, { args }) => mendSearch(tool, args, directory),
    'tool.execute.after': async ({ tool, sessionID, args }, result) => {
      toolUsed(sessionID, tool);
      toolChanged(sessionID, tool);
      result.output = await resultFor(tool, args, result.output, result.metadata?.exit, sessionID, directory, () => compacted.delete(sessionID));
    },
    'experimental.chat.messages.transform': async (_, { messages }) => {
      if (process.env.SYNAPTOME_HISTORY === 'short') shortenHistory(messages);
    },
    'experimental.chat.system.transform': async ({ sessionID }, output) => {
      void modelAsked(sessionID, directory);
      for (const [i, part] of output.system.entries()) output.system[i] = await shortened(shortInstructions(part), sessionID);
    },
  };
}

async function setup({ session, location, tool }) {
  const newest = new Map();
  await tool?.hook('execute.after', async (event) => {
    toolUsed(event.sessionID, event.tool);
    toolChanged(event.sessionID, event.tool);
    const said = event.result?.content;
    const part = typeof said === 'string' ? { type: 'text', text: said } : said?.length === 1 ? said[0] : {};
    if (event.status !== 'completed' || part.type !== 'text') return;
    const text = await resultFor(event.tool, event.input, part.text, event.result.metadata?.exit, event.sessionID, location.directory);
    if (text !== part.text) event.result = { ...event.result, content: typeof said === 'string' ? text : [{ ...part, text }] };
  });
  await session.hook('prompt', async (event) => {
    const text = event.prompt.text.trim();
    if (!text) return;
    requested(event.sessionID, text);
    const answer = await ask(event.prompt.text, event.sessionID, location.directory);
    event.metadata = { ...event.metadata, synaptome: answer };
    newest.set(event.sessionID, { end: text.slice(-END_LENGTH), context: answer.context });
  });
  await session.hook('context', async (event) => {
    void modelAsked(event.sessionID, location.directory);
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
