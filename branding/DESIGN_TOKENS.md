# Design tokens

One source for the web interface and the terminal: [`packages/ui-tokens/src/index.ts`](../packages/ui-tokens/src/index.ts).
It holds the two palettes, spacing (4, 8, 12, 16, 24, 32, 48), type sizes (11, 12, 14, 15, 17, 21, 30) and the font
stacks. The web build turns them into CSS custom properties (`ruleStrong` becomes `--rule-strong`); the terminal
reads the same palette as colours.

`npx vitest run packages/ui-tokens` fails when a text and ground pair falls below WCAG AA in either theme. Do not write a
colour value in a component: add a token, or use one that exists.
