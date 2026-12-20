'use strict';

/**
 * Arabic news, from the feeds the outlets publish themselves.
 *
 * Only RSS. A site that does not offer a feed is not read, however easy it would
 * be to strip its HTML: that is scraping, it breaks the outlet's terms, and it
 * breaks the moment the page changes. Every item carries the outlet's own name
 * and the link it published, which is the news version of a clip's creator.
 *
 * The parser is small and tolerant on purpose. Feeds in the wild are RSS 2.0,
 * RSS 1.0/RDF and Atom, they wrap titles in CDATA or escape them, they date
 * items in RFC 822, ISO 8601 or Arabic ("الأحد، 20 ديسمبر 2026 01:30 ص"). A feed
 * that cannot be read is reported as unreadable rather than silently dropped, so
 * the status page shows which outlet stopped working.
 */

const FEEDS = [
  { outlet: 'BBC عربي', url: 'https://feeds.bbci.co.uk/arabic/rss.xml', region: 'arab', weight: 10 },
  {
    outlet: 'الجزيرة',
    url: 'https://www.aljazeera.net/aljazeerarss/a7c186be-1baa-4bd4-9d80-a84db769f779/73d0e1b4-532f-45ef-b135-bfdff8b8cab9',
    region: 'arab',
    weight: 10,
  },
  { outlet: 'سكاي نيوز عربية', url: 'https://www.skynewsarabia.com/rss', region: 'arab', weight: 9 },
  { outlet: 'DW عربية', url: 'https://rss.dw.com/rdf/rss-ar-all', region: 'arab', weight: 8 },
  { outlet: 'فرانس 24 عربي', url: 'https://www.france24.com/ar/rss', region: 'arab', weight: 8 },
  { outlet: 'CNN بالعربية', url: 'https://arabic.cnn.com/api/v1/rss/rss.xml', region: 'arab', weight: 7 },
  { outlet: 'اليوم السابع', url: 'https://www.youm7.com/rss/SectionRss?SectionID=65', region: 'egypt', weight: 8 },
];

const ARABIC_MONTHS = {
  يناير: 0, فبراير: 1, مارس: 2, أبريل: 3, ابريل: 3, مايو: 4, يونيو: 5, يوليو: 6,
  أغسطس: 7, اغسطس: 7, سبتمبر: 8, أكتوبر: 9, اكتوبر: 9, نوفمبر: 10, ديسمبر: 11,
};

function decodeEntities(text) {
  return String(text || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCharCode(parseInt(code, 16)))
    .replace(/&amp;/g, '&');
}

function stripCdata(text) {
  const value = String(text || '').trim();
  const match = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(value);
  return match ? match[1] : value;
}

