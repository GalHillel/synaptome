import { terminalPalette } from '@synaptome/ui-tokens';
import type { Tone } from './kit';

/* ---------- themes: restrained paper/graphite, never neon ---------- */

export type Palette = Record<Tone, string> & { bg?: string; sel: string; rule: string };
export const THEMES: Record<string, Palette> = {
  dark: terminalPalette('dark'),
  light: terminalPalette('light'),
  // "auto" keeps the terminal's own background, so its colours are mid-tones that read on dark and light alike. A
  // terminal without true colour gets the nearest of its own.
  auto: { fg: '', mid: '#6f8381', dim: '#6f8381', accent: '#2f9c98', ok: '#3f9a63', warn: '#c07f1e', danger: '#d4574c', sel: '', rule: '#6f8381' },
};
export const NO_COLOR = !!process.env.NO_COLOR;
