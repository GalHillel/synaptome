const MOST_TEXT = 600;
const LONGEST_LINE = 200;
const COLOUR = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
const SAYS_WHY = /\b(?:error|fail(?:ed|ure)?|assert\w*|expected|actual|received|exception|panicked|cannot|undefined|traceback)\b|\w(?:Error|Exception)\b|[✖✗×]|^E\s|^not ok|[!=]==?|^\s*[+-] /i;
const ONLY_COUNTS = /^\W*(?:tests?|suites?|pass|fail|cancelled|skipped|todo|duration_ms|failing tests:?)\b[\s:\d.]*$|^=+.*=+$|^\W*\d+ (?:passed|failed)/i;
const IN_LIBRARY = /node:internal|node_modules|site-packages|^\s*at (?:async )?(?:Test|Suite)\./;
const CHANGING = /\(?\b\d+(?:\.\d+)?\s?(?:ms|s)\b\)?/g;

export function failureIn(text: string): string {
  const lines = text.replace(COLOUR, '').split(/\r?\n/).map((line) => line.replace(CHANGING, '').trimEnd()).filter((line) => line.trim() && !IN_LIBRARY.test(line) && !ONLY_COUNTS.test(line));
  const why = [...new Set(lines.filter((line) => SAYS_WHY.test(line)).map((line) => line.trim().slice(0, LONGEST_LINE)))];
  const kept: string[] = [];
  for (const line of why.length ? why : lines.slice(-8).map((one) => one.trim().slice(0, LONGEST_LINE))) {
    if (kept.join('\n').length + line.length >= MOST_TEXT) break;
    kept.push(line);
  }
  return kept.join('\n');
}
