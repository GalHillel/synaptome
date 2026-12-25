const PLACE = /[\w)\]-]\.[a-z]\w{0,9}(?::\d+|\(\d+[,)]|", line \d+)/i;
const CODE = /\b(?:[A-Z]{1,5}\d{3,5}|E[A-Z]{4,})\b/;
const SIGNAL = /\b(?:errors?|fail(?:ed|ures?|s)?|fatal|panic(?:ked)?|exception|warn(?:ing)?|killed|denied|refused|expected|actual|assert\w*)\b|(?:Error|Exception|Warning)\b|^\s*(?:[✖✗×⨯]|E  )/i;
const PASSED = /^\s*(?:[✓✔√]|ok\s+(?:\d+\b|\S+\s+[\d.(])|PASS\b)|\bPASSED\b|\.\.\. ok$/;
const FRAME = /^\s*(?:at |File ").*(?:[:"]\s*(?:line )?\d+|\(.*\))/;
const LIBRARY = /node:|node_modules|site-packages|\b(?:java|jdk|sun|kotlin|scala)\.[\w.]+\/|lib[\\/]python|\/rustc\//;

export const isPlace = (line: string): boolean => PLACE.test(line);
export const isSignal = (line: string): boolean => !PASSED.test(line) && (PLACE.test(line) || CODE.test(line) || SIGNAL.test(line));

export function shapeOf(line: string): string {
  if (PASSED.test(line)) return 'passed';
  return line.trim().replace(/\bhttps?:\/\/\S+/g, '#').replace(/(?:^|(?<=[\s'"(=\[]))[\w.@~-]*(?:[\\/:][\w.@~-]+)+/g, '#').replace(/[0-9a-f]{7,}\b|\d+/gi, '#').replace(/(?:#[.,:/-]?)+/g, '#');
}

export function plain(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007]*\u0007/g, '').replaceAll('\r\n', '\n').replace(/[^\n]*\r(?=[^\n])/g, (drawn) => drawn.split('\r').filter(isSignal).map((line) => `${line}\n`).join(''));
}

export function sameLines(lines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length;) {
    let end = i + 1;
    while (end < lines.length && lines[end] === lines[i]) end++;
    out.push(lines[i]);
    if (end - i > 2 && lines[i].trim()) out.push(`[the line above ${end - i} times]`);
    else for (let n = i + 1; n < end; n++) out.push(lines[n]);
    i = end;
  }
  return out;
}

export function ownFrames(lines: string[]): string[] {
  const out: string[] = [];
  let left: string[] = [];
  const flush = () => { out.push(...(left.length > 1 ? [`    [${left.length} more frames of libraries]`] : left)); left = []; };
  lines.forEach((line, i) => {
    const first = !FRAME.test(lines[i - 1] ?? '');
    if (FRAME.test(line) && LIBRARY.test(line) && !first) left.push(line);
    else { flush(); out.push(line); }
  });
  flush();
  return out;
}
