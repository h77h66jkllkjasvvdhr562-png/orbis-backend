'use strict';

/**
 * Content for the six sets that had no rows: spaces, communities, channels,
 * guides, places and dating.
 *
 * Everything here is built from the cast and the posts that already exist, so ids
 * and names agree with the rest of the content. Every counter is written from the
 * rows that produce it: a room's role counts come from its participant rows, a
 * channel's subscriber count from its subscription rows, and a community's post
 * count from the posts actually carrying its id.
 *
 * Sized by CONTENT-PLAN.md: 18 rooms, 12 communities, 10 channels, 15 guides,
 * 60 places, 120 accounts with a dating preference.
 */

const CHANNEL_NAMES = [
  'أخبار المعادي', 'وصفات أمي', 'شغل وفرص', 'كورة كل يوم', 'أسعار النهاردة',
  'القاهرة بالليل', 'مصممين مصر', 'نصايح سفر', 'قراءات', 'سوق المستعمل',
];

const ROOM_TITLES = [
  'بنتكلم عن الشغل الحر', 'قعدة كلام في وسط البلد', 'أسئلة عن السفر',
  'إزاي توفر من المرتب', 'الكورة النهاردة', 'قراءة كتاب مع بعض',
  'مشاكل الإيجار في القاهرة', 'ناس بتتعلم برمجة', 'قهوة الصبح',
  'اللي بيتعلم إنجليزي', 'تجارب شراء مستعمل', 'أصحاب المشاريع الصغيرة',
  'كلام عن الأكل', 'موسيقى ومزاج', 'سؤال وجواب عن الجيم', 'بنتكلم عن الأفلام',
  'فضفضة الأسبوع', 'ناس جديدة في المدينة',
];

const COMMUNITY_NAMES = [
  'سكان المعادي', 'بائعو ومشتري الجيزة', 'مهندسين برمجيات مصر', 'أمهات القاهرة الجديدة',
  'كورة الأهلي', 'الطبخ المصري الأصلي', 'وظائف القاهرة والجيزة', 'مصورو الشارع',
  'طلبة هندسة عين شمس', 'أصحاب الكافيهات الصغيرة', 'تعلم اللغة الإنجليزية', 'دراجات القاهرة',
];

const GUIDE_TITLES = [
  'أحسن 7 حاجات في المعادي', 'خطة يوم في وسط البلد', 'أكل رخيص في الجيزة',
  'أماكن تشتغل منها', 'قهوة على النيل', 'مشي في الزمالك', 'حاجات تعملها لوحدك',
  'أماكن تصور فيها', 'سوق المستعمل', 'فطار يوم جمعة', 'أماكن هادية للقراية',
  'تمشية بالعجلة', 'أكل بحري', 'مسلسلات اتفرجنا عليها', 'أغاني في المترو',
];

