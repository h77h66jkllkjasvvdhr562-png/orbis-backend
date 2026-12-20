'use strict';

/**
 * Football clubs, as tags on the items the desk ingests.
 *
 * The catalogue below is a recognition dictionary, not a roster. It exists so a
 * club the desk has never seen written before is still recognised the first
 * time it appears; it is not a list of clubs that must have pages. Which clubs
 * get a page is decided by what keeps appearing in the items the desk actually
 * ingests, and a club that stops appearing stops being a page. See
 * clubstore.reconcile for the bar.
 *
 * Two rules shape this file.
 *
 * 1. No crests. A club's badge is a trademark nobody here has a licence for, and
 *    a Play review treats an unlicensed crest the way it treats any other
 *    borrowed logo. So a club is a name, two colours and two or three Arabic
 *    letters the server chose, because deriving initials in the app from a name
 *    that starts with "ال" gives "ال" for half the clubs.
 *
 * 2. One club per item, and none when nothing matches. Several of these names
 *    are ordinary Arabic words: الاتحاد is also "union", النصر is "victory",
 *    الرجاء is "please", الهلال is "crescent". So an alias can carry a guard:
 *    words that must be nearby, and words that rule it out. A headline about the
 *    European Union is not a story about Ittihad, and a tag that says so is
 *    worse than no tag.
 */

const CLUBS = [
  {
    slug: 'ahly',
    handles: ['AlAhly','AlAhlySC','AlAhlyOfficial','alahly'],
    league: 'egyptian-premier',
    name: 'الأهلي',
    nameLatin: 'Al Ahly',
    initials: 'أهل',
    colorPrimary: '#C8102E',
    colorSecondary: '#FFFFFF',
    aliases: [
      { term: 'الأهلي', unless: /السعودي|جدة/ },
      { term: 'الاهلي', unless: /السعودي|جدة/ },
      { term: 'المارد الأحمر' },
      { term: 'القلعة الحمراء' },
    ],
  },
  {
    slug: 'zamalek',
    handles: ['ZamalekSC','ZamalekOfficial','ZamalekClub','zamalek'],
    league: 'egyptian-premier',
    name: 'الزمالك',
    nameLatin: 'Zamalek',
    initials: 'زمل',
    colorPrimary: '#FFFFFF',
    colorSecondary: '#C8102E',
    aliases: [{ term: 'الزمالك' }, { term: 'القلعة البيضاء' }, { term: 'الفارس الأبيض' }],
  },
  {
    slug: 'pyramids',
    handles: ['PyramidsFCTV','PyramidsFC'],
    league: 'egyptian-premier',
    name: 'بيراميدز',
    nameLatin: 'Pyramids FC',
    initials: 'بير',
    colorPrimary: '#1B3A6B',
    colorSecondary: '#F2C200',
    aliases: [{ term: 'بيراميدز' }, { term: 'بيراميدز إف سي' }],
  },
  {
    slug: 'ismaily',
    handles: ['UCkTLxaHkF7zvr8EqKlWz9nQ'],
    league: 'egyptian-premier',
    name: 'الإسماعيلي',
    nameLatin: 'Ismaily',
    initials: 'إسم',
    colorPrimary: '#F2C200',
    colorSecondary: '#1B3A6B',
    aliases: [{ term: 'الإسماعيلي' }, { term: 'الاسماعيلي' }, { term: 'الدراويش' }],
  },
  {
    slug: 'hilal',
    handles: ['AlHilal','AlHilalSC','AlHilalSaudi','alhilal'],
    league: 'saudi-pro',
    name: 'الهلال',
    nameLatin: 'Al Hilal',
    initials: 'هلال',
    colorPrimary: '#0B4EA2',
    colorSecondary: '#FFFFFF',
    aliases: [{ term: 'الهلال', requires: /السعودي|الرياض|دوري|مباراة|الفريق|الزعيم|كأس/ }, { term: 'الزعيم' }],
  },
  {
    slug: 'nassr',
    handles: ['AlNassrSaudi','AlNassr'],
    league: 'saudi-pro',
    name: 'النصر',
    nameLatin: 'Al Nassr',
    initials: 'نصر',
    colorPrimary: '#F5C518',
    colorSecondary: '#0B3D91',
    aliases: [{ term: 'النصر', requires: /السعودي|الرياض|دوري|مباراة|الفريق|العالمي|كأس/ }, { term: 'العالمي' }],
  },
  {
    slug: 'ittihad',
    handles: ['ittihadclub'],
    league: 'saudi-pro',
    name: 'الاتحاد',
    nameLatin: 'Al Ittihad',
    initials: 'اتح',
    colorPrimary: '#F5C518',
    colorSecondary: '#111111',
    aliases: [
      { term: 'الاتحاد', requires: /السعودي|جدة|دوري|مباراة|الفريق|العميد|كأس/, unless: /الأوروبي|الاوروبي|الأفريقي|الافريقي|الدولي|السوفيتي|العربي|البرلمان/ },
      { term: 'العميد' },
    ],
  },
  {
    slug: 'raja',
    handles: ['RajaClubAthleticOfficiel'],
    league: 'botola',
    name: 'الرجاء',
    nameLatin: 'Raja Club Athletic',
    initials: 'رجا',
    colorPrimary: '#0B7A3B',
    colorSecondary: '#FFFFFF',
    aliases: [{ term: 'الرجاء', requires: /البيضاوي|المغربي|دوري|مباراة|الفريق|كأس|النسور/ }, { term: 'النسور', requires: /البيضاوي|المغرب/ }],
  },
  {
    slug: 'wydad',
    handles: ['WACofficiel'],
    league: 'botola',
    name: 'الوداد',
    nameLatin: 'Wydad Athletic Club',
    initials: 'ودا',
    colorPrimary: '#D62828',
    colorSecondary: '#FFFFFF',
    aliases: [{ term: 'الوداد' }],
  },
  {
    slug: 'esperance',
    handles: ['esperancesportivedetunis9155'],
    league: 'tunisian-ligue1',
    name: 'الترجي',
    nameLatin: 'Espérance Sportive de Tunis',
    initials: 'ترج',
    colorPrimary: '#D62828',
    colorSecondary: '#F5C518',
    aliases: [{ term: 'الترجي' }, { term: 'الدم والذهب' }],
  },
  {
    slug: 'real-madrid',
    handles: ['RealMadrid','RealMadridCF','realmadrid'],
    league: 'laliga',
    name: 'ريال مدريد',
    nameLatin: 'Real Madrid',
    initials: 'ريا',
    colorPrimary: '#FFFFFF',
    colorSecondary: '#FEBE10',
    aliases: [{ term: 'ريال مدريد' }, { term: 'الملكي' }, { term: 'الريال', requires: /مدريد|دوري|مباراة|الفريق|كأس|الدوري الإسباني/ }],
  },
  {
    slug: 'barcelona',
    handles: ['FCBarcelona','Barcelona','fcbarcelona'],
    league: 'laliga',
    name: 'برشلونة',
    nameLatin: 'FC Barcelona',
    initials: 'برش',
    colorPrimary: '#A50044',
    colorSecondary: '#004D98',
    aliases: [{ term: 'برشلونة' }, { term: 'البارسا' }, { term: 'البرسا' }, { term: 'بارسا' }],
  },
  {
    slug: 'liverpool',
    handles: ['LiverpoolFC','Liverpool','liverpoolfc'],
    league: 'epl',
    name: 'ليفربول',
    nameLatin: 'Liverpool',
    initials: 'ليف',
    colorPrimary: '#C8102E',
    colorSecondary: '#00B2A9',
    aliases: [{ term: 'ليفربول' }, { term: 'الريدز' }],
  },
];

