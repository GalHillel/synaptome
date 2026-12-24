const STARTS_ALONE = /^[ \t>]*(?:[-*+][ \t]|\d{1,9}[.)][ \t]|#{1,6}[ \t]|\||`{3}|~{3}|[-=*_]{3,}[ \t]*$|$)/;
const STAYS_ALONE = /^[ \t>]*(?:#{1,6}[ \t]|\||`{3}|~{3}|[-=*_]{3,}[ \t]*$|$)/;
const YAML_KEY = /^[\w"'-]+[ \t]*:(?:[ \t]|$)/;
const COMMENT_MARK = /^[ \t]*(?:#+|\/\/+|\/?\*+|--+|;+|<!--|"{3}|'{3})[ \t]*/;
const CODE_SIGN = /[(){}[\]=;<>]/;

export interface Flow {
  text: string;
  at(index: number): number;
  indexOf(position: number): number;
}

class Builder implements Flow {
  text = '';
  private readonly from: number[] = [];
  private readonly to: number[] = [];

  add(part: string, position: number) {
    if (!part) return;
    this.from.push(this.text.length);
    this.to.push(position);
    this.text += part;
  }

  addCollapsed(part: string, position: number) {
    if (!part) return;
    let done = 0;
    for (const gap of part.matchAll(/[^\S\n]{2,}/g)) {
      this.add(`${part.slice(done, gap.index)} `, position + done);
      done = gap.index + gap[0].length;
    }
    this.add(part.slice(done), position + done);
  }

  at(index: number): number {
    const part = this.last(this.from, index);
    return this.from.length ? this.to[part] + index - this.from[part] : index;
  }

  indexOf(position: number): number {
    const part = this.last(this.to, position);
    return this.from.length ? Math.min(this.from[part] + position - this.to[part], this.from[part + 1] ?? this.text.length) : position;
  }

  private last(starts: number[], value: number): number {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= value) low = middle;
      else high = middle - 1;
    }
    return low;
  }
}

export function sentenceFlow(text: string, kind: { code: boolean; joinCode: boolean }): Flow {
  const flow = new Builder();
  const lines = text.split('\n');
  let position = 0;
  let fenced: string | null = null;
  let header = !kind.code && /^\uFEFF?---[ \t]*\r?$/.test(lines[0]);
  let before: string | null = null;
  lines.forEach((raw, i) => {
    if (!raw) {
      if (i) flow.add('\n', position - 1);
      before = raw;
      position++;
      return;
    }
    const line = raw.replace(/\r$/, '');
    const [, ticks = '', info = ''] = (!kind.code && /^[ \t>]*(`{3,}|~{3,})(.*)$/.exec(line)) || [];
    const fence = !!ticks && (fenced ? ticks.startsWith(fenced) && !info.trim() : !(ticks[0] === '`' && info.includes('`')));
    const code = kind.code || (!!fenced && !fence);
    const mark = code ? (COMMENT_MARK.exec(line)?.[0].length ?? 0) : (/^[ \t]*(?:>[ \t]*)+/.exec(line)?.[0].length ?? 0);
    const joins = before !== null && (code
      ? kind.joinCode && !!line.slice(mark).trim() && !!before.trim() && (mark > 0 || !CODE_SIGN.test(before + line))
      : !STAYS_ALONE.test(before) && !STARTS_ALONE.test(line) && !(header && YAML_KEY.test(line)));
    if (i) flow.add(joins ? ' ' : '\n', position - 1);
    const skip = joins ? Math.max(mark, line.length - line.trimStart().length) : 0;
    flow.addCollapsed(line.slice(skip), position + skip);
    if (header && i > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line)) header = false;
    if (fence) fenced = fenced ? null : ticks;
    before = line;
    position += raw.length + 1;
  });
  return flow;
}

export const joinContinuations = (text: string) => text.replace(/(?:\\|(?<=[ \t])[`^])[ \t]*\r?\n/g, (m) => ' '.repeat(m.length));
