'use strict';

/**
 * The club side: discovery, counts, the page, the feed and the follow.
 *
 * A club becomes a page by appearing, not by being listed. The bar, written down
 * so it can be argued with:
 *
 *   promote   at least 3 published items, from at least 2 different outlets,
 *             the most recent within the last 21 days
 *   retire    no new item for 14 days, or no live item left
 *
 * Three items is enough to know a name is not a typo; two outlets is what stops
 * one paper's house style from inventing a club. A retired club stops being a
 * page and its items stay tagged, so nothing has to be re-ingested if it comes
 * back.
 */

const db = require('../db');
const {
  CLUBS,
  bySlug,
  matchClub,
  tagOf,
  extractCandidates,
  initialsFor,
  slugFor,
  colorsFor,
  normalise,
  leagueLabel,
  aliasTerms,
  NOT_A_CLUB,
  STOPWORDS,
} = require('./clubs');
const serialize = require('../utils/serialize');
const attribution = require('./attribution');
const log = require('./log');
const { encodeCursor, decodeCursor, parseLimit } = require('../utils/pagination');

const clubfeeds = require('./sources/clubfeeds');
const quota = require('./quota');

const BAR = {
  minItems: 3,
  minOutlets: 2,
  promoteWindowDays: 21,
  retireAfterDays: 14,
};

/**
 * How a club page is filled.
 *
 * A club page is not a filter and it is not allowed to open empty. Its own
 * items come first, newest first, and they are never filtered by age: an old
 * story about the club is still the club's story. Below them the page is topped
 * up, in this order, and every top-up says which kind it is so the app can label
 * it: the club's own people, then our users talking about the club, then the
 * rest of its competition. What is left over is suggested sport, and if even
 * that runs out the page says so with its numbers instead of padding itself.
 */
const PAGE = {
  target: 12,
  freshDays: 7,
  maxOwn: 8,
  maxRelated: 4,
  maxUser: 3,
  maxSuggested: 4,
  peopleMinItems: 2,
  peopleMax: 5,
};

const DESK_ITEM = "c.decision = 'published' AND c.retired_at IS NULL AND c.hidden = 0";

const upsertSeed = db.prepare(
  `INSERT INTO clubs (id, slug, name, name_latin, initials, color_primary, color_secondary,
                      league, aliases, status, source, created_at)
   VALUES (@id, @slug, @name, @name_latin, @initials, @color_primary, @color_secondary,
           @league, @aliases, 'candidate', 'seed', @created_at)
   ON CONFLICT(slug) DO UPDATE SET
     name = @name, name_latin = @name_latin, initials = @initials,
     color_primary = @color_primary, color_secondary = @color_secondary,
     league = @league, aliases = @aliases`
);

/** Copy the recognition dictionary in. It is not a roster; nothing here is a page yet. */
function ensureClubs() {
  const now = new Date().toISOString();
  const tx = db.transaction(() => {
    for (const club of CLUBS) {
      upsertSeed.run({
        id: club.slug,
        slug: club.slug,
        name: club.name,
        name_latin: club.nameLatin,
        initials: club.initials,
        color_primary: club.colorPrimary,
        color_secondary: club.colorSecondary,
        league: club.league || '',
        aliases: JSON.stringify(aliasTerms(club)),
        created_at: now,
      });
    }
  });
  tx();
  // Every club is also a subject, so following it, ranking it and listing it
  // use the same registry the other kinds use. One row, no second copy of truth.
  const subjects = require('./subjects');
  for (const row of db.prepare('SELECT * FROM clubs').all()) {
    subjects.register({
      id: row.id,
      slug: row.slug,
      kind: 'club',
      name: row.name,
      nameLatin: row.name_latin,
      aliases: (() => {
        try {
          return JSON.parse(row.aliases || '[]');
        } catch (err) {
          return [];
        }
      })(),
    });
  }
  return CLUBS.length;
}

function findBySlug(slug) {
  return db.prepare('SELECT * FROM clubs WHERE slug = ?').get(slug);
}

function findByName(name) {
  const flat = normalise(name);
  const rows = db.prepare('SELECT * FROM clubs').all();
  return rows.find((row) => normalise(row.name) === flat) || null;
}

/**
 * Record that a name was seen in a published item. Known clubs are counted
 * against their existing row; a name nobody has seen becomes a candidate row
 * with a stable slug, its own initials and two colours derived from the name.
 */
function observe({ name, outlet, at, leagueHint = '', postId = null }) {
  const known = matchClub(name);
  let row = known ? findBySlug(known.slug) : findByName(name);
  if (!row) {
    const clean = String(name).trim();
    if (!clean) return null;
    // One mention is not a club. It waits in club_pending until the name has
    // been seen twice, which is what stops a word like "ضيفه" from becoming a
    // page because one headline used it.
    db.prepare('INSERT OR IGNORE INTO club_pending (name, outlet, at) VALUES (?, ?, ?)').run(clean, outlet || '', at || new Date().toISOString());
    const seen = db.prepare('SELECT COUNT(*) AS n FROM club_pending WHERE name = ?').get(clean).n;
    if (seen < 2) return null;
    const colors = colorsFor(clean);
    const slug = slugFor(clean);
    const existing = findBySlug(slug);
    if (existing) {
      row = existing;
    } else {
      db.prepare(
        `INSERT INTO clubs (id, slug, name, name_latin, initials, color_primary, color_secondary,
                            league, aliases, status, source, created_at)
         VALUES (@id, @slug, @name, '', @initials, @color_primary, @color_secondary,
                 @league, @aliases, 'candidate', 'discovered', @created_at)`
      ).run({
        id: slug,
        slug,
        name: clean,
        initials: initialsFor(clean),
        color_primary: colors.primary,
        color_secondary: colors.secondary,
        league: leagueHint || '',
        aliases: JSON.stringify([clean]),
        created_at: new Date().toISOString(),
      });
      row = findBySlug(slug);
    }
  }

  let outlets = [];
  try {
    outlets = JSON.parse(row.outlets || '[]');
  } catch (err) {
    outlets = [];
  }
  const known2 = outlets.find((entry) => entry.outlet === outlet);
  if (known2) known2.n += 1;
  else outlets.push({ outlet, n: 1 });

  const stamp = at || new Date().toISOString();
  db.prepare(
    `UPDATE clubs SET item_count = item_count + 1,
       first_item_at = COALESCE(first_item_at, @at),
       last_item_at = @at,
       outlets = @outlets
     WHERE id = @id`
  ).run({ id: row.id, at: stamp, outlets: JSON.stringify(outlets) });

  // A discovered club inherits its competition from the club it was named
  // beside, and only while it has none of its own.
  if (postId && leagueHint && !row.league) {
    db.prepare('UPDATE clubs SET league = ? WHERE id = ?').run(leagueHint, row.id);
  }
  if (postId) {
    db.prepare('INSERT OR IGNORE INTO club_mentions (club_id, post_id, at) VALUES (?, ?, ?)').run(row.id, postId, stamp);
  }
  return row.id;
}