const bySlug = new Map(CLUBS.map((club) => [club.slug, club]));

/**
 * Competitions, by the code stored on a club. A page that is short is topped up
 * from the rest of its league, so the code has to mean something to a reader:
 * the label is what the item note says.
 */
const LEAGUES = {
  'egyptian-premier': { name: 'الدوري المصري', nameLatin: 'Egyptian Premier League' },
  'saudi-pro': { name: 'دوري روشن السعودي', nameLatin: 'Saudi Pro League' },
  botola: { name: 'الدوري المغربي', nameLatin: 'Botola Pro' },
  'tunisian-ligue1': { name: 'الدوري التونسي', nameLatin: 'Tunisian Ligue 1' },
  laliga: { name: 'الدوري الإسباني', nameLatin: 'LaLiga' },
  epl: { name: 'الدوري الإنجليزي', nameLatin: 'Premier League' },
};

function leagueLabel(code) {
  return (LEAGUES[code] && LEAGUES[code].name) || '';
}

/** Every name a club answers to, which is what a user post is matched against. */
function aliasTerms(club) {
  const terms = new Set([club.name]);
  for (const alias of club.aliases || []) terms.add(alias.term);
  return [...terms].filter(Boolean);
}

// Words that look like a club in a sports headline and are not one. The list is
// short on purpose: it is the difference between "المنتخب" becoming a club page
// and being ignored.
const NOT_A_CLUB = new Set(
  [
    'المباراة', 'المباراه', 'الدوري', 'الدورى', 'الفريق', 'اللاعب', 'اللاعبين', 'المدرب', 'الهدف',
    'الاهداف', 'الأهداف', 'الملعب', 'الجماهير', 'البطولة', 'البطوله', 'الكاس', 'الكأس', 'المنتخب',
    'المنتخبات', 'الاتحاد', 'اللجنة', 'اللجنه', 'الوزارة', 'الوزاره', 'الشركة', 'الشركه', 'البنك',
    'النادي', 'النادى', 'الأهلي', 'الاهلي', 'الزمالك',
  ].map(normalise)
);

