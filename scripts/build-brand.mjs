#!/usr/bin/env node
/**
 * Generate the Vantage: Trades marks.
 *
 * The family, since Vantage's new identity (8 Dec 2026): a cream tile, a mark
 * in phthalo green, and a square block at its top right in a second colour.
 * Vantage's mark is the stair V with a burgundy block. A sibling keeps the
 * tile, the green and the block, and changes the block's colour, so they read
 * as one family side by side on a home screen.
 *
 * Trades draws its V as a tick: a short left arm and a long right arm rising
 * towards the block, which is teal. Burgundy was not used because in the
 * trading panel a deep red already means "Halt all" and "Kill". Teal is the
 * colour Trades already used for its family mark, and the tick and block stay
 * apart for colour-blind readers (Vantage's burgundy and green do not).
 *
 * Drawn as shapes rather than text, so it renders the same everywhere. The
 * same artwork serves every size: at 20px the tick and block still read.
 *
 * Edit this, never the SVGs; they are output.
 */

import { writeFileSync, mkdirSync } from 'node:fs';

const CREAM = '#F3EBDD';
const PHTHALO = '#123524';
const BLOCK = { trades: '#0f7c8c' };

/** The tick: a short left arm down to the base, a long right arm up towards the block. */
const TICK = '11,29 24.5,47 41,24.5';

const svg = (title, block) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${title}">
  <title>${title}</title>
  <rect width="64" height="64" rx="14.4" fill="${CREAM}"/>
  <rect x="0.5" y="0.5" width="63" height="63" rx="13.9" fill="none" stroke="${PHTHALO}" stroke-opacity="0.16"/>
  <polyline points="${TICK}" fill="none" stroke="${PHTHALO}" stroke-width="10" stroke-linejoin="round" stroke-linecap="butt"/>
  <rect x="41" y="10" width="13" height="13" rx="2.2" fill="${block}"/>
</svg>
`;

mkdirSync('brand', { recursive: true });
mkdirSync('web/public', { recursive: true });

const trades = svg('Vantage: Trades', BLOCK.trades);

const files = {
  'brand/vantage-trades.svg': trades,
  // Kept as its own file for anything that links to it; the mark no longer
  // needs a separate small version.
  'brand/vantage-trades-icon.svg': trades,

  // The app's copies are written from here rather than copied by hand, so the
  // favicon cannot quietly fall behind the mark it is supposed to be.
  'web/public/logo.svg': trades,
  'web/public/favicon.svg': trades,
};

for (const [path, content] of Object.entries(files)) {
  writeFileSync(path, content);
  console.log(`wrote ${path}`);
}
