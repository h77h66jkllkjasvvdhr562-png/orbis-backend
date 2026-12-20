'use strict';

const media = require('./media');
const [dir, filename, caption, seed] = process.argv.slice(2);
media.renderClip({ dir, filename, caption, seed: Number(seed) || 0, seconds: 12 + (Number(seed) % 4) });