// A sports item is where a club name is worth extracting from. Outside sport, a
// capitalised Arabic noun is usually a place, a ministry or a company.
const SPORT_CONTEXT = /دوري|مباراة|مباراه|كأس|كاس|هدف|أهداف|اهداف|فوز|هزيمة|تعادل|ملعب|مدرب|لاعب|انتقال|تشكيلة|تشكيله|الدوري|الملاعب|كرة القدم|كرة اليد|الفريق/;

// The verbs that put a name in the subject or object seat of a football
// sentence. A name next to one of these is a team; a name anywhere else in a
// sports page is usually a person, a place or a ministry.
const CLUB_VERBS =
  /(?:يفوز|فاز|يهزم|هزم|يتعادل|تعادل|يتأهل|تأهل|يضم|ضم|يتعاقد|تعاقد|يستضيف|استضاف|يواجه|واجه|يخسر|خسر|يتصدر|تصدر|يلتقي|التقى|يستقبل|استقبل|يهبط|هبط|يصعد|صعد|يعلن|أعلن|يكتسح|اكتسح|يسقط|أسقط|يعبر|عبر|يطيح|أطاح|يبلغ|بلغ|يستعد|استعد|يدخل|دخل|يخرج|خرج|يقصي|أقصى)/;

// Words that sit in the same seat and are not clubs.
const STOPWORDS = new Set(
  [
    'الفريق', 'المنتخب', 'المنتخبات', 'اللاعب', 'اللاعبين', 'المدرب', 'الهدف', 'الأهداف', 'الاهداف',
    'المباراة', 'المباراه', 'الدوري', 'الدورى', 'الكأس', 'الكاس', 'البطولة', 'البطوله', 'الملعب',
    'الجماهير', 'اللجنة', 'اللجنه', 'الاتحاد', 'الوزارة', 'الوزاره', 'الشركة', 'الشركه', 'البنك',
    'الرياضة', 'الرياضه', 'وزير', 'رئيس', 'مدرب', 'لاعب', 'نجم', 'حكم', 'الحكم', 'المصري',
    'السعودي', 'المغربي', 'التونسي', 'الجزائري', 'الأوروبي', 'الافريقي', 'العربي', 'المونديال',
    'كأس', 'كاس', 'دوري', 'مباراة', 'مباراه', 'ملعب', 'فريق', 'منتخب', 'هدف', 'أهداف', 'اهداف',
  ].map(normalise)
);

const FOOTBALL_VERB_ANY = /يفوز|يهزم|يتعادل|يتأهل|يضم|يتعاقد|يستضيف|يواجه|يخسر|يتصدر|يلتقي|يستقبل|يكتسح|يسقط|يعبر|يطيح|يستعد|يقصي|فاز|هزم|تعادل|تأهل|التقى|خسر/;

