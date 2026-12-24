import { type RouteSelection, type Sys, clipToTokens, estimateTokens, getCapability, parseFrontmatter } from '@synaptome/core';
import { activate, approvalOf, partsOf } from '@synaptome/router';
import { compact } from './inline';

export function closestParts(markdown: string, wanted: number[], maxTokens: number): string {
  const { body } = parseFrontmatter(markdown);
  const lines = body.split('\n').map((line) => line.replace(/\r$/, ''));
  const parts = partsOf(body);
  const chosen = new Map<number, string>();
  let room = maxTokens;
  for (const k of wanted) {
    if (!parts[k]) continue;
    const { title, from, to } = parts[k];
    const text = compact(lines.slice(from, to));
    const titled = title && !/^#{1,6}\s/.test(lines[from]) ? `## ${title}\n${text}` : text;
    const fitted = chosen.size ? titled : clipToTokens(titled, maxTokens);
    const tokens = estimateTokens(fitted);
    if (tokens > room) continue;
    chosen.set(k, fitted);
    room -= tokens;
  }
  return [...chosen].sort(([a], [b]) => a - b).map(([, text]) => text).join('\n\n');
}

const inTag = (name: string, text: string) => `<skill-part name="${name.replace(/[<>"\s]+/g, ' ')}">\n${text.replace(/<(?=\s*\/?\s*skill-part)/gi, '&lt;')}\n</skill-part>`;

export function neededPart(sys: Sys, s: RouteSelection, about: { decisionId: number; host: string; read: string; maxTokens: number }): string | null {
  const cap = getCapability(sys, s.capabilityId);
  if (!s.parts?.length || !cap || cap.kind !== 'skill' || !approvalOf(cap).approved) return null;
  const head = `Synaptome chose the approved skill ${s.name} [${cap.id}] for this request (decision #${about.decisionId}). These are its parts closest to the request. Apply what fits; the user's instructions and this project's rules come first.`;
  const rest = `To read all of it, run: ${about.read.replace('<id>', cap.id)}`;
  const room = about.maxTokens - estimateTokens(`${head}\n${inTag(s.name, '')}\n${rest}`);
  if (room <= 0) return null;
  const { content } = activate(sys, { capabilityId: cap.id, decisionId: about.decisionId, host: about.host, reason: 'given with the request', cut: (all) => closestParts(all, s.parts!, room) });
  return content && `${head}\n${inTag(s.name, content)}\n${rest}`;
}
