'use strict';

/**
 * What makes a clip Egyptian, Arab, or foreign to this feed.
 *
 * Three kinds of evidence, in falling order of strength:
 *   places   a city, governorate or country named in the text
 *   entities things people here recognise: clubs, dishes, institutions, festivals
 *   dialect  the way the sentence is written: أوي، بجد، مش، عشان
 *
 * The lists are not a classifier and they are not meant to be complete. They are
 * the evidence the log quotes back when it says why it took or refused a clip,
 * so every hit is a word a reader can find in the title. When the model driver
 * is configured it reads the same evidence and may disagree; it cannot invent a
 * hit that is not in the text, and the rules still decide the hard refusals.
 */

/** Strip harakat, tatweel and the alef/ya/ta-marbuta variants so matching is stable. */
function normalize(text) {
  return String(text || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

const EGYPT = {
  places: [
    'القاهره', 'الجيزه', 'الاسكندريه', 'المنصوره', 'اسيوط', 'طنطا', 'بورسعيد', 'السويس',
    'الاسماعيليه', 'اسوان', 'الاقصر', 'شرم الشيخ', 'الغردقه', 'العلمين', 'مرسي مطروح',
    'دمياط', 'الزقازيق', 'بنها', 'الفيوم', 'المنيا', 'سوهاج', 'قنا', 'التجمع الخامس',
    'مدينه نصر', 'المعادي', 'المهندسين', 'وسط البلد', 'مصر الجديده', '6 اكتوبر',
    'الشيخ زايد', 'الهرم', 'فيصل', 'شبرا', 'حلوان', 'العاصمه الاداريه', 'الدلتا',
    'الصعيد', 'سيناء', 'الاسكندريه',
  ],
  entities: [
    'الاهلي', 'الزمالك', 'بيراميدز', 'المنتخب المصري', 'الدوري المصري', 'الكشري',
    'الفطير المشلتت', 'الملوخيه', 'الفته', 'الحواوشي', 'ام كلثوم', 'عبد الحليم',
    'الازهر', 'رمضان', 'عيد الفطر', 'المترو', 'التوك توك', 'الجنيه المصري', 'مصر',
    'القناه السادسه', 'العاصمه', 'النيابه', 'مجلس النواب',
  ],
  dialect: [
    'اوي', 'خالص', 'بجد', 'جامد', 'ايه', 'مش', 'عشان', 'اللي', 'بتاع', 'كده', 'كدا',
    'دلوقتي', 'يلا', 'مفيش', 'خلاص', 'ده', 'دي', 'هعمل', 'هروح', 'حاجه', 'زي', 'بقي',
    'عايز', 'عاوز', 'طب', 'كمان', 'شويه', 'حلو', 'وحش', 'معلش', 'اهو',
  ],
};

const ARAB = {
  places: [
    'السعوديه', 'الرياض', 'جده', 'مكه', 'المدينه', 'الدمام', 'ابها', 'الامارات', 'دبي',
    'ابوظبي', 'الشارقه', 'الكويت', 'الدوحه', 'قطر', 'البحرين', 'المنامه', 'عمان',
    'مسقط', 'الاردن', 'عمان', 'بيروت', 'لبنان', 'دمشق', 'سوريا', 'بغداد', 'العراق',
    'الدار البيضاء', 'الرباط', 'المغرب', 'تونس', 'الجزائر', 'طرابلس', 'ليبيا',
    'الخرطوم', 'السودان', 'صنعاء', 'عدن', 'اليمن', 'غزه', 'فلسطين', 'القدس', 'رام الله',
  ],
  entities: [
    'الخليج', 'الوطن العربي', 'الشام', 'المغرب العربي', 'كاس الخليج', 'دوري روشن',
    'الهلال', 'النصر', 'الاتحاد', 'مهرجان جده', 'موسم الرياض', 'اكسبو', 'كاس العرب',
    'الخط العربي', 'القهوه العربيه',
  ],
  dialect: ['شو', 'هلق', 'هيك', 'منيح', 'كتير', 'وين', 'شلون', 'شنو', 'وايد', 'زين', 'چذي'],
};

// Markers that a clip is about somewhere else. They only count when the text is
// mostly not Arabic: an Arabic clip about a foreign league is still something a
// person here can watch, and the dialect is the stronger signal.
const FOREIGN = [
  'nba', 'nfl', 'mlb', 'nhl', 'super bowl', 'premier league', 'taylor swift', 'mrbeast',
  'iphone', 'elon musk', 'bitcoin', 'crypto', 'openai', 'grammy', 'oscars', 'netflix',
  'box office', 'black friday', 'prime day', 'world cup qualifier', 'f1', 'ufc',
];

const NORM = {
  egypt: {
    places: EGYPT.places.map(normalize),
    entities: EGYPT.entities.map(normalize),
    dialect: EGYPT.dialect.map(normalize),
  },
  arab: {
    places: ARAB.places.map(normalize),
    entities: ARAB.entities.map(normalize),
    dialect: ARAB.dialect.map(normalize),
  },
};

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Whole-word matching, not substring. Arabic is written without spaces inside a
 * word, so "ده" sits inside "جده" and "اللي" sits inside "الليل": substring
 * matching called a Jeddah festival Egyptian because of two contractions it had
 * not actually seen. A hit has to be a word of its own.
 */
function hitsIn(text, terms) {
  const found = [];
  for (const term of terms) {
    if (!term) continue;
    if (term.includes(' ')) {
      if (text.includes(term)) found.push(term);
      continue;
    }
    const re = new RegExp(`(^|[^\\u0600-\\u06FF0-9])${escapeRegExp(term)}([^\\u0600-\\u06FF0-9]|$)`);
    if (re.test(text) && !found.includes(term)) found.push(term);
  }
  return found;
}

const ARABIC_LETTERS = /[\u0600-\u06FF]/g;
const LATIN_LETTERS = /[A-Za-z]/g;

function scriptMix(text) {
  const arabic = (text.match(ARABIC_LETTERS) || []).length;
  const latin = (text.match(LATIN_LETTERS) || []).length;
  const total = arabic + latin;
  return { arabic, latin, arabicRatio: total === 0 ? 0 : arabic / total };
}

/**
 * @returns {{
 *   verdict: 'egypt'|'arab'|'global'|'unknown',
 *   confidence: 'high'|'medium'|'language'|'none',
 *   score: number,
 *   arabicRatio: number,
 *   hits: {egypt: string[], arab: string[], foreign: string[]}
 * }}
 */
function analyse(input) {
  const raw = typeof input === 'string' ? input : [input.title, input.description, input.creatorName].filter(Boolean).join(' ');
  const text = normalize(raw);
  // The script mix is measured on the headline, because the rule it feeds is
  // about the headline. A description carries URLs, Latin outlet names and
  // tracking parameters, and measuring those drowned two perfectly Arabic
  // headlines into "not in Arabic" — the exact news the rule exists to keep.
  const headline = typeof input === 'string' ? input : String(input.title || '');
  const headlineLetters = (headline.match(ARABIC_LETTERS) || []).length + (headline.match(LATIN_LETTERS) || []).length;
  const mix = headlineLetters >= 8 ? scriptMix(headline) : scriptMix(raw);

  const egyptPlaces = hitsIn(text, NORM.egypt.places);
  const egyptEntities = hitsIn(text, NORM.egypt.entities);
  const egyptDialect = hitsIn(text, NORM.egypt.dialect);
  const arabPlaces = hitsIn(text, NORM.arab.places);
  const arabEntities = hitsIn(text, NORM.arab.entities);
  const arabDialect = hitsIn(text, NORM.arab.dialect);
  const foreign = hitsIn(text, FOREIGN);

  const egypt = [...egyptPlaces, ...egyptEntities, ...egyptDialect];
  const arab = [...arabPlaces, ...arabEntities, ...arabDialect];

  // A place is worth more than a dish, and a dish more than a contraction.
  const egyptScore = egyptPlaces.length * 3 + egyptEntities.length * 2 + egyptDialect.length;
  const arabScore = arabPlaces.length * 3 + arabEntities.length * 2 + arabDialect.length;

  const hits = { egypt: egypt.slice(0, 6), arab: arab.slice(0, 6), foreign: foreign.slice(0, 6) };

  if (egyptScore >= 2) {
    return { verdict: 'egypt', confidence: egyptScore >= 5 ? 'high' : 'medium', score: egyptScore, arabicRatio: mix.arabicRatio, hits };
  }
  if (arabScore >= 2) {
    return { verdict: 'arab', confidence: arabScore >= 5 ? 'high' : 'medium', score: arabScore, arabicRatio: mix.arabicRatio, hits };
  }
  // Arabic with no place named: still readable here, so it is regional rather
  // than foreign, but it scores as the weakest kind of local relevance.
  if (mix.arabicRatio >= 0.5) {
    return { verdict: 'arab', confidence: 'language', score: Math.max(1, egyptScore + arabScore), arabicRatio: mix.arabicRatio, hits };
  }
  if (mix.arabicRatio >= 0.2 && egyptScore + arabScore >= 1) {
    return { verdict: 'arab', confidence: 'language', score: egyptScore + arabScore, arabicRatio: mix.arabicRatio, hits };
  }
  if (foreign.length || mix.arabicRatio < 0.2) {
    return { verdict: 'global', confidence: foreign.length ? 'high' : 'medium', score: 0, arabicRatio: mix.arabicRatio, hits };
  }
  return { verdict: 'unknown', confidence: 'none', score: 0, arabicRatio: mix.arabicRatio, hits };
}

module.exports = { analyse, normalize, EGYPT, ARAB, FOREIGN, scriptMix };