function stripHtml(text) {
  return decodeEntities(stripCdata(text))
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** RFC 822, ISO 8601, and the Arabic dates Egyptian outlets use. */
function parseDate(raw) {
  const text = stripHtml(raw);
  if (!text) return null;
  const direct = Date.parse(text);
  if (Number.isFinite(direct)) return new Date(direct).toISOString();

  // "الأحد، 20 ديسمبر 2026 01:30 ص"
  const m = /(\d{1,2})\s+([\u0600-\u06FF]+)\s+(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([صم]))?/.exec(text);
  if (m) {
    const day = Number(m[1]);
    const month = ARABIC_MONTHS[m[2]];
    const year = Number(m[3]);
    if (month !== undefined) {
      let hour = m[4] ? Number(m[4]) : 0;
      const minute = m[5] ? Number(m[5]) : 0;
      if (m[7] === 'م' && hour < 12) hour += 12;
      if (m[7] === 'ص' && hour === 12) hour = 0;
      // Cairo is UTC+2 in winter, UTC+3 in summer. The desk only needs a close
      // age, and the news window is measured in hours, so +2 is good enough and
      // is stated here rather than hidden.
      return new Date(Date.UTC(year, month, day, Math.max(0, hour - 2), minute)).toISOString();
    }
  }
  return null;
}

function tag(block, names) {
  for (const name of names) {
    const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`, 'i');
    const m = re.exec(block);
    if (m) return m[1];
  }
  return '';
}

function atomLink(block) {
  const m = /<link\b[^>]*href="([^"]+)"/i.exec(block);
  return m ? m[1] : '';
}

/** One feed body into items. Exported so the test can run it on a fixture. */
function parseFeed(xml, feed) {
  const items = [];
  const blocks = [...String(xml).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)].map((m) => m[1]);
  const entries = [...String(xml).matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].map((m) => m[1]);
  for (const block of [...blocks, ...entries]) {
    const title = stripHtml(tag(block, ['title']));
    const link = stripHtml(tag(block, ['link'])) || atomLink(block);
    const description = stripHtml(tag(block, ['description', 'summary', 'content']));
    const guid = stripHtml(tag(block, ['guid', 'id'])) || link;
    const dateRaw = tag(block, ['pubDate', 'dc:date', 'published', 'updated', 'date']);
    if (!title || !link) continue;
    items.push({
      source: 'rss',
      sourceId: `${feed.outlet}:${guid || link}`,
      outlet: feed.outlet,
      title,
      description,
      originalUrl: link,
      publishedAt: parseDate(dateRaw),
      regionHint: feed.region,
      sourceWeight: feed.weight,
      category: 'news',
      tags: [],
    });
  }
  return items;
}

/** Feeds can be overridden for a test or a different market. */
function feedList() {
  const override = (process.env.WORKER_NEWS_FEEDS || '').trim();
  if (!override) return FEEDS;
  return override
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [outlet, url, region, weight] = entry.split('|');
      return { outlet: outlet || 'feed', url, region: region || 'arab', weight: Number(weight) || 8 };
    });
}

module.exports = {
  name: 'rss',
  label: 'Arabic news feeds',
  hostingAllowed: false,
  playback: 'link',
  unitsPerCall: 0,
  requires: { env: [], approval: null },
  note: 'The outlets\' own RSS. Nothing is scraped, and every item keeps the outlet name and the link.',

  isConfigured() {
    return feedList().length > 0;
  },

  feeds: feedList,

  async fetchNews({ now = Date.now(), limitPerFeed = 25, maxAgeHours = 6 } = {}) {
    const items = [];
    const report = [];
    for (const feed of feedList()) {
      try {
        const response = await fetch(feed.url, {
          headers: { 'User-Agent': 'OrbisTrends/1.0 (+https://orbis.app)' },
          signal: AbortSignal.timeout(12000),
        });
        if (!response.ok) {
          report.push({ outlet: feed.outlet, ok: false, status: response.status });
          continue;
        }
        const xml = await response.text();
        const parsed = parseFeed(xml, feed);
        // An item older than 6 hours cannot reach the bar: freshness is worth 4
        // by then, and the best case is 34 + 4 + 10 = 48 against a bar of 60. So
        // older items are not carried into the log at all. A feed's archive is
        // not a refusal worth reporting, and a hundred of them a minute would
        // bury the decisions that matter.
        const fresh = parsed.filter((item) => {
          const at = Date.parse(item.publishedAt || '');
          return !Number.isFinite(at) || now - at <= maxAgeHours * 3600 * 1000;
        });
        report.push({ outlet: feed.outlet, ok: true, items: fresh.length, skippedOld: parsed.length - fresh.length });
        items.push(...fresh.slice(0, limitPerFeed));
      } catch (err) {
        report.push({ outlet: feed.outlet, ok: false, error: String(err.message).slice(0, 120) });
      }
    }
    // Newest first across all outlets, and no duplicates by id.
    const seen = new Set();
    const unique = [];
    for (const item of items.sort((a, b) => String(b.publishedAt).localeCompare(String(a.publishedAt)))) {
      if (seen.has(item.sourceId)) continue;
      seen.add(item.sourceId);
      unique.push(item);
    }
    return { items: unique, feeds: report, unitsSpent: 0 };
  },

  parseFeed,
  parseDate,
};

module.exports.SourceError = class SourceError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
};