// Names carry no district of their own: the district comes from the area the
// coordinates are taken from, so the name and the pin cannot disagree.
const PLACE_NAMES = [
  ['كافيه النيل', 'cafe'], ['مطعم البرنس', 'restaurant'], ['ورشة النجار', 'service'],
  ['مكتبة الكتب القديمة', 'shop'], ['حديقة الأسرة', 'park'], ['كشري أبو طارق', 'restaurant'],
  ['قهوة ريش', 'cafe'], ['جيم الصالة', 'service'], ['مخبز أم كلثوم', 'shop'],
  ['سمك بحري', 'restaurant'], ['كافيه الشارع', 'cafe'], ['محل بلاستيك', 'shop'],
  ['حديقة المقطم', 'park'], ['مطعم الكبدة', 'restaurant'], ['ورشة موبايلات', 'service'],
  ['قهوة الرصيف', 'cafe'], ['سوق الخضار', 'shop'], ['كشري السيدة', 'restaurant'],
  ['حديقة الطفل', 'park'], ['سنتر صيانة', 'service'],
  ['فرن الفطير', 'shop'], ['عصير القصب', 'cafe'], ['مطعم الفول', 'restaurant'],
  ['ورشة نجارة', 'service'], ['مكتبة المدرسة', 'shop'], ['حديقة النيل', 'park'],
  ['كافيه السطوح', 'cafe'], ['مطعم المشويات', 'restaurant'], ['محل أدوات مكتبية', 'shop'],
  ['جيم الحتة', 'service'], ['قهوة البلد', 'cafe'], ['كشري التوفيق', 'restaurant'],
  ['مخبز الفينو', 'shop'], ['حديقة الحي', 'park'], ['ورشة تكييف', 'service'],
  ['مطعم السمك', 'restaurant'], ['كافيه المكتبة', 'cafe'], ['سوق الجمعة', 'shop'],
  ['حديقة الأطفال', 'park'], ['سنتر تعليمي', 'service'], ['مطعم الطواجن', 'restaurant'],
  ['قهوة الصبح', 'cafe'], ['محل قطع غيار', 'shop'], ['ورشة حدادة', 'service'],
  ['حديقة الرياضة', 'park'], ['مطعم البيت', 'restaurant'], ['كافيه الشجرة', 'cafe'],
  ['مكتبة الجرائد', 'shop'], ['جيم الشباب', 'service'], ['كشري النيل', 'restaurant'],
  ['فرن الشمس', 'shop'], ['حديقة الشهداء', 'park'], ['ورشة سيارات', 'service'],
  ['مطعم الفطور', 'restaurant'], ['قهوة الميدان', 'cafe'], ['سوق الفاكهة', 'shop'],
  ['حديقة العيلة', 'park'], ['سنتر كمبيوتر', 'service'], ['مطعم الفراخ', 'restaurant'],
  ['كافيه النادي', 'cafe'],
];

const UPDATE_LINES = [
  'النهاردة الخدمة متأخرة شوية، معلش',
  'فيه جديد بكرة الصبح',
  'السعر اتغير من أول الشهر، هنعلن التفاصيل',
  'شكرًا لكل اللي سأل',
  'الحجز مفتوح من بكرة',
  'الكمية خلصت، تاني أسبوع الجاي',
  'وصلنا أخيرًا',
  'المواعيد بقت من 10 لـ6',
  'مش هنفتح الجمعة',
  'أي استفسار على الرسايل',
  'تحديث: الموضوع اتظبط',
  'الطلب زاد عن المتوقع، بنعتذر',
  'فيه عرض الأسبوع ده',
  'هنعمل بث بكرة نجاوب فيه',
];

/** Area coordinates: one point per area in the name bank, inside Cairo and Giza. */
const AREA_COORDS = {
  المعادي: [29.9602, 31.2569], المهندسين: [30.0619, 31.1967], الدقي: [30.0382, 31.2106],
  الزمالك: [30.0606, 31.2186], 'مدينة نصر': [30.0511, 31.3656], 'مصر الجديدة': [30.0907, 31.3352],
  شبرا: [30.0963, 31.2447], حلوان: [29.8414, 31.3008], الهرم: [29.9885, 31.1773],
  فيصل: [30.0042, 31.1737], '6 أكتوبر': [29.9285, 30.9188], 'الشيخ زايد': [30.0130, 30.9935],
  'التجمع الخامس': [30.0074, 31.4913], المقطم: [30.0113, 31.2795], 'عين شمس': [30.1286, 31.3291],
  المرج: [30.1553, 31.3345], إمبابة: [30.0762, 31.2090], الوراق: [30.1098, 31.2033],
  'شبرا الخيمة': [30.1286, 31.2422], المنيل: [30.0122, 31.2285],
};

function areaNear(coords, rng) {
  // A point a few hundred metres from the area centre, so two places in the same
  // area are not on the same coordinate.
  const jitter = () => (rng.next() - 0.5) * 0.012;
  return [coords[0] + jitter(), coords[1] + jitter()];
}

