/**
 * Synaptome design tokens: the single source for the Web Command Center (as CSS custom properties) and the Terminal
 * Workbench (as its colour palette). "Signal path": cool paper and deep petrol, with one warm colour kept for a live signal.
 */

export type ThemeName = 'light' | 'dark';

export interface Palette {
  paper: string;
  surface: string;
  sunken: string;
  raised: string;
  ink: string;
  ink2: string;
  ink3: string;
  rule: string;
  ruleStrong: string;
  accent: string;
  accentInk: string;
  accentWash: string;
  /** The live signal: drawn shapes only, never text. */
  signal: string;
  ok: string;
  warn: string;
  danger: string;
  info: string;
  okWash: string;
  warnWash: string;
  dangerWash: string;
  select: string;
  focus: string;
  shadow: string;
}

export const PALETTES: Record<ThemeName, Palette> = {
  light: {
    paper: '#f2f6f6', surface: '#fafcfc', sunken: '#e6eded', raised: '#ffffff',
    ink: '#0f201f', ink2: '#405352', ink3: '#4f6361',
    rule: '#d3dedd', ruleStrong: '#a3b5b3',
    accent: '#0b5c60', accentInk: '#08494c', accentWash: '#d5eae9', signal: '#dd7a1a',
    ok: '#28643a', warn: '#784e00', danger: '#a02c21', info: '#295683',
    okWash: '#dcefe1', warnWash: '#f8ead0', dangerWash: '#f9e0dc',
    select: '#d7e8e7', focus: '#0b5c60',
    shadow: '0 1px 2px rgba(10,40,40,.06), 0 12px 32px rgba(10,40,40,.12)',
  },
  dark: {
    paper: '#0b1415', surface: '#101b1c', sunken: '#081011', raised: '#172526',
    ink: '#e4eeed', ink2: '#a9bdbb', ink3: '#8fa5a3',
    rule: '#1f3031', ruleStrong: '#38504f',
    accent: '#5fc4c0', accentInk: '#83d8d4', accentWash: '#11302f', signal: '#f2a03d',
    ok: '#80cc95', warn: '#e6b658', danger: '#f29184', info: '#91bee8',
    okWash: '#12291a', warnWash: '#2c220d', dangerWash: '#331815',
    select: '#193536', focus: '#5fc4c0',
    shadow: '0 1px 2px rgba(0,0,0,.4), 0 14px 36px rgba(0,0,0,.5)',
  },
};

export const SPACE = { s1: 4, s2: 8, s3: 12, s4: 16, s5: 24, s6: 32, s7: 48 };
export const TYPE = { xs: 11, sm: 12, base: 14, md: 15, lg: 17, xl: 21, '2xl': 30 };
export const FONTS = {
  display: '"Instrument Sans Variable", "Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif',
  ui: '"Instrument Sans Variable", "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif',
  mono: '"Cascadia Code", "Cascadia Mono", Consolas, ui-monospace, "SF Mono", Menlo, monospace',
};

/** paper -> --paper, ink2 -> --ink-2, ruleStrong -> --rule-strong, accentInk -> --accent-ink */
export const cssName = (k: string) => `--${k.replace(/([a-z])([A-Z0-9])/g, '$1-$2').toLowerCase()}`;
const varsOf = (p: Palette) => Object.entries(p).map(([k, v]) => `${cssName(k)}: ${v};`).join(' ');

/** CSS custom properties for both themes: explicit choice via data-theme, otherwise the system preference. */
export function tokensCss(): string {
  return [
    `:root { --font-display: ${FONTS.display}; --font-ui: ${FONTS.ui}; --font-mono: ${FONTS.mono}; ${Object.entries(SPACE).map(([k, v]) => `--${k}: ${v}px;`).join(' ')} ${Object.entries(TYPE).map(([k, v]) => `--t-${k}: ${v}px;`).join(' ')} --radius: 7px; --row: 36px; --ease: cubic-bezier(.2,.7,.2,1); }`,
    `:root, :root[data-theme="light"] { ${varsOf(PALETTES.light)} }`,
    `:root[data-theme="dark"] { ${varsOf(PALETTES.dark)} }`,
    `@media (prefers-color-scheme: dark) { :root:not([data-theme]) { ${varsOf(PALETTES.dark)} } }`,
  ].join('\n');
}

/** The terminal palette is a projection of the same tokens. */
export function terminalPalette(theme: ThemeName) {
  const p = PALETTES[theme];
  return { bg: p.paper, fg: p.ink, mid: p.ink2, dim: p.ink3, accent: p.accent, ok: p.ok, warn: p.warn, danger: p.danger, sel: p.select, rule: p.ruleStrong };
}

/* ---------- contrast (WCAG 2.x) ---------- */

function luminance(hex: string): number {
  const n = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a: string, b: string): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** Every text colour on every background it is drawn on, against the WCAG AA minimum for normal text (4.5:1). */
export function contrastReport(theme: ThemeName) {
  const p = PALETTES[theme];
  const texts: (keyof Palette)[] = ['ink', 'ink2', 'ink3', 'accent', 'accentInk', 'ok', 'warn', 'danger', 'info'];
  const grounds: (keyof Palette)[] = ['paper', 'surface', 'sunken', 'raised', 'select'];
  return texts.flatMap((t) => grounds.map((g) => ({ text: t, ground: g, ratio: Number(contrast(p[t], p[g]).toFixed(2)), pass: contrast(p[t], p[g]) >= 4.5 })));
}
