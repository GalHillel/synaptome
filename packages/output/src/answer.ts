const inShapeOf = (response: any, text: string) => (typeof response === 'string' ? text : { ...response, [typeof response.stdout === 'string' ? 'stdout' : 'output']: text });

export function answerWith(event: string, response: unknown, { more, shorter }: { more: string | null; shorter: string | null }): string | null {
  if (!more && !shorter) return null;
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event, ...(more ? { additionalContext: more } : {}), ...(shorter ? { updatedToolOutput: inShapeOf(response, shorter) } : {}) } });
}

export function textOf(response: any): string {
  if (typeof response === 'string') return response;
  const text = response?.stdout ?? response?.output ?? response?.content;
  return typeof text === 'string' && text ? text : Array.isArray(response?.filenames) ? response.filenames.join('\n') : '';
}
