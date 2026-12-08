# The Vantage mark, extended

`Vantage: Trades` is a sibling of Vantage, not a separate brand, so its mark
is the parent's with one colour changed.

## The family (since Vantage's new identity, 8 Dec 2026)

- a **cream** tile (`#F3EBDD`), rounded at 22.5% of its width, with a faint
  green edge so it holds on a cream page
- the mark in **phthalo green** (`#123524`)
- a **square block** at the mark's top right, in a second colour

| App | Mark | Block |
|---|---|---|
| Vantage | the stair V | burgundy `#800020` |
| Vantage: Trades | the tick V | teal `#0f7c8c` |

## Why a tick, and why teal

The tick is a V whose right arm rises past the left, towards the block: the
letter, and a line going up. The block keeps it in the family; a plain tick
read as "task done" before it read as a V.

Burgundy was not used because in the trading panel a deep red already means
"Halt all" and "Kill", and a brand colour that matches the stop button blurs
both. Teal is the colour Trades already used in the family, and it stays
distinct from the green for colour-blind readers. (Vantage's burgundy block
and green V differ by a ΔE of 1.5 under protanopia, so a red-green colour-blind
reader sees one colour there.)

## One drawing, every size

The tick and block hold down to a 20px browser tab, so there is no separate
small version. `vantage-trades-icon.svg` is kept, identical, for anything that
links to it.

## Files

Shapes, not text, so the mark renders identically everywhere. Regenerate
with:

```bash
node scripts/build-brand.mjs
```

Edit the generator, never the SVGs: they are output.