/** Every name this club answers to, with the guards a seed alias carries. */
function termsFor(row) {
  const raw = (() => {
    try {
      return JSON.parse(row.aliases || '[]');
    } catch (err) {
      return [];
    }
  })();
  const terms = new Set([row.name, ...raw].filter(Boolean));
  const seed = bySlug.get(row.slug);
  const guarded = [];
  if (seed) {
    for (const alias of seed.aliases || []) guarded.push(alias);
  }
  return { terms: [...terms], guarded };
}

/**
 * Every club the text names, in the order the text names them.
 *
 * A seed alias can carry guards, and they are honoured here exactly as they are
 * in matchClub: "الاتحاد الأوروبي" is not a club, so the European Union never
 * puts an item on Ittihad's page.
 */
function knownMentions(text) {
  const raw = String(text || '');
  const flat = normalise(raw);
  const rows = db.prepare('SELECT * FROM clubs').all();
  const hits = [];
  for (const row of rows) {
    const { terms, guarded } = termsFor(row);
    for (const term of terms) {
      const index = flat.indexOf(normalise(term));
      if (index === -1) continue;
      const guard = guarded.find((alias) => normalise(alias.term) === normalise(term));
      if (guard && guard.unless && guard.unless.test(raw)) continue;
      if (guard && guard.requires && !guard.requires.test(raw)) continue;
      hits.push({ row, index, term });
      break;
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

/**
 * Everything a published item says about clubs: every name in it is counted, and
 * the one the item is tagged with is returned.
 *
 * The tag goes to the club the item names first, which in a football headline is
 * the subject: "سموحة يستضيف الزمالك" is a سموحة story that mentions الزمالك, and
 * tagging it the other way round would put it on the wrong page. A name nobody
 * has seen yet is discovered here, which is how a club the dictionary has never
 * heard of gets a row at all. When the text names no club, the item is general
 * sport and stays untagged, which is the normal case for most news.
 *
 * @returns {string|null} the club id the item belongs to
 */
function observeItem(item, outlet, { postId = null } = {}) {
  const text = `${item.title || ''} ${item.description || ''}`;
  const at = new Date().toISOString();
  const seen = new Set();
  let primaryId = null;

  const hits = knownMentions(text);
  const seed = matchClub(text);
  const leagueHint = seed ? seed.league || '' : hits.length ? hits[0].row.league || '' : '';

  for (const hit of hits) {
    if (seen.has(hit.row.slug)) continue;
    const id = observe({ name: hit.row.name, outlet, at, leagueHint, postId });
    if (id) seen.add(id);
    if (!primaryId) primaryId = id;
  }

  for (const name of extractCandidates(text)) {
    const row = findByName(name);
    if (row && seen.has(row.slug)) continue;
    const id = observe({ name, outlet, at, leagueHint, postId });
    if (id) seen.add(id);
    if (!primaryId) primaryId = id;
  }

  // A seed name the guards let through but that the row lookup above missed.
  if (!primaryId && seed) {
    primaryId = observe({ name: seed.name, outlet, at, postId });
  }

  return primaryId;
}

function liveCount(clubId) {
  return db
    .prepare(
      `SELECT COUNT(*) AS n FROM worker_clips
       WHERE club_id = ? AND decision = 'published' AND retired_at IS NULL AND hidden = 0`
    )
    .get(clubId).n;
}

function lastItemAt(clubId) {
  return db
    .prepare(
      `SELECT MAX(decided_at) AS last FROM worker_clips
       WHERE club_id = ? AND decision = 'published' AND retired_at IS NULL AND hidden = 0`
    )
    .get(clubId).last;
}

/**
 * Promote what has earned a page and retire what has stopped appearing. Called
 * at the end of every cycle, so a club page appears and disappears with the news
 * rather than with a deploy.
 */
function reconcile({ now = Date.now() } = {}) {
  const rows = db.prepare('SELECT * FROM clubs').all();
  const promoted = [];
  const retired = [];

  for (const row of rows) {
    // What the club's own items keep naming: its players and its coach.
    learnPeople(row);
    const outlets = (() => {
      try {
        return JSON.parse(row.outlets || '[]');
      } catch (err) {
        return [];
      }
    })();
    const outletCount = outlets.length;
    const last = row.last_item_at ? Date.parse(row.last_item_at) : null;
    const daysSince = last === null ? null : (now - last) / 86400000;
    const live = liveCount(row.id);

    if (row.status !== 'page') {
      const recentEnough = daysSince !== null && daysSince <= BAR.promoteWindowDays;
      if (row.item_count >= BAR.minItems && outletCount >= BAR.minOutlets && recentEnough) {
        db.prepare("UPDATE clubs SET status = 'page', promoted_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
        promoted.push(row.id);
        log.record({
          kind: 'run',
          subjectId: `club:${row.slug}`,
          subjectTitle: row.name,
          decision: 'promoted',
          reasonCode: 'club_page_promoted',
          reasonText: `${row.name} became a page: ${row.item_count} items over ${Math.max(1, Math.round((now - Date.parse(row.first_item_at)) / 86400000))} day(s), from ${outlets.map((o) => `${o.outlet} (${o.n})`).join(', ')}. The bar is ${BAR.minItems} items from ${BAR.minOutlets} outlets within ${BAR.promoteWindowDays} days.`,
          engine: 'rules',
          evidence: { items: row.item_count, outlets, firstItemAt: row.first_item_at, lastItemAt: row.last_item_at, bar: BAR },
        });
      }
      continue;
    }

    const stale = daysSince === null || daysSince > BAR.retireAfterDays;
    if (stale || live === 0) {
      db.prepare("UPDATE clubs SET status = 'retired', retired_at = ? WHERE id = ?").run(new Date().toISOString(), row.id);
      retired.push(row.id);
      log.record({
        kind: 'run',
        subjectId: `club:${row.slug}`,
        subjectTitle: row.name,
        decision: 'retired',
        reasonCode: stale ? 'club_page_stale' : 'club_page_no_live_items',
        reasonText: stale
          ? `${row.name} stopped being a page: no new item for ${daysSince === null ? 'ever' : Math.round(daysSince)} days, past the ${BAR.retireAfterDays}-day limit. Its items keep the tag; the page can come back.`
          : `${row.name} stopped being a page: no live item left. Its items keep the tag; the page can come back.`,
        engine: 'rules',
        evidence: { lastItemAt: row.last_item_at, liveItems: live, bar: BAR },
      });
    }
  }

  return { promoted, retired, bar: BAR };
}

function followerCount(clubId) {
  return db.prepare('SELECT COUNT(*) AS n FROM club_follows WHERE club_id = ?').get(clubId).n;
}

function isFollowing(clubId, viewerId) {
  if (!viewerId) return false;
  return Boolean(db.prepare('SELECT 1 AS yes FROM club_follows WHERE club_id = ? AND user_id = ?').get(clubId, viewerId));
}

function reasonFor(row) {
  const outlets = (() => {
    try {
      return JSON.parse(row.outlets || '[]');
    } catch (err) {
      return [];
    }
  })();
  const days = row.first_item_at
    ? Math.max(1, Math.round((Date.parse(row.last_item_at || row.first_item_at) - Date.parse(row.first_item_at)) / 86400000))
    : 0;
  return `${row.item_count} item(s) over ${days} day(s) from ${outlets.map((o) => `${o.outlet} (${o.n})`).join(', ') || 'no outlet yet'}`;
}

function clubJson(row, viewerId) {
  const live = liveCount(row.id);
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    nameLatin: row.name_latin,
    initials: row.initials,
    colorPrimary: row.color_primary,
    colorSecondary: row.color_secondary,
    itemCount: live,
    // How many published items have mentioned this club, which is the number the
    // promotion bar is measured on. `itemCount` is what the page can show now.
    observedItems: row.item_count,
    lastItemAt: lastItemAt(row.id),
    followerCount: followerCount(row.id),
    followedByMe: isFollowing(row.id, viewerId),
    imageUrl: null,
    // Why this club exists, in one line and in numbers.
    status: row.status,
    // The competition, when one is known, and the clubs worth following next:
    // the ones that actually appear beside it, never a fixed order.
    league: row.league ? { code: row.league, name: leagueLabel(row.league) } : null,
    // Where the page's own content comes from, and when each source last ran.
    // A page that fills itself has to be able to say so.
    sources: {
      news: {
        query: row.news_query || row.name,
        url: clubfeeds.googleNewsUrl(row.news_query || row.name),
        lastFetchedAt: row.last_news_at || null,
        published: countsOf(row).news || 0,
      },
      channel: {
        state: row.channel_state || 'unresolved',
        channelId: row.channel_id || '',
        title: row.channel_title || '',
        lastFetchedAt: row.last_channel_at || null,
        published: countsOf(row).channel || 0,
      },
      desk: { published: liveCount(row.id) },
      users: { published: userPostCount(row) },
    },
    relatedClubs: relatedClubs(row),
    people: peopleOf(row),
    reason: reasonFor(row),
    evidence: {
      items: row.item_count,
      firstItemAt: row.first_item_at,
      lastItemAt: row.last_item_at,
      outlets: (() => {
        try {
          return JSON.parse(row.outlets || '[]');
        } catch (err) {
          return [];
        }
      })(),
      bar: BAR,
    },
  };
}

/** GET /clubs — pages only, unless the operator asks for candidates too. */
function list({ viewerId = null, limit = 50, includeCandidates = false, includeSeeds = false } = {}) {
  const statuses = includeCandidates || includeSeeds ? "('page','candidate','retired')" : "('page')";
  let rows = db.prepare(`SELECT * FROM clubs WHERE status IN ${statuses}`).all();
  // A seed that has never been mentioned in a single item is the recognition
  // dictionary, not a candidate: discovery is the system's job, and a name
  // nobody wrote about is not a club the desk found. It is still there for
  // recognition, and `?include=seeds` shows it as what it is.
  if (!includeSeeds) rows = rows.filter((row) => !(row.source === 'seed' && row.item_count === 0));
  const items = rows
    .map((row) => clubJson(row, viewerId))
    .sort((a, b) => b.itemCount - a.itemCount || b.followerCount - a.followerCount || a.name.localeCompare(b.name, 'ar'));
  return { items: items.slice(0, Math.min(Math.max(Number(limit) || 50, 1), 100)), nextCursor: null, bar: BAR };
}

function resolve(idOrSlug, { includeCandidates = false } = {}) {
  const row = db.prepare('SELECT * FROM clubs WHERE id = ? OR slug = ?').get(idOrSlug, idOrSlug);
  if (!row) return null;
  if (!includeCandidates && row.status !== 'page') return null;
  return row;
}

const POST_COLUMNS = `p.id, p.user_id, p.content, p.media_url, p.media_type, p.kind, p.title, p.duration_sec,
              p.series_name, p.parent_id, p.quote_of, p.lat, p.lng, p.category, p.city, p.group_id,
              p.page_id, p.community_id, p.place_id, p.like_count, p.comment_count, p.created_at,
              p.updated_at, p.view_count,
              u.id AS author_id, u.username AS author_username, u.display_name AS author_display_name,
              u.avatar_url AS author_avatar_url, u.post_visibility AS post_visibility`;

/** The club's own items, newest first, exactly as the desk published them. */
function feedRows(clubId, { limit = 20, cursor = null } = {}) {
  const bind = { clubId, limit: limit + 1 };
  let cursorClause = '';
  if (cursor) {
    cursorClause = 'AND (c.decided_at < @cc OR (c.decided_at = @cc AND c.id < @ci))';
    bind.cc = cursor.c;
    bind.ci = cursor.i;
  }
  return db
    .prepare(
      `SELECT ${POST_COLUMNS}, c.id AS clip_id, c.decided_at AS decided_at, c.club_id AS clip_club_id
       FROM worker_clips c JOIN posts p ON p.id = c.post_id JOIN users u ON u.id = p.user_id
       WHERE c.club_id = @clubId AND ${DESK_ITEM} AND p.deleted_at IS NULL ${cursorClause}
       ORDER BY c.decided_at DESC, c.id DESC
       LIMIT @limit`
    )
    .all(bind);
}

/** One item in the shape /feed returns, plus what it is doing on this page. */
function itemFor(row, role, note, extra = {}) {
  const post = serialize.post(row);
  const source = attribution.forPost(row.id);
  // A chip says what the item is about. On a club page only the club's own items
  // and a user's post may carry one: a suggested item about another club gets
  // its label from the note instead, because a wrong chip is worse than none.
  const mayCarryChip = role === 'own' || role === 'user';
  const club = extra.club !== undefined ? extra.club : mayCarryChip ? attribution.clubForPost(row.id) : null;
  return {
    ...post,
    ...(source ? { source } : {}),
    ...(club ? { club } : {}),
    // What this item is to the page: the club's own reporting, one of our users,
    // about the club's people, or suggested from its competition. The app draws
    // the label from this and never has to guess.
    clubContext: { role, fresh: extra.fresh === undefined ? null : extra.fresh, note },
  };
}

function isFresh(stamp) {
  if (!stamp) return false;
  return Date.now() - Date.parse(stamp) <= PAGE.freshDays * 86400000;
}

function aliasesOf(clubRow) {
  let aliases = [];
  try {
    aliases = JSON.parse(clubRow.aliases || '[]');
  } catch (err) {
    aliases = [];
  }
  const terms = new Set([clubRow.name, ...aliases].filter(Boolean));
  // The same name is written several ways in Arabic. A user post is matched on
  // the spellings, not only on the one the desk happened to see first.
  for (const term of [...terms]) {
    terms.add(term.replace(/[أإآ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه'));
  }
  return [...terms].filter((term) => term.length >= 3).slice(0, 16);
}

/**
 * Our users' posts that name the club. The desk's own posts are excluded by the
 * worker_clips join, so an item can never appear twice on the same page under
 * two labels.
 */
function userRows(clubRow, { limit = PAGE.maxUser, exclude = new Set() } = {}) {
  const terms = aliasesOf(clubRow);
  if (!terms.length) return [];
  const bind = { limit: limit + exclude.size + 2 };
  const clauses = terms.map((term, i) => {
    bind[`t${i}`] = `%${term}%`;
    return `p.content LIKE @t${i}`;
  });
  const rows = db
    .prepare(
      `SELECT ${POST_COLUMNS}
       FROM posts p JOIN users u ON u.id = p.user_id
       WHERE p.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM worker_clips c WHERE c.post_id = p.id)
         AND (${clauses.join(' OR ')})
       ORDER BY p.created_at DESC, p.id DESC
       LIMIT @limit`
    )
    .all(bind);
  return rows.filter((row) => !exclude.has(row.id)).slice(0, limit);
}

/** How many posts by real people name the club. Counted, not estimated. */
function userPostCount(clubRow) {
  const terms = aliasesOf(clubRow);
  if (!terms.length) return 0;
  const bind = {};
  const clauses = terms.map((term, i) => {
    bind[`t${i}`] = `%${term}%`;
    return `p.content LIKE @t${i}`;
  });
  return db
    .prepare(
      `SELECT COUNT(*) AS n FROM posts p
       WHERE p.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM worker_clips c WHERE c.post_id = p.id)
         AND (${clauses.join(' OR ')})`
    )
    .get(bind).n;
}

/**
 * The people the desk has learned are the club's: names that keep appearing in
 * the club's own items. No roster is typed in anywhere; a name qualifies by
 * turning up beside the club at least twice, and it stops qualifying when it
 * stops turning up. The output is stored on the club so it can be read back.
 */
function learnPeople(clubRow) {
  // Every published item that mentions the club, not only the ones it was the
  // tag on: a coach is named in stories that end up tagged to the opponent.
  const rows = db
    .prepare(
      `SELECT p.title FROM club_mentions m
       JOIN worker_clips c ON c.post_id = m.post_id
       JOIN posts p ON p.id = m.post_id
       WHERE m.club_id = ? AND ${DESK_ITEM} AND p.deleted_at IS NULL
       ORDER BY m.at DESC LIMIT 60`
    )
    .all(clubRow.id);
  const titles = rows.map((r) => r.title || '').filter(Boolean);
  if (titles.length < PAGE.peopleMinItems) {
    db.prepare("UPDATE clubs SET people = '[]' WHERE id = ?").run(clubRow.id);
    return [];
  }

  const clubNames = new Set(CLUBS.map((c) => normalise(c.name)));
  const counts = new Map();
  for (const title of titles) {
    const tokens = normalise(title).split(/\s+/).filter(Boolean);
    const seenHere = new Set();
    for (let i = 0; i < tokens.length - 1; i += 1) {
      const pair = `${tokens[i]} ${tokens[i + 1]}`;
      if (seenHere.has(pair)) continue;
      seenHere.add(pair);
      counts.set(pair, (counts.get(pair) || 0) + 1);
    }
  }

  const people = [...counts.entries()]
    .filter(([name, n]) => {
      if (n < PAGE.peopleMinItems) return false;
      // A phrase in nearly every item is the competition or the club itself, not
      // a person, so it is not a reason to top the page up.
      if (n > titles.length * 0.6) return false;
      if (clubNames.has(name)) return false;
      return name.split(' ').every((word) => !NOT_A_CLUB.has(word) && !STOPWORDS.has(word) && word.length >= 3);
    })
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ar'))
    .slice(0, PAGE.peopleMax)
    .map(([name, n]) => ({ name, n }));

  db.prepare('UPDATE clubs SET people = ? WHERE id = ?').run(JSON.stringify(people), clubRow.id);
  return people;
}

function peopleOf(clubRow) {
  try {
    return JSON.parse(clubRow.people || '[]');
  } catch (err) {
    return [];
  }
}

/** Items about the club's people that never name the club. */
function peopleRows(clubRow, { limit = PAGE.maxRelated, exclude = new Set() } = {}) {
  const people = peopleOf(clubRow);
  if (!people.length) return { rows: [], people: [] };
  const bind = { limit: limit + exclude.size + 4, clubId: clubRow.id };
  const clauses = people.map((p, i) => {
    bind[`n${i}`] = `%${p.name}%`;
    return `(p.title LIKE @n${i} OR p.content LIKE @n${i})`;
  });
  const rows = db
    .prepare(
      `SELECT ${POST_COLUMNS}, c.decided_at AS decided_at
       FROM worker_clips c JOIN posts p ON p.id = c.post_id JOIN users u ON u.id = p.user_id
       WHERE ${DESK_ITEM} AND p.deleted_at IS NULL AND (c.club_id IS NULL OR c.club_id != @clubId)
         AND (${clauses.join(' OR ')})
       ORDER BY c.decided_at DESC LIMIT @limit`
    )
    .all(bind);
  const used = [];
  const kept = rows.filter((row) => {
    if (exclude.has(row.id)) return false;
    const name = people.find((p) => `${row.title || ''} ${row.content || ''}`.includes(p.name));
    if (!name) return false;
    if (!used.some((u) => u.name === name.name)) used.push(name);
    row.peopleName = name.name;
    row.peopleCount = name.n;
    return true;
  });
  return { rows: kept.slice(0, limit), people: used };
}

/** The rest of the club's competition, and then any sport, as the last resort. */
function leagueRows(clubRow, { limit = PAGE.maxRelated, exclude = new Set() } = {}) {
  if (!clubRow.league) return [];
  const rows = db
    .prepare(
      `SELECT ${POST_COLUMNS}, c.decided_at AS decided_at, cl.name AS other_club
       FROM worker_clips c
       JOIN posts p ON p.id = c.post_id
       JOIN users u ON u.id = p.user_id
       JOIN clubs cl ON cl.id = c.club_id
       WHERE ${DESK_ITEM} AND p.deleted_at IS NULL AND cl.league = @league AND c.club_id != @clubId
       ORDER BY c.decided_at DESC LIMIT @limit`
    )
    .all({ league: clubRow.league, clubId: clubRow.id, limit: limit + exclude.size + 4 });
  return rows.filter((row) => !exclude.has(row.id)).slice(0, limit);
}

function sportRows(clubRow, { limit = PAGE.maxSuggested, exclude = new Set() } = {}) {
  const rows = db
    .prepare(
      `SELECT ${POST_COLUMNS}, c.decided_at AS decided_at
       FROM worker_clips c JOIN posts p ON p.id = c.post_id JOIN users u ON u.id = p.user_id
       WHERE ${DESK_ITEM} AND p.deleted_at IS NULL
         AND (p.category = 'sports' OR c.club_id IS NOT NULL)
         AND (c.club_id IS NULL OR c.club_id != @clubId)
       ORDER BY c.decided_at DESC LIMIT @limit`
    )
    .all({ clubId: clubRow.id, limit: limit + exclude.size + 4 });
  return rows.filter((row) => !exclude.has(row.id)).slice(0, limit);
}

/**
 * Everything the desk already knows about the outside world, in the shape the
 * news judge expects. A page filling itself is judged by the same rules as the
 * minute-by-minute desk: outlet, link, age, region, refusal memory.
 */
function judgeContext(now) {
  const refusals = new Map();
  for (const row of db.prepare('SELECT source, source_id, reason_code, refused_at, times_seen FROM worker_refusals').all()) {
    refusals.set(`${row.source}:${row.source_id}`, row);
  }
  const published = new Map();
  for (const row of db
    .prepare(
      `SELECT source, source_id, post_id, decided_at FROM worker_clips
       WHERE decision = 'published' AND retired_at IS NULL`
    )
    .all()) {
    published.set(`${row.source}:${row.source_id}`, row);
  }
  return {
    now,
    refusals,
    published,
    priors: require('./stats').allPriors(),
    interests: require('./interests').profile(),
    config: require('./config'),
  };
}

function hoursAgo(stamp, now) {
  if (!stamp) return Infinity;
  return (now - Date.parse(stamp)) / 3600000;
}

function countsOf(row) {
  try {
    return JSON.parse(row.source_counts || '{}');
  } catch (err) {
    return {};
  }
}

/**
 * Fill one club from its own sources: its Google News query, then its own
 * YouTube channel, on their own clocks. Judged and published through the same
 * pipeline as everything else, so a story that arrives this way is refused,
 * remembered and retired exactly like one that came from the general feeds.
 *
 * Nothing here needs a user to exist. That is the point: a page fills itself.
 */
async function fillFromSources(clubRow, { now = Date.now(), force = false } = {}) {
  const cfg = require('./config');
  const news = require('./news');
  const publishModule = require('./publish');
  const { createPost } = require('../services/createPost');
  const youtubeAdapter = require('./sources/youtube');

  const summary = {
    club: clubRow.slug,
    news: { ok: false, fetched: 0, published: 0, skipped: null },
    channel: { ok: false, fetched: 0, published: 0, skipped: null },
    refused: 0,
    published: 0,
    unitsSpent: 0,
    decisions: [],
  };

  const ctx = judgeContext(now);
  // The club is the reason these items are here, so the general-feed bar is
  // lowered for a page fill and the log says so on every decision. Everything
  // else still applies: an outlet, a link, the region rule, refusal memory.
  ctx.config = { ...require('./config'), minScore: cfg.quota.clubMinScore };
  ctx.maxAgeHours = cfg.quota.clubMaxAgeHours;
  // One cap per source, not one for both: a busy news query must not eat the
  // channel's slot, because the channel is the only source of video.
  const caps = { news: cfg.quota.maxPublishPerFill, channel: cfg.quota.maxChannelPerFill };
  const counts = countsOf(clubRow);

  const newsDue = force || hoursAgo(clubRow.last_news_at, now) * 3600 >= cfg.quota.clubNewsIntervalSeconds;
  const channelDue = force || hoursAgo(clubRow.last_channel_at, now) * 3600 >= cfg.quota.clubPollIntervalSeconds;

  if (!newsDue && !channelDue) {
    summary.skipped = 'not_due';
    return summary;
  }

  const items = [];

  if (newsDue) {
    try {
      const fetched = await clubfeeds.fetchGoogleNews(clubRow);
      summary.news.ok = fetched.ok;
      summary.news.fetched = fetched.items.length;
      summary.news.total = fetched.total || fetched.items.length;
      items.push(...fetched.items.map((item) => ({ item, kind: 'news' })));
      db.prepare("UPDATE clubs SET last_news_at = ?, news_query = CASE WHEN news_query = '' THEN ? ELSE news_query END WHERE id = ?").run(
        new Date(now).toISOString(),
        clubRow.name,
        clubRow.id
      );
    } catch (err) {
      summary.news.ok = false;
      summary.news.skipped = String(err.message).slice(0, 200);
    }
  }

  if (channelDue) {
    try {
      if (!clubRow.channel_id) {
        // A channel can be given to the desk as data (WORKER_CLUB_CHANNELS),
        // which needs no key at all, or resolved through the API when one exists.
        const configured = (require('./config').clubChannels || {})[clubRow.slug];
        const resolved = configured
          ? await (async () => {
              const handle = configured.startsWith('@') ? await clubfeeds.resolveHandle(configured) : { ok: true, channelId: configured };
              if (!handle.ok) return { ok: false, reason: handle.reason || 'handle_not_resolved', state: 'unresolved' };
              const feed = await clubfeeds.fetchChannelFeed(handle.channelId, { limit: 1 });
              return {
                ok: feed.ok,
                channelId: handle.channelId,
                channelTitle: feed.channelTitle || configured,
                state: feed.ok ? 'resolved' : 'unresolved',
              };
            })()
          : await (async () => {
              // No handle given: guess from what the desk knows, and let the
              // channel's own feed be the judge. A rejection is remembered, so a
              // wrong guess costs one request ever, not one per cycle.
              const guessed = await clubfeeds.guessChannel(clubRow, { db, kind: 'club', now });
              summary.channel.guess = { tried: guessed.tried.length, rejected: guessed.rejected };
              if (guessed.accepted) {
                return { ok: true, channelId: guessed.accepted.channelId, channelTitle: guessed.accepted.channelTitle, state: 'resolved', via: 'guess' };
              }
              // Nothing guessed right, and an API key exists: fall back to search.
              if (!require('./config').youtube.apiKey) {
                return { ok: false, reason: 'no_channel_guessed', state: 'unresolved' };
              }
              return clubfeeds.resolveChannel(clubRow, { now });
            })();
        summary.channel.resolved = resolved;
        if (resolved.ok) {
          db.prepare("UPDATE clubs SET channel_id = ?, channel_title = ?, channel_state = 'resolved' WHERE id = ?").run(
            resolved.channelId,
            resolved.channelTitle,
            clubRow.id
          );
          clubRow = { ...clubRow, channel_id: resolved.channelId, channel_title: resolved.channelTitle };
        } else {
          db.prepare('UPDATE clubs SET channel_state = ? WHERE id = ?').run(resolved.reason || 'unresolved', clubRow.id);
        }
      }
      if (clubRow.channel_id) {
        // The keyless door first: the channel's own uploads feed costs nothing
        // and needs no key. The API path stays for a channel that has no feed.
        let uploads = await clubfeeds.fetchChannelFeed(clubRow.channel_id, { limit: 5 });
        summary.channel.via = 'rss';
        if (!uploads.ok && require('./config').youtube.apiKey) {
          uploads = await clubfeeds.fetchChannelUploads(clubRow, { now, limit: 5 });
          summary.channel.via = 'api';
        }
        // A channel is only the club's if the feed says so. This is what stops
        // "CBC" from being attached to a club that happens to share a name.
        // Either name counts: an official channel is as likely to be titled in
        // Latin as in Arabic, and "Real Madrid" is not a stranger to ريال مدريد.
        const wantedNames = [clubRow.name, clubRow.name_latin]
          .filter(Boolean)
          .map((name) => normalise(name).replace(/^نادي /, ''));
        const got = normalise(uploads.channelTitle || clubRow.channel_title || '');
        const nameOk = !got || wantedNames.some((name) => got.includes(name) || name.includes(got));
        if (uploads.ok && !nameOk) {
          db.prepare("UPDATE clubs SET channel_state = 'name_mismatch' WHERE id = ?").run(clubRow.id);
          summary.channel.ok = false;
          summary.channel.skipped = `feed title "${uploads.channelTitle}" is not ${clubRow.name}`;
        } else {
          summary.channel.ok = uploads.ok;
          summary.channel.fetched = uploads.items.length;
          summary.unitsSpent += uploads.unitsSpent || 0;
          items.push(...uploads.items.map((item) => ({ item: { ...item, clubId: clubRow.id }, kind: 'channel' })));
        }
      } else {
        summary.channel.skipped = (summary.channel.resolved && summary.channel.resolved.reason) || 'no_channel';
      }
      db.prepare('UPDATE clubs SET last_channel_at = ? WHERE id = ?').run(new Date(now).toISOString(), clubRow.id);
    } catch (err) {
      summary.channel.ok = false;
      summary.channel.skipped = String(err.message).slice(0, 200);
      db.prepare('UPDATE clubs SET last_channel_at = ? WHERE id = ?').run(new Date(now).toISOString(), clubRow.id);
    }
  }

  // Newest first, so a page fills with the club's freshest news rather than
  // whatever the feed happened to put first.
  items.sort((a, b) => String(b.item.publishedAt || '').localeCompare(String(a.item.publishedAt || '')));

  const publishedByKind = { news: 0, channel: 0 };
  for (const entry of items) {
    if (publishedByKind[entry.kind] >= caps[entry.kind]) continue;
    const { item, kind } = entry;
    // A club's own channel is judged with the bar that fits a video: an outlet
    // (the channel), a link, an age, a score — but not a headline length and not
    // a language rule that a club posting "Work. Focus. Progress." would fail.
    const decision = news.judgeNews(item, kind === 'channel' ? { ...ctx, video: true, config: { ...ctx.config, minScore: cfg.quota.clubVideoMinScore } } : ctx);
    if (decision.decision === 'refuse') {
      summary.refused += 1;
      if (publishModule.REMEMBERED_REFUSALS.includes(decision.reasonCode)) publishModule.rememberRefusal(item, decision);
      const row = log.record({
        kind: 'clip',
        subjectId: `${item.source}:${item.sourceId}`,
        subjectTitle: item.title,
        decision: 'refused',
        reasonCode: decision.reasonCode,
        reasonText: decision.reasonText,
        score: decision.score,
        engine: decision.engine,
        evidence: { ...decision.evidence, job: 'club_fill', club: clubRow.slug },
      });
      summary.decisions.push({ id: row.id, subject: item.title, decision: 'refused', reasonCode: decision.reasonCode });
      continue;
    }
    try {
      const result =
        kind === 'channel'
          ? publishModule.publishClip(item, decision, youtubeAdapter)
          : news.publishNews(item, decision, createPost);
      summary.published += 1;
      publishedByKind[kind] += 1;
      summary[`${kind}`].published += 1;
      ctx.published.set(`${item.source}:${item.sourceId}`, { post_id: result.postId, decided_at: new Date(now).toISOString() });
      const row = log.record({
        kind: 'clip',
        subjectId: `${item.source}:${item.sourceId}`,
        subjectTitle: item.title,
        decision: 'published',
        reasonCode: decision.reasonCode,
        reasonText: decision.reasonText,
        score: decision.score,
        engine: decision.engine,
        evidence: { ...decision.evidence, job: 'club_fill', club: clubRow.slug, source: item.source, via: kind },
        postId: result.postId,
      });
      summary.decisions.push({ id: row.id, subject: item.title, decision: 'published', reasonCode: decision.reasonCode, postId: result.postId });
    } catch (err) {
      summary.refused += 1;
      log.record({
        kind: 'clip',
        subjectId: `${item.source}:${item.sourceId}`,
        subjectTitle: item.title,
        decision: 'failed',
        reasonCode: 'publish_failed',
        reasonText: `Failed: it passed (score ${decision.score}) but publishing failed: ${String(err && err.message).slice(0, 200)}.`,
        score: decision.score,
        engine: decision.engine,
        evidence: { job: 'club_fill', club: clubRow.slug, error: String(err && err.message).slice(0, 300) },
      });
    }
  }

  const next = {
    ...counts,
    news: (counts.news || 0) + summary.news.published,
    channel: (counts.channel || 0) + summary.channel.published,
  };
  db.prepare('UPDATE clubs SET source_counts = ? WHERE id = ?').run(JSON.stringify(next), clubRow.id);

  if (summary.published || summary.news.fetched) {
    log.record({
      kind: 'run',
      subjectId: `club:${clubRow.slug}`,
      subjectTitle: clubRow.name,
      decision: summary.published ? 'published' : 'quiet',
      reasonCode: 'club_fill',
      reasonText: `${clubRow.name}: its own Google News query returned ${summary.news.fetched} fresh item(s) and its channel ${summary.channel.fetched}; ${summary.published} published, ${summary.refused} refused${summary.channel.skipped ? `, channel skipped (${summary.channel.skipped})` : ''}. The page is filled from outside, not from users.`,
      engine: 'rules',
      evidence: { job: 'club_fill', club: clubRow.slug, news: summary.news, channel: summary.channel, unitsSpent: summary.unitsSpent },
    });
  }

  return summary;
}

/**
 * The clubs that should be refreshed next: the ones whose own sources are the
 * stalest, a few per cycle, so every club is pulled on its own schedule without
 * any one cycle spending the whole quota.
 */
function dueClubs({ now = Date.now(), limit = 4 } = {}) {
  return db
    .prepare(
      `SELECT * FROM clubs WHERE status != 'retired'
       ORDER BY COALESCE(last_news_at, '1970-01-01') ASC, COALESCE(last_channel_at, '1970-01-01') ASC
       LIMIT ?`
    )
    .all(limit);
}

/** The clubs that actually appear beside this one, with how often. */
function relatedClubs(clubRow, { limit = 3 } = {}) {
  const rows = db
    .prepare(
      `SELECT m2.club_id AS id, COUNT(*) AS n
       FROM club_mentions m1
       JOIN club_mentions m2 ON m2.post_id = m1.post_id AND m2.club_id != m1.club_id
       WHERE m1.club_id = ?
       GROUP BY m2.club_id
       ORDER BY n DESC, m2.club_id
       LIMIT 20`
    )
    .all(clubRow.id);

  const picked = [];
  for (const row of rows) {
    const club = db.prepare('SELECT * FROM clubs WHERE id = ?').get(row.id);
    if (!club) continue;
    picked.push({
      id: club.id,
      slug: club.slug,
      name: club.name,
      initials: club.initials,
      colorPrimary: club.color_primary,
      reason: `appears beside it in ${row.n} item(s)`,
    });
    if (picked.length >= limit) break;
  }

  // Nothing has been written about it beside another club yet. The competition is
  // still a better suggestion than alphabetical order, and the reason says which.
  if (!picked.length && clubRow.league) {
    const same = db
      .prepare(
        `SELECT * FROM clubs WHERE league = ? AND id != ? AND status != 'retired'
         ORDER BY item_count DESC, name LIMIT ?`
      )
      .all(clubRow.league, clubRow.id, limit);
    for (const club of same) {
      picked.push({
        id: club.id,
        slug: club.slug,
        name: club.name,
        initials: club.initials,
        colorPrimary: club.color_primary,
        reason: `same competition (${leagueLabel(clubRow.league)})`,
      });
    }
  }
  return picked;
}

/**
 * A club page: the club's own items first, then our users, then its people, then
 * its competition, then suggested sport. Never empty while the desk has anything
 * sport-shaped, and never padded with something it cannot name.
 */
async function page(clubRow, { viewerId = null, limit = PAGE.target, fill = true } = {}) {
  // A page aims for PAGE.target however many the caller asks for: asking for 40
  // should not make a short page look like a failed one.
  const want = Math.max(1, Math.min(Number(limit) || PAGE.target, PAGE.target));
  const ownLimit = Math.min(PAGE.maxOwn, want);
  let ownRaw = feedRows(clubRow.id, { limit: ownLimit });
  let filled = null;
  // Short, and its own sources are due: pull them. This is what makes a page
  // non-empty even when nobody in the app has written about the club today.
  if (fill && ownRaw.length < Math.min(ownLimit, PAGE.maxOwn)) {
    const due = hoursAgo(clubRow.last_news_at, Date.now()) * 3600 >= require('./config').quota.clubNewsIntervalSeconds;
    if (due) {
      filled = await fillFromSources(clubRow, { now: Date.now() });
      if (filled.published > 0) {
        const fresh = db.prepare('SELECT * FROM clubs WHERE id = ?').get(clubRow.id);
        clubRow = fresh || clubRow;
        ownRaw = feedRows(clubRow.id, { limit: ownLimit });
      }
    }
  }
  const hasMoreOwn = ownRaw.length > ownLimit;
  const own = hasMoreOwn ? ownRaw.slice(0, ownLimit) : ownRaw;

  const items = own.map((row) =>
    itemFor(row, 'own', `tagged to ${clubRow.name}`, { fresh: isFresh(row.decided_at) })
  );
  const seen = new Set(items.map((item) => item.id));
  const counts = { own: items.length, ownFresh: items.filter((i) => i.clubContext.fresh).length, user: 0, related: 0, suggested: 0 };

  if (items.length < want) {
    for (const row of userRows(clubRow, { limit: Math.min(PAGE.maxUser, want - items.length), exclude: seen })) {
      items.push(itemFor(row, 'user', 'a user in the app wrote about it', { club: tagOf(clubRow), fresh: isFresh(row.created_at) }));
      seen.add(row.id);
      counts.user += 1;
    }
  }

  if (items.length < want) {
    const people = peopleRows(clubRow, { limit: Math.min(PAGE.maxRelated, want - items.length), exclude: seen });
    for (const row of people.rows) {
      items.push(
        itemFor(row, 'related', `mentions ${row.peopleName}, who appears in ${row.peopleCount} of the club's items`, {
          fresh: isFresh(row.decided_at),
        })
      );
      seen.add(row.id);
      counts.related += 1;
    }
  }

  if (items.length < want) {
    for (const row of leagueRows(clubRow, { limit: Math.min(PAGE.maxRelated, want - items.length), exclude: seen })) {
      items.push(
        itemFor(row, 'suggested', `same competition (${leagueLabel(clubRow.league)})${row.other_club ? `, about ${row.other_club}` : ''}`, {
          fresh: isFresh(row.decided_at),
        })
      );
      seen.add(row.id);
      counts.suggested += 1;
    }
  }

  if (items.length < want) {
    for (const row of sportRows(clubRow, { limit: Math.min(PAGE.maxSuggested, want - items.length), exclude: seen })) {
      items.push(itemFor(row, 'suggested', 'sport from the desk, not about this club', { fresh: isFresh(row.decided_at) }));
      seen.add(row.id);
      counts.suggested += 1;
    }
  }

  return {
    items,
    filled,
    counts: {
      ...counts,
      total: items.length,
      wanted: want,
      // Said out loud rather than papered over: the page could not be filled.
      shortfall: items.length < want,
      ownTotal: db.prepare(`SELECT COUNT(*) AS n FROM worker_clips c WHERE c.club_id = ? AND ${DESK_ITEM}`).get(clubRow.id).n,
    },
    nextCursor: hasMoreOwn ? encodeCursor({ c: own[own.length - 1].decided_at, i: own[own.length - 1].clip_id }) : null,
  };
}

/** The club's items alone, cursor paginated, in exactly the shape /feed returns. */
function feed(clubId, { viewerId = null, limit = 20, cursor = null } = {}) {
  const rows = feedRows(clubId, { limit, cursor });
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1];
  return {
    items: pageRows.map((row) => itemFor(row, 'own', 'tagged to the club', { fresh: isFresh(row.decided_at) })),
    nextCursor: hasMore && last ? encodeCursor({ c: last.decided_at, i: last.clip_id }) : null,
  };
}

function follow(clubId, userId, on) {
  if (on) {
    db.prepare('INSERT OR IGNORE INTO club_follows (club_id, user_id, created_at) VALUES (?, ?, ?)').run(
      clubId,
      userId,
      new Date().toISOString()
    );
  } else {
    db.prepare('DELETE FROM club_follows WHERE club_id = ? AND user_id = ?').run(clubId, userId);
  }
  return { following: Boolean(on), followerCount: followerCount(clubId) };
}

module.exports = {
  BAR,
  ensureClubs,
  observe,
  observeItem,
  reconcile,
  list,
  resolve,
  clubJson,
  page,
  feed,
  fillFromSources,
  dueClubs,
  userPostCount,
  relatedClubs,
  learnPeople,
  follow,
  tagOf,
};
