# Visual identity: Signal path

Synaptome sits between a task and the capability that helps with it. The identity draws that gap and the signal that
crosses it, and nothing else.

## The mark

Two facing arcs and one point in the gap: a junction, not a brain. [`mark.svg`](mark.svg) for light and dark grounds,
[`mark-mono.svg`](mark-mono.svg) where only one colour is possible. Clear space: a quarter of the width. Smallest size:
16 px. The name is written "Synaptome", in Instrument Sans at weight 650.

## Colour

| Role | Light | Dark | Used for |
|---|---|---|---|
| Paper | `#f2f6f6` | `#0b1415` | the ground |
| Ink | `#0f201f` | `#e4eeed` | text |
| Petrol (accent) | `#0b5c60` | `#5fc4c0` | the current place, the main action, links, focus |
| Signal | `#dd7a1a` | `#f2a03d` | only something live: a task passing through. Drawn shapes, never text |

Status colours (ok, warning, danger, information) are chosen for each theme and always come with a glyph and a word.
Contrast is checked by a test. All values: [`packages/ui-tokens`](../packages/ui-tokens/src/index.ts).

## Type

Instrument Sans for everything read, in three weights; a monospaced face for identifiers, commands and paths. The font is
inside the package (OFL-1.1), so the interface looks the same without a network.

## Shape and layout

- Lines before boxes. A table is a table; a figure stands on the page. No cards for the sake of cards.
- One main action per screen, in petrol, at the top right.
- The path on Home (found, checked, approved, offered, loaded, helped) is the signature drawing. Its width is the real
  number at each stage.
- Motion explains a change: a signal along the path when a task is routed. It stops under `prefers-reduced-motion`.

## Terminal

The same palette, glyphs and names. The selected row has a marker as well as a colour; characters fall back to ASCII
where the terminal needs it; `auto` keeps the terminal's own background.

## Avoid

Glowing brains, circuit boards, gradients behind text, orange text, and any number that was not measured.
