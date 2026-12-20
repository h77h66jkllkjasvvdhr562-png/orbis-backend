'use strict';

/**
 * What a reader actually sees.
 *
 * Feeds hand us escaped HTML: `&lt;a href="https://news.google.com/rss/..."&gt;`
 * inside an Arabic sentence, `&amp;amp;`, CDATA wrappers, "اقرأ المزيد" tails and
 * the outlet's own boilerplate. None of that belongs on a card. Everything the
 * desk publishes goes through here first, so the text is clean at publish time
 * rather than patched in the client.
 */

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  laquo: '«', raquo: '»', ldquo: '“', rdquo: '”', lsquo: '‘', rsquo: '’',
  hellip: '…', mdash: '—', ndash: '–', middot: '·', bull: '•',
  rlm: '', lrm: '', zwnj: '', zwj: '',
};

function decodeEntities(input) {
  return String(input).replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g, (whole, name) => {
    if (name[0] === '#') {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (Number.isFinite(code) && code > 0 && code < 0x110000) {
        try {
          return String.fromCodePoint(code);
        } catch (error) {
          return ' ';
        }
      }
      return ' ';
    }
    const key = name.toLowerCase();
    return Object.prototype.hasOwnProperty.call(ENTITIES, key) ? ENTITIES[key] : whole;
  });
}

// The tails feeds add that are not the story.
const BOILERPLATE = [
  /اقرأ\s+(?:المزيد|أيضا|ايضا|أيضًا|في|على)[^\n]{0,80}/g,
  /(?:إقرأ|اقرا|أقرأ)\s+(?:المزيد|أيضا|ايضا|في)[^\n]{0,80}/g,
  /(?:اضغط|انقر)\s+هنا[^\n]{0,60}/g,
  /(?:read|continue reading|more)\s*(?:»|>>|…)?[^\n]{0,60}/gi,
  /(?:تابعونا|شاركنا|اشترك\s+في)[^\n]{0,60}/g,
];

/**
 * @param {string} input raw text from a feed
 * @param {{max?: number}} options
 * @returns {string} one readable sentence, no markup, no links, no boilerplate
 */
function cleanText(input, { max = 400 } = {}) {
  let text = String(input || '');
  text = text.replace(/<!\[CDATA\[|\]\]>/g, ' ');
  // Twice: feeds double-escape, so `&amp;lt;` has to become `<` before the tag
  // strip can see it.
  text = decodeEntities(decodeEntities(text));
  text = text.replace(/<script[\s\S]*?<\/script>/gi, ' ');
  text = text.replace(/<style[\s\S]*?<\/style>/gi, ' ');
  text = text.replace(/<[^>]*>/g, ' ');
  text = decodeEntities(text);
  // Links, bare or bare-ish, and any leftover scheme.
  text = text.replace(/\b(?:https?:\/\/|www\.)\S+/gi, ' ');
  text = text.replace(/\bnews\.google\.com\S*/gi, ' ');
  for (const pattern of BOILERPLATE) text = text.replace(pattern, ' ');
  // Channel furniture: social handles listed as text, and the licence lines
  // that come with a broadcaster's description.
  text = text.replace(/(?:instagram|facebook|twitter|x|tiktok|telegram|snapchat)\s*[:\-–]\s*\S*/gi, ' ');
  text = text.replace(/\b(?:instagram|facebook|twitter|tiktok|telegram)\b\s*[:：]?/gi, ' ');
  text = text.replace(/Etablissement Public de T[ée]l[ée]vision[^.]{0,80}/gi, ' ');
  // A hashtag run at the end is a tag cloud, not a sentence.
  // A run of three or more hashtags is a tag cloud wherever it sits, including
  // in the middle of a caption that was cut at its length limit.
  text = text.replace(/(?:\s*#[^\s#]+){3,}/g, ' ');
  // Anything still shaped like markup after decoding is not text.
  text = text.replace(/[<>]/g, ' ');
  // Decoration: separators and arrow runs a broadcaster puts around its copy.
  text = text.replace(/[=•·▶►◆★※_\-]{2,}/g, ' ');
  text = text.replace(/[▶►◆★※•·]+/g, ' ');
  text = text.replace(/\s+/g, ' ').trim();
  // One sentence: cut at the first sentence end past a readable length.
  if (text.length > max) {
    const cut = text.slice(0, max);
    const lastStop = Math.max(cut.lastIndexOf('.'), cut.lastIndexOf('؟'), cut.lastIndexOf('!'), cut.lastIndexOf('۔'));
    text = (lastStop > max * 0.5 ? cut.slice(0, lastStop + 1) : cut).trim();
  }
  // A card should not end on a colon or a stray dash left by a removed fragment.
  text = text.replace(/[\s:،,;\-–—|]+$/g, '').trim();
  return text;
}

/** True when a stored string still carries what cleanText removes. */
function isDirty(text) {
  const value = String(text || '');
  return /&lt;|&gt;|&amp;|href=|<a\s|https?:\/\/|news\.google\.com|اقرأ في|المصدر:/i.test(value);
}

module.exports = { cleanText, isDirty, decodeEntities };
