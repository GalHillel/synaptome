// Generates the table of contents that our docs build inserts at the top of each README.

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M} _-]/gu, '')
    .replace(/ /g, '-');
}

/**
 * @param {string} markdown
 * @returns {string}
 */
export function buildToc(markdown) {
  const headings = [];
  let fence = null;
  for (const line of String(markdown).split(/\r?\n/)) {
    if (fence) {
      const close = FENCE_CLOSE.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.length) fence = null;
      continue;
    }
    const open = FENCE_OPEN.exec(line);
    if (open) {
      fence = { char: open[1][0], length: open[1].length };
      continue;
    }
    const m = HEADING.exec(line);
    if (!m) continue;
    let text = (m[2] ?? '').trim();
    if (/^#+$/.test(text)) text = '';
    text = text.replace(/[ \t]+#+$/, '').trim();
    if (!text) continue;
    headings.push({ level: m[1].length, text });
  }
  if (headings.length === 0) return '';

  const minLevel = Math.min(...headings.map((h) => h.level));
  const used = new Map();
  return headings
    .map(({ level, text }) => {
      const base = slugify(text);
      const n = used.get(base) ?? 0;
      used.set(base, n + 1);
      const slug = n === 0 ? base : `${base}-${n}`;
      return `${'  '.repeat(level - minLevel)}- [${text}](#${slug})`;
    })
    .join('\n');
}
