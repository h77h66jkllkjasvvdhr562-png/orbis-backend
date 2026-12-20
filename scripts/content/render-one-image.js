'use strict';

const media = require('./media');
const [dir, filename, seed, topic] = process.argv.slice(2);
media.renderPostImage({ dir, filename, caption: '', seed: Number(seed) || 1, topic });