function cleanCandidate(token) {
  return String(token || '')
    .replace(/^[«"'\(\[]+|[»"'\)\]،.:!?]+$/g, '')
    .replace(/^و(?=[\u0600-\u06FF]{3,})/, '')
    .trim();
}

/**
 * Candidate club names in one piece of text.
 *
 * Three sources, in falling order of confidence: a quoted name («زد»), the
 * subject of a football verb ("سموحة يفوز على..."), and the object of one
 * ("... على المصري"). Anything that is a common noun in the same seat is
 * dropped. Outside a football sentence nothing is extracted at all, because a
 * sports page is full of ministries and cities and none of them are clubs.
 */
function extractCandidates(text) {
  const raw = String(text || '');
  if (!FOOTBALL_VERB_ANY.test(raw)) return [];

  const names = new Set();

  for (const m of raw.matchAll(/[«"]([^»"]{2,30})[»"]/g)) {
    const name = cleanCandidate(m[1]);
    if (name) names.add(name);
  }

  const verb = CLUB_VERBS.exec(raw);
  if (verb) {
    const before = raw.slice(0, verb.index).trim().split(/\s+/).filter(Boolean);
    // The subject is the last one or two words before the verb.
    for (let take = 1; take <= 2 && take <= before.length; take += 1) {
      const name = cleanCandidate(before.slice(-take).join(' '));
      if (name) names.add(name);
    }
    const after = raw.slice(verb.index + verb[0].length);
    const objectMatch = /(?:على|أمام|امام|ضد|مع|إلى|الى)\s+([\u0600-\u06FF]+)/.exec(after);
    if (objectMatch) {
      const name = cleanCandidate(objectMatch[1]);
      if (name) names.add(name);
    }
  }

  // "ريال مدريد" also yields "مدريد"; keep the longer phrase and drop the tail.
  const list = [...names];
  const pruned = list.filter((name) => !list.some((other) => other !== name && other.endsWith(` ${name}`)));

  return pruned.filter((name) => {
    const flat = normalise(name);
    if (STOPWORDS.has(flat) || STOPWORDS.has(flat.replace(/^ال/, ''))) return false;
    if (NOT_A_CLUB.has(flat)) return false;
    const letters = flat.replace(/^ال/, '').replace(/\s+/g, '');
    if (letters.length < 3 || letters.length > 18) return false;
    if (!/[\u0600-\u06FF]/.test(letters)) return false;
    return true;
  });
}

/** Initials without the article: "الزمالك" gives "زمل", never "ال". */
function initialsFor(name) {
  const bare = normalise(name).replace(/^ال/, '').replace(/\s+/g, '');
  return bare.slice(0, 3);
}

/** A stable slug for a name nobody has seen before: letters, then a short hash. */
function slugFor(name) {
  const map = { ا: 'a', ب: 'b', ت: 't', ث: 'th', ج: 'j', ح: 'h', خ: 'kh', د: 'd', ذ: 'dh', ر: 'r', ز: 'z',
    س: 's', ش: 'sh', ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'a', غ: 'gh', ف: 'f', ق: 'q', ك: 'k', ل: 'l',
    م: 'm', ن: 'n', ه: 'h', و: 'w', ي: 'y', ء: '', ة: 'a' };
  const bare = normalise(name).replace(/^ال/, '');
  let latin = '';
  for (const ch of bare) latin += map[ch] !== undefined ? map[ch] : ch === ' ' ? '-' : '';
  latin = latin.replace(/-+/g, '-').replace(/^-|-$/g, '');
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) % 100000;
  return `${latin || 'club'}-${hash.toString(36)}`.slice(0, 40);
}

/** Two stable colours from the name, so a discovered club looks like itself every time. */
function colorsFor(name) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.codePointAt(0)) % 360;
  const primary = `hsl(${hash}, 62%, 38%)`;
  const secondary = `hsl(${(hash + 180) % 360}, 55%, 88%)`;
  return { primary: hslToHex(primary), secondary: hslToHex(secondary) };
}

function hslToHex(hsl) {
  const m = /hsl\((\d+), (\d+)%, (\d+)%\)/.exec(hsl);
  if (!m) return '#334155';
  const h = Number(m[1]) / 360;
  const s = Number(m[2]) / 100;
  const l = Number(m[3]) / 100;
  const hue = (p, q, t) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const r = Math.round(hue(p, q, h + 1 / 3) * 255);
  const g = Math.round(hue(p, q, h) * 255);
  const b = Math.round(hue(p, q, h - 1 / 3) * 255);
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

function normalise(text) {
  return String(text || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ');
}

/**
 * The club a piece of text is about, or null. One club, first match wins, and a
 * guard that fails leaves the item as general sport rather than forcing a tag.
 */
function matchClub(text) {
  const raw = String(text || '');
  const flat = normalise(raw);
  for (const club of CLUBS) {
    for (const alias of club.aliases) {
      if (!flat.includes(normalise(alias.term))) continue;
      if (alias.unless && alias.unless.test(raw)) continue;
      if (alias.requires && !alias.requires.test(raw)) continue;
      return club;
    }
  }
  return null;
}

/** The shape that rides on a feed item. Deliberately small: no image, ever. */
function tagOf(club) {
  if (!club) return null;
  return { id: club.slug, slug: club.slug, name: club.name, initials: club.initials, colorPrimary: club.colorPrimary };
}

module.exports = { CLUBS, LEAGUES, leagueLabel, aliasTerms, bySlug, matchClub, tagOf, normalise, extractCandidates, initialsFor, slugFor, colorsFor, NOT_A_CLUB, STOPWORDS, SPORT_CONTEXT };
