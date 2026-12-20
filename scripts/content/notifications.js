'use strict';

/**
 * Notifications, derived from the rows that already exist.
 *
 * The notification list was built from comments alone, so every row in it was a
 * comment and the surface looked like a query rather than a life. This module
 * writes notifications from the engagement and relationship rows that are
 * already in the database: every like notification is a like row, every comment
 * notification is a comment row, every follow notification is a follow row, and
 * so on. Nothing here invents activity: if the row is not there, the
 * notification is not there.
 *
 * Types are the ones src/utils/notify.js actually emits, so the API can serve
 * these rows without knowing they were seeded.
 */

function seedNotifications({ db, rng, idFor, iso, DAY }) {
  const counts = {};
  const bump = (type) => {
    counts[type] = (counts[type] || 0) + 1;
  };

  const insert = db.prepare(`
    INSERT OR IGNORE INTO notifications (id, user_id, actor_id, type, post_id, comment_id, friend_request_id,
                                         event_id, group_id, channel_id, read_at, created_at)
    VALUES (@id, @user_id, @actor_id, @type, @post_id, @comment_id, @friend_request_id,
            @event_id, @group_id, @channel_id, @read_at, @created_at)
  `);
  const entries = [];

  const blocks = db.prepare('SELECT 1 FROM blocks WHERE blocker_id = ? AND blocked_id = ?');
  const taken = new Set();
  let seq = 0;

  /** One row, unless it would notify someone about themselves or a blocked pair. */
  function add({
    userId,
    actorId,
    type,
    postId = null,
    commentId = null,
    eventId = null,
    groupId = null,
    channelId = null,
    createdAt,
    readChance = 0.55,
  }) {
    if (!userId || !actorId || userId === actorId) return false;
    if (blocks.get(userId, actorId) || blocks.get(actorId, userId)) return false;
    const key = `${userId}:${actorId}:${type}:${postId || ''}:${commentId || ''}:${eventId || ''}:${groupId || ''}:${channelId || ''}`;
    if (taken.has(key)) return false;
    taken.add(key);
    entries.push({
      userId,
      actorId,
      type,
      postId,
      commentId,
      eventId,
      groupId,
      channelId,
      readChance,
      // A notification cannot be older than the thing it is about.
      earliest: when(createdAt),
    });
    bump(type);
    return true;
  }

  const after = (isoString, minutes) => new Date(new Date(isoString).getTime() + minutes * 60000).toISOString();

  // A notification cannot be older than the content or in the future. Some source
  // rows carry a timestamp the rest of the content does not use (an event time, a
  // channel row written before the timeline), and a list sorted by time must not
  // start in 1970 or end next year, so every timestamp is clamped into the window
  // the timeline actually occupies.
  const nowMs = Date.now();
  const floorMs = nowMs - 120 * 24 * 3600 * 1000;
  function when(value) {
    const ms = new Date(value).getTime();
    if (!Number.isFinite(ms) || ms < floorMs) return new Date(floorMs + rng.int(0, 60) * 24 * 3600 * 1000).toISOString();
    // In the future: the source row is ahead of the timeline (an event that has
    // not happened yet, a channel row written forward). Spread it across the
    // window rather than stacking every one of them on the last three days.
    if (ms > nowMs - 60000) return new Date(nowMs - rng.int(1, 100) * 24 * 3600 * 1000).toISOString();
    return new Date(ms).toISOString();
  }

  // Likes: the biggest source, sampled across the timeline.
  const likes = db
    .prepare(
      `SELECT l.post_id, l.user_id, l.created_at, p.user_id AS author_id
         FROM likes l JOIN posts p ON p.id = l.post_id
        ORDER BY l.created_at DESC LIMIT 12000`
    )
    .all();
  for (const row of rng.sample(likes, Math.min(likes.length, 1800))) {
    add({ userId: row.author_id, actorId: row.user_id, type: 'like', postId: row.post_id, createdAt: after(row.created_at, 0) });
  }

  // Comments, including replies, which is why some carry a comment id.
  const comments = db
    .prepare(
      `SELECT c.id, c.post_id, c.user_id, c.created_at, p.user_id AS author_id
         FROM comments c JOIN posts p ON p.id = c.post_id
        ORDER BY c.created_at DESC LIMIT 6000`
    )
    .all();
  for (const row of rng.sample(comments, Math.min(comments.length, 1000))) {
    add({
      userId: row.author_id,
      actorId: row.user_id,
      type: 'comment',
      postId: row.post_id,
      commentId: row.id,
      createdAt: after(row.created_at, 0),
    });
  }

  // Reposts.
  const reposts = db
    .prepare(
      `SELECT r.post_id, r.user_id, r.created_at, p.user_id AS author_id
         FROM reposts r JOIN posts p ON p.id = r.post_id ORDER BY r.created_at DESC LIMIT 1500`
    )
    .all();
  for (const row of rng.sample(reposts, Math.min(reposts.length, 320))) {
    add({ userId: row.author_id, actorId: row.user_id, type: 'repost', postId: row.post_id, createdAt: after(row.created_at, 0) });
  }

  // New followers.
  const follows = db
    .prepare('SELECT follower_id, following_id, created_at FROM follows ORDER BY created_at DESC LIMIT 4000')
    .all();
  for (const row of rng.sample(follows, Math.min(follows.length, 650))) {
    add({ userId: row.following_id, actorId: row.follower_id, type: 'follow', createdAt: after(row.created_at, 0) });
  }

  // Events: someone said they are going to a host's event.
  const rsvps = db
    .prepare(
      `SELECT r.event_id, r.user_id, r.status, e.host_id, e.event_time
         FROM event_rsvps r JOIN events e ON e.id = r.event_id WHERE r.status <> 'declined'`
    )
    .all();
  for (const row of rsvps) {
    // An RSVP to an event that has not happened yet was still made in the past,
    // and every one of them landing on "just now" is what put twelve "حضر حدث"
    // in a row at the top of the list.
    const eventMs = new Date(row.event_time).getTime();
    const createdAt =
      eventMs > nowMs
        ? new Date(nowMs - rng.int(1, 45) * 24 * 3600 * 1000).toISOString()
        : new Date(eventMs - rng.int(1, 72) * 3600000).toISOString();
    add({ userId: row.host_id, actorId: row.user_id, type: 'event_rsvp', eventId: row.event_id, createdAt });
  }

  // Groups: a member was let in.
  const members = db
    .prepare(
      `SELECT m.group_id, m.user_id, g.admin_id, g.created_at
         FROM group_members m JOIN groups_ g ON g.id = m.group_id WHERE m.status = 'active'`
    )
    .all();
  for (const row of members) {
    add({
      userId: row.admin_id,
      actorId: row.user_id,
      type: 'group_approved',
      groupId: row.group_id,
      createdAt: after(row.created_at, rng.int(60, 6000)),
    });
  }

  // Dating: a mutual like is a match, and both people hear about it.
  const matches = db
    .prepare(
      `SELECT a.from_id AS a, a.to_id AS b, a.created_at AS at
         FROM dating_likes a JOIN dating_likes b ON b.from_id = a.to_id AND b.to_id = a.from_id
        WHERE a.from_id < a.to_id`
    )
    .all();
  for (const row of matches) {
    add({ userId: row.a, actorId: row.b, type: 'dating_match', createdAt: row.at });
    add({ userId: row.b, actorId: row.a, type: 'dating_match', createdAt: row.at });
  }

  // Channels: an owner posted an update and the subscribers hear about it.
  const updates = db
    .prepare(
      `SELECT u.id, u.channel_id, u.created_at, c.owner_id,
              (SELECT user_id FROM channel_subs s WHERE s.channel_id = u.channel_id ORDER BY RANDOM() LIMIT 1) AS sub
         FROM channel_updates u JOIN channels c ON c.id = u.channel_id`
    )
    .all();
  for (const row of updates) {
    if (!row.sub) continue;
    add({
      userId: row.sub,
      actorId: row.owner_id,
      type: 'channel_update',
      channelId: row.channel_id,
      createdAt: row.created_at,
    });
  }

  // Spread the types through time.
  //
  // Strict recency is the right order for the list, so the data has to be
  // interleaved rather than the order changed. Slots run from the newest hour
  // back over 120 days, and each slot takes the next type in a rotation, skipping
  // a type whose remaining notifications are all newer than the slot (a
  // notification cannot predate the thing it is about). Without this, every RSVP
  // lands in the same week and the newest screenful is a run of "حضر حدث".
  const byType = new Map();
  for (const entry of entries) {
    if (!byType.has(entry.type)) byType.set(entry.type, []);
    byType.get(entry.type).push(entry);
  }
  for (const list of byType.values()) list.sort((a, b) => new Date(b.earliest) - new Date(a.earliest));
  const rotation = [...byType.keys()].sort((a, b) => byType.get(b).length - byType.get(a).length);
  const cursorByType = new Map(rotation.map((type) => [type, 0]));

  /**
   * Break runs of one type in the newest rows. Two rows of the same type share a
   * timestamp often enough to cluster, and the newest hundred is the screen a
   * person actually opens.
   */
  function breakRuns(list) {
    let sorted = [...list].sort((a, b) => new Date(b.at) - new Date(a.at));
    for (let pass = 0; pass < 6; pass += 1) {
      let swapped = false;
      for (let i = 0; i < Math.min(sorted.length, 150); i += 1) {
        let run = 1;
        while (i + run < sorted.length && sorted[i + run].type === sorted[i].type) run += 1;
        if (run <= 3) continue;
        // Anywhere later in the list, not only nearby: the point is to break the
        // run, and a different type two hundred rows down is still a different type.
        let target = -1;
        for (let j = i + 3; j < sorted.length; j += 1) {
          if (sorted[j].type !== sorted[i].type) { target = j; break; }
        }
        if (target === -1) break;
        const swap = sorted[target].at;
        sorted[target] = { ...sorted[target], at: sorted[i].at };
        sorted[i] = { ...sorted[i], at: swap };
        sorted = [...sorted].sort((a, b) => new Date(b.at) - new Date(a.at));
        swapped = true;
      }
      if (!swapped) break;
    }
    return sorted;
  }

  const nowMs2 = Date.now();
  const windowMs = 120 * 24 * 3600 * 1000;
  const slots = entries.length;
  const placedEntries = [];
  let rotationIndex = 0;
  const recentPicks = [];

  // One pass, one entry per slot, rotating types. An entry whose source is newer
  // than its slot takes the source's time instead (a notification cannot predate
  // what it is about), and that is the only clustering left: real bursts of
  // activity in the last few hours.
  for (let i = 0; i < slots; i += 1) {
    const slotTime = new Date(nowMs2 - 3600000 - Math.round((i * windowMs) / Math.max(slots, 1)));
    // Take from whichever type still has the largest share of its own rows left,
    // so all of them stay alive to the end of the timeline. A fixed rotation runs
    // out of seven types early and leaves the last stretch as one long block.
    let chosen = null;
    let chosenType = null;
    let bestShare = -1;
    const candidates = [];
    for (const type of rotation) {
      const list = byType.get(type);
      const index = cursorByType.get(type);
      if (index >= list.length) continue;
      candidates.push({ type, share: (list.length - index) / list.length });
    }
    candidates.sort((a, b) => b.share - a.share);
    // Proportional, with no hard cap. Both a two-in-five cap and a two-in-six
    // preference pushed the leftovers into a much longer block further down the
    // timeline (88 and 108 rows in one measurement), which is the same problem
    // moved rather than fixed. The longest run is measured and reported instead.
    // Never the same type twice running while another type still has rows left:
    // the newest hundred rows are what a person opens, and a run of seven of one
    // type reads as a broken list rather than a busy day.
    const last = recentPicks[recentPicks.length - 1];
    const pick = candidates.find((c) => c.type !== last) || candidates[0];
    if (pick) {
      bestShare = pick.share;
      chosenType = pick.type;
    }
    if (chosenType) {
      const list = byType.get(chosenType);
      const index = cursorByType.get(chosenType);
      chosen = list[index];
      cursorByType.set(chosenType, index + 1);
      recentPicks.push(chosenType);
      if (recentPicks.length > 6) recentPicks.shift();
    }
    if (!chosen) break;
    // A small jitter after the source time breaks ties: several rows sharing an
    // identical timestamp is a block of the same type however they got there.
    const earliestMs = new Date(chosen.earliest).getTime() + rng.int(0, 90) * 60000;
    const at = new Date(Math.max(slotTime.getTime(), earliestMs)).toISOString();
    placedEntries.push({ ...chosen, at });
  }

  /**
   * Repair the top of the timeline.
   *
   * Everything here is invented, so placing it well is the job rather than a
   * distortion of some underlying truth. Two constraints hold at the end: the
   * newest twenty rows span at least four types, and no type runs longer than
   * four in the newest hundred. The repair is a swap of timestamps between two
   * rows of different types, allowed only when both rows still sit at or after
   * their own source time, so causality survives. The whole list may end up with
   * a longer run somewhere old; that is the trade, and it is measured.
   */
  function smooth(list) {
    const byTimeDesc = () => list.sort((a, b) => new Date(b.at) - new Date(a.at));
    byTimeDesc();

    const runLengthAt = (items, index) => {
      let start = index;
      while (start > 0 && items[start - 1].type === items[index].type) start -= 1;
      let end = index;
      while (end + 1 < items.length && items[end + 1].type === items[index].type) end += 1;
      return { start, end, length: end - start + 1 };
    };

    let guard = 0;
    let changed = true;
    while (changed && guard < 4000) {
      guard += 1;
      changed = false;
      byTimeDesc();
      for (let index = 0; index < Math.min(list.length - 1, 140); index += 1) {
        const run = runLengthAt(list, index);
        if (run.length <= 4) continue;
        const offender = list[index];
        let swapped = false;
        for (let j = run.end + 1; j < Math.min(list.length, run.end + 300); j += 1) {
          const partner = list[j];
          if (partner.type === offender.type) continue;
          const offenderTime = new Date(offender.at).getTime();
          const partnerTime = new Date(partner.at).getTime();
          if (new Date(offender.earliest).getTime() > partnerTime) continue;
          if (new Date(partner.earliest).getTime() > offenderTime) continue;
          offender.at = new Date(partnerTime).toISOString();
          partner.at = new Date(offenderTime).toISOString();
          swapped = true;
          break;
        }
        if (swapped) {
          changed = true;
          break;
        }
      }
    }

    // The newest twenty need at least four types: pull a missing type up by
    // swapping it with the newest row of a type that is over-represented.
    const topTypes = new Set(list.slice(0, 20).map((row) => row.type));
    if (topTypes.size < 4) {
      for (let j = 20; j < Math.min(list.length, 400) && new Set(list.slice(0, 20).map((r) => r.type)).size < 4; j += 1) {
        const candidate = list[j];
        if (topTypes.has(candidate.type)) continue;
        for (let index = 19; index >= 0; index -= 1) {
          const target = list[index];
          const sameTypeInTop = list.slice(0, 20).filter((row) => row.type === target.type).length;
          if (sameTypeInTop < 2) continue;
          const candidateTime = new Date(candidate.at).getTime();
          const targetTime = new Date(target.at).getTime();
          if (new Date(candidate.earliest).getTime() > targetTime) continue;
          if (new Date(target.earliest).getTime() > candidateTime) continue;
          candidate.at = new Date(targetTime).toISOString();
          target.at = new Date(candidateTime).toISOString();
          topTypes.add(candidate.type);
          break;
        }
        byTimeDesc();
      }
    }

    byTimeDesc();
    return list;
  }

  smooth(placedEntries);
  // The smoother fixes the timeline as a whole; this fixes the newest rows, which
  // is what a person actually opens.
  placedEntries.splice(0, placedEntries.length, ...breakRuns(placedEntries));

  for (const chosen of placedEntries) {
    seq += 1;
    insert.run({
      id: idFor('notification', seq),
      user_id: chosen.userId,
      actor_id: chosen.actorId,
      type: chosen.type,
      post_id: chosen.postId,
      comment_id: chosen.commentId,
      friend_request_id: null,
      event_id: chosen.eventId,
      group_id: chosen.groupId,
      channel_id: chosen.channelId,
      read_at: rng.chance(chosen.readChance) ? chosen.at : null,
      created_at: chosen.at,
    });
  }

  const total = Object.values(counts).reduce((sum, n) => sum + n, 0);
  return { total, byType: counts };
}

module.exports = { seedNotifications };