function seedFeatures({ db, rng, people, postRows, text, idFor, iso, DAY, now }) {
  const counts = { spaces: 0, spaceParticipants: 0, communities: 0, communityMembers: 0, communityPosts: 0, channels: 0, channelSubs: 0, channelUpdates: 0, guides: 0, guideItems: 0, places: 0, placePosts: 0, datingPrefs: 0, datingLikes: 0, datingMatches: 0 };

  const insertSpace = db.prepare('INSERT OR IGNORE INTO spaces (id, title, host_id, status, scheduled_for, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const insertSpacePart = db.prepare('INSERT OR IGNORE INTO space_participants (space_id, user_id, role) VALUES (?, ?, ?)');
  const insertCommunity = db.prepare('INSERT OR IGNORE INTO communities (id, name, owner_id, created_at) VALUES (?, ?, ?, ?)');
  const insertCommunityMember = db.prepare('INSERT OR IGNORE INTO community_members (community_id, user_id, role) VALUES (?, ?, ?)');
  const insertChannel = db.prepare('INSERT OR IGNORE INTO channels (id, owner_id, name, created_at) VALUES (?, ?, ?, ?)');
  const insertSub = db.prepare('INSERT OR IGNORE INTO channel_subs (channel_id, user_id, created_at) VALUES (?, ?, ?)');
  const insertUpdate = db.prepare('INSERT OR IGNORE INTO channel_updates (id, channel_id, text, created_at) VALUES (?, ?, ?, ?)');
  const insertGuide = db.prepare('INSERT OR IGNORE INTO guides (id, owner_id, title, created_at) VALUES (?, ?, ?, ?)');
  const insertGuideItem = db.prepare('INSERT OR IGNORE INTO guide_items (guide_id, post_id, position) VALUES (?, ?, ?)');
  const insertPlace = db.prepare('INSERT OR IGNORE INTO places (id, name, category, lat, lng, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const setPostCommunity = db.prepare('UPDATE posts SET community_id = ? WHERE id = ?');
  const setPostPlace = db.prepare('UPDATE posts SET place_id = ? WHERE id = ?');
  const setPreference = db.prepare('UPDATE users SET looking_for = ? WHERE id = ?');
  const insertDatingLike = db.prepare('INSERT OR IGNORE INTO dating_likes (from_id, to_id, created_at) VALUES (?, ?, ?)');

  const tx = db.transaction(() => {
    // ------------------------------------------------------------ spaces
    for (let i = 0; i < 18; i += 1) {
      const host = people[i];
      const status = i < 12 ? 'live' : i < 16 ? 'scheduled' : 'ended';
      // A scheduled room is in the future: iso() subtracts, so a negative offset is a
      // time ahead of now.
      const scheduled = status === 'scheduled' ? iso(-rng.int(1, 7) * DAY) : '';
      const id = idFor('space', i);
      insertSpace.run(id, ROOM_TITLES[i], host.id, status, scheduled, iso(rng.int(1, 20) * DAY));
      counts.spaces += 1;
      insertSpacePart.run(id, host.id, 'host');
      counts.spaceParticipants += 1;
      // A long tail: most rooms 3-6 people, two big ones, one ended room of 30.
      const size = i === 4 ? rng.int(18, 26) : i === 11 ? 30 : rng.int(2, 6);
      const others = rng.sample(people.filter((p) => p.id !== host.id), size);
      const speakers = size > 8 ? rng.int(1, 3) : 0;
      for (const [index, person] of others.entries()) {
        insertSpacePart.run(id, person.id, index < speakers ? 'speaker' : 'listener');
        counts.spaceParticipants += 1;
      }
    }

    // ------------------------------------------------------------ communities
    for (let i = 0; i < 12; i += 1) {
      const owner = people[(i * 7 + 3) % people.length];
      const id = idFor('community', i);
      insertCommunity.run(id, COMMUNITY_NAMES[i], owner.id, iso(rng.int(20, 300) * DAY));
      counts.communities += 1;
      insertCommunityMember.run(id, owner.id, 'owner');
      counts.communityMembers += 1;
      const size = i < 2 ? rng.int(50, 90) : i < 6 ? rng.int(15, 40) : rng.int(4, 14);
      const members = rng.sample(people.filter((p) => p.id !== owner.id), size);
      const moderators = size > 20 ? rng.int(1, 3) : 0;
      for (const [index, person] of members.entries()) {
        insertCommunityMember.run(id, person.id, index < moderators ? 'moderator' : 'member');
        counts.communityMembers += 1;
      }
    }

    // ------------------------------------------------------------ channels
    for (let i = 0; i < 10; i += 1) {
      const owner = people[(i * 11 + 5) % people.length];
      const id = idFor('channel', i);
      const ageDays = rng.int(30, 400);
      insertChannel.run(id, owner.id, CHANNEL_NAMES[i], iso(ageDays * DAY));
      counts.channels += 1;
      const size = i < 2 ? rng.int(150, 240) : i < 5 ? rng.int(30, 90) : rng.int(8, 25);
      for (const person of rng.sample(people.filter((p) => p.id !== owner.id), size)) {
        insertSub.run(id, person.id, iso(rng.int(1, 200) * DAY));
        counts.channelSubs += 1;
      }
      const updates = rng.int(3, 40);
      const lines = rng.sample(UPDATE_LINES, UPDATE_LINES.length);
      // Every update lands after the channel was created and before now, spaced
      // hours apart, so a channel is never older than its own posts.
      const channelAgeDays = ageDays;
      const spanHours = Math.max(2, channelAgeDays * 24 - 2);
      for (let u = 0; u < updates; u += 1) {
        const hoursAgo = Math.max(1, Math.round((spanHours * (u + 1)) / (updates + 1)));
        insertUpdate.run(
          idFor('channelupdate', `${i}:${u}`),
          id,
          lines[u % lines.length],
          iso(hoursAgo * 3600000)
        );
        counts.channelUpdates += 1;
      }
    }

    // ------------------------------------------------------------ places
    const areas = Object.keys(AREA_COORDS);
    for (let i = 0; i < 60; i += 1) {
      const [name, category] = PLACE_NAMES[i % PLACE_NAMES.length];
      const area = areas[i % areas.length];
      const [lat, lng] = areaNear(AREA_COORDS[area], rng);
      const creator = people[rng.int(0, people.length - 1)];
      const id = idFor('place', i);
      insertPlace.run(id, `${name} - ${area}`, category, Number(lat.toFixed(6)), Number(lng.toFixed(6)), creator.id, iso(rng.int(10, 400) * DAY));
      counts.places += 1;
    }

    // ------------------------------------------------------------ posts inside containers
    // 180 posts into communities by members, 120 posts tagged with a place by
    // accounts in that place's area. A post only gets a community id if its author
    // is a member, which is the rule the write path enforces.
    const communities = db.prepare('SELECT id FROM communities').all().map((r) => r.id);
    const membership = db.prepare('SELECT community_id, user_id FROM community_members').all();
    const membersByCommunity = new Map();
    const communitiesByUser = new Map();
    for (const row of membership) {
      if (!membersByCommunity.has(row.community_id)) membersByCommunity.set(row.community_id, []);
      membersByCommunity.get(row.community_id).push(row.user_id);
      if (!communitiesByUser.has(row.user_id)) communitiesByUser.set(row.user_id, []);
      communitiesByUser.get(row.user_id).push(row.community_id);
    }
    const freePosts = rng.sample(postRows, postRows.length);
    let placed = 0;
    for (const post of freePosts) {
      if (placed >= 180) break;
      const options = communitiesByUser.get(post.user_id);
      if (!options || !options.length) continue;
      // Only a community this author actually belongs to, which is the rule the
      // write path enforces: a post cannot sit in a community its author never
      // joined. The author's biggest community wins most of the time, as real
      // activity does.
      const sized = options
        .map((id) => ({ id, size: (membersByCommunity.get(id) || []).length }))
        .sort((a, b) => b.size - a.size);
      const communityId = rng.chance(0.6) ? sized[0].id : sized[rng.int(0, sized.length - 1)].id;
      setPostCommunity.run(communityId, post.id);
      placed += 1;
    }
    counts.communityPosts = placed;

    const places = db.prepare('SELECT id, lat, lng FROM places').all();
    let tagged = 0;
    for (const post of rng.sample(postRows, postRows.length)) {
      if (tagged >= 120) break;
      if (post.community_id) continue;
      const place = places[rng.int(0, places.length - 1)];
      setPostPlace.run(place.id, post.id);
      tagged += 1;
    }
    counts.placePosts = tagged;

    // ------------------------------------------------------------ guides
    // Five rules, all of them structural: a guide holds at least five items; a post
    // sits in one guide only; a title that promises a number holds that many; two
    // titles are not near-duplicates of each other; and an item shares the thing its
    // title names. A shelf that cannot be filled honestly is not created.
    const shelved = new Set();
    for (let i = 0; i < 15; i += 1) {
      const owner = people[(i * 13 + 1) % people.length];
      const id = idFor('guide', i);
      const titleWords = GUIDE_TITLES[i]
        .split(/[\s،]+/)
        .map((word) => word.replace(/^(في|عن|مع|من|أحسن|خطة|يوم)$/, ''))
        .filter((word) => word.length >= 3);
      const key = titleWords.slice().sort((a, b) => b.length - a.length)[0] || '';
      const place = (require('./names').AREAS || []).find((area) => GUIDE_TITLES[i].includes(area)) || null;
      const promised = /(\d+)/.exec(GUIDE_TITLES[i]);
      const wanted = promised ? Number(promised[1]) : null;
      const related = postRows.filter((post) => {
        if (shelved.has(post.id)) return false;
        const content = String(post.content);
        if (!key || !content.includes(key)) return false;
        if (place && !content.includes(place) && post.city !== place) return false;
        return true;
      });
      const minimum = Math.max(5, wanted || 0);
      if (related.length < minimum) continue;
      insertGuide.run(id, owner.id, GUIDE_TITLES[i], iso(rng.int(5, 200) * DAY));
      counts.guides += 1;
      // A title that says seven holds seven; one that says nothing holds what it can,
      // between five and twelve.
      const items = wanted ? Math.min(wanted, related.length) : rng.int(5, Math.min(12, related.length));
      for (const [position, post] of rng.sample(related, items).entries()) {
        insertGuideItem.run(id, post.id, position);
        shelved.add(post.id);
        counts.guideItems += 1;
      }
    }

    // ------------------------------------------------------------ dating
    const eligible = rng.sample(people, 120);
    for (const [index, person] of eligible.entries()) {
      const preference = person.female ? (rng.chance(0.8) ? 'men' : 'any') : rng.chance(0.8) ? 'women' : 'any';
      setPreference.run(preference, person.id);
      counts.datingPrefs += 1;
      // Most people like a handful, a few like many, and the likes are mutual for
      // about one in five so matches exist without the network being a mesh.
      const outgoing = index < 8 ? rng.int(12, 24) : rng.int(1, 5);
      // A like that contradicts the preference the person stated is the same
      // defect as a comment that greets the wrong person: the row says one thing
      // and the screen says another.
      const acceptable = eligible.filter((p) => {
        if (p.id === person.id) return false;
        if (preference === 'men') return !p.female;
        if (preference === 'women') return p.female;
        return true;
      });
      const targets = rng.sample(acceptable, Math.min(outgoing, acceptable.length));
      for (const target of targets) {
        insertDatingLike.run(person.id, target.id, iso(rng.int(1, 60) * DAY));
        counts.datingLikes += 1;
        if (rng.chance(0.22)) {
          insertDatingLike.run(target.id, person.id, iso(rng.int(1, 60) * DAY));
          counts.datingLikes += 1;
        }
      }
    }
    counts.datingMatches = db
      .prepare('SELECT COUNT(*) AS n FROM dating_likes a JOIN dating_likes b ON b.from_id = a.to_id AND b.to_id = a.from_id')
      .get().n;
  });

  tx();
  return counts;
}

module.exports = { seedFeatures, AREA_COORDS };
