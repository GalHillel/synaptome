import { ask } from './ask.js';

let folder;

export default {
  name: 'synaptome',
  manifest: { capabilities: ['hooks'] },
  setup(_, ctx) {
    folder = ctx.cwd;
  },
  hooks: {
    async beforeRun({ snapshot }) {
      const asked = snapshot.messages.findLast((message) => message.role === 'user');
      const text = [asked?.content ?? []].flat().map((part) => part.text ?? (typeof part === 'string' ? part : '')).join('\n').replace(/<\/?user_input[^>]*>/g, '').trim();
      if (!text) return undefined;
      const { context, line } = await ask(text, snapshot.conversationId, folder);
      return context || line ? { appendContext: context || line } : undefined;
    },
  },
};
