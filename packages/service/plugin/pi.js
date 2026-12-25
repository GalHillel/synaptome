import { ask } from './ask.js';

export default function synaptome(pi) {
  async function add(text, ctx) {
    if (!text.trim()) return undefined;
    const { context, line } = await ask(text, ctx.sessionManager.getSessionId(), ctx.cwd);
    if (line && ctx.hasUI) ctx.ui.setStatus('synaptome', line);
    else if (line) process.stderr.write(line + '\n');
    return context ? { customType: 'synaptome', content: context, display: false } : undefined;
  }
  pi.on('before_agent_start', async ({ messageType, prompt }, ctx) => {
    const message = messageType === 'custom' ? undefined : await add(prompt, ctx);
    return message && { message };
  });
  pi.on('input', async ({ text, source, streamingBehavior }, ctx) => {
    if (!streamingBehavior || source === 'extension') return;
    const message = await add(text, ctx);
    if (message) pi.sendMessage(message, { deliverAs: streamingBehavior });
  });
}
