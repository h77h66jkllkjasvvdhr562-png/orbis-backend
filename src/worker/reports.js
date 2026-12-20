'use strict';

/**
 * Reading a complaint.
 *
 * This is the second half of Ahmed's ask, and it is a decision seam rather than
 * a fixer: the same judgement that looks at a trending clip is pointed at a
 * sentence a person wrote, and it answers one of five things.
 *
 *   defect           a concrete failure, on a screen, reproducibly
 *   joke             a joke, or a complaint written as one with nothing behind it
 *   not_ours         about their phone, their wifi, their carrier or another app
 *   feature_request  not broken, missing
 *   unclear          cannot be read as any of the above; a person should look
 *
 * The order matters. A joke that names a real failure is still a defect: people
 * report bugs laughing, and a triage that files those as jokes loses the bug.
 * A complaint about wifi that also says "التطبيق بطيء" is not ours until the
 * network is ruled out, and the reason says so instead of guessing.
 *
 * Nothing here fixes anything. It decides, it explains, and it writes the
 * decision to the same log the clip decisions go to, so the manager half has a
 * queue with reasons in it rather than a pile of messages.
 */

const regions = require('./regions');

const DEFECT = [
  'بيهنج', 'بيقفل', 'كراش', 'مش بيفتح', 'مش شغال', 'مش بيرد', 'بطيء', 'بطيئ',
  'مش بتحمل', 'مش بتظهر', 'مش بيحفظ', 'بيضيع', 'بيفصل', 'واقف', 'الصوت مش',
  'خطأ', 'غلط', 'مش بيوصل', 'مش بتبعت', 'الازرار', 'مش بيعمل', 'بيعلق',
  'crash', 'freeze', 'stuck', 'bug', 'error', 'not working', "can't open", 'blank',
];

const CONCRETE = [
  'لما افتح', 'لما أفتح', 'لما ادوس', 'لما أدوس', 'لما بعمل', 'لما بكتب', 'لما ارفع',
  'كل مره', 'كل مرة', 'من امبارح', 'بعد التحديث', 'بعد ما حدثت', 'الصبح', 'امبارح',
  'على الاندرويد', 'على الأندرويد', 'على الايفون',
];

const JOKE = ['هههه', '😂', '🤣', 'بضحك', 'نكته', 'نكتة', 'بهزر', 'هزار', 'بتريق', 'بترول', 'lol', 'haha'];

const NOT_OURS = [
  'واي فاي', 'وايفاي', 'wifi', 'النت عندي', 'الشبكه عندي', 'البطاريه', 'الشاحن',
  'الراوتر', 'الشركه', 'شركة الاتصالات', 'الخط عندي', 'تليفوني', 'موبايلي', 'الجهاز',
  'ios', 'ايفون', 'whatsapp', 'واتساب', 'انستجرام', 'فيسبوك', 'تيك توك', 'يوتيوب',
  'الكهربا', 'اللابتوب',
];

const FEATURE = [
  'ياريت', 'يا ريت', 'ممكن تضيف', 'ممكن تضيفوا', 'لو تضيف', 'لو تضيفوا', 'اقترح', 'أقترح',
  'نفسي يكون', 'محتاجين', 'مش لاقي خاصيه', 'مش لاقي خاصية', 'feature', 'suggest',
];

const PRAISE = ['تحفه', 'تحفة', 'جميل', 'عاش', 'برافو', 'تسلم', 'حبيت', 'جامد جدا', 'awesome', 'love it'];

const COMPONENTS = [
  { name: 'reels', re: /ريلز|ريل|reels/i },
  { name: 'feed', re: /الرئيسيه|الرئيسية|الخلاصه|feed|home/i },
  { name: 'auth', re: /تسجيل|دخول|login|sign ?up|كلمه السر|كلمة السر|الحساب/i },
  { name: 'messages', re: /رسايل|رسائل|شات|messages|chat|dm/i },
  { name: 'media', re: /صوره|صورة|صور|فيديو|رفع|upload|تحميل/i },
  { name: 'search', re: /بحث|search/i },
  { name: 'notifications', re: /اشعار|إشعار|notif/i },
  { name: 'profile', re: /بروفايل|حسابي|صفحتي|profile/i },
];

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whole-word matching over normalised Arabic, so "أرفع" matches "ارفع". */
function wordHits(rawText, terms) {
  const text = regions.normalize(rawText);
  const found = [];
  for (const term of terms) {
    const normalised = regions.normalize(term);
    const re = new RegExp(`(^|[^\\u0600-\\u06FFa-z0-9])${escapeRegExp(normalised)}([^\\u0600-\\u06FFa-z0-9]|$)`);
    if (re.test(text) && !found.includes(term)) found.push(term);
  }
  return found;
}

function componentOf(text) {
  for (const entry of COMPONENTS) {
    if (entry.re.test(text)) return entry.name;
  }
  return null;
}

/**
 * @param {string} raw the complaint as written
 * @returns {{verdict:string, severity:string, component:string|null, confidence:string,
 *            reason:string, signals:object}}
 */
function classify(raw) {
  const text = String(raw || '');
  const defects = wordHits(text, DEFECT);
  const concrete = wordHits(text, CONCRETE);
  const jokes = wordHits(text, JOKE);
  const notOurs = wordHits(text, NOT_OURS);
  const features = wordHits(text, FEATURE);
  const praise = wordHits(text, PRAISE);
  const component = componentOf(text);

  const signals = { defects, concrete, jokes, notOurs, features, praise, component };

  const base = { component, signals };

  if (notOurs.length && !defects.length) {
    return {
      ...base,
      verdict: 'not_ours',
      severity: 'none',
      confidence: 'high',
      reason: `Not ours: the complaint is about ${notOurs.map((w) => `"${w}"`).join(', ')}, which is outside the app. Answering it as an app defect would send someone to fix the wrong thing.`,
    };
  }

  if (defects.length) {
    const severe = wordHits(text, ['بيهنج', 'بيقفل', 'كراش', 'بيضيع', 'مش بيحفظ', 'مش بيفتح', 'crash', 'freeze']);
    const severity = severe.length ? 'high' : concrete.length ? 'medium' : 'low';
    const asJoke = jokes.length
      ? ' It is written as a joke, and it still names a real failure, so it is filed as a defect.'
      : '';
    const where = component ? ` on the ${component} screen` : '';
    const how = concrete.length
      ? ` The report names when it happens (${concrete.slice(0, 2).map((w) => `"${w}"`).join(', ')}), which is what makes it reproducible.`
      : ' It does not say when it happens, so the first thing to ask is how to reproduce it.';
    return {
      ...base,
      verdict: 'defect',
      severity,
      confidence: concrete.length || severe.length ? 'high' : 'medium',
      reason: `Defect${where}: the words ${defects.slice(0, 3).map((w) => `"${w}"`).join(', ')} describe a failure, not a preference.${how}${asJoke}`,
    };
  }

  if (notOurs.length) {
    return {
      ...base,
      verdict: 'not_ours',
      severity: 'none',
      confidence: 'medium',
      reason: `Probably not ours: it mentions ${notOurs.map((w) => `"${w}"`).join(', ')}, and no app failure is described. Worth one reply asking them to try on another network before it becomes a ticket.`,
    };
  }

  if (features.length) {
    return {
      ...base,
      verdict: 'feature_request',
      severity: 'none',
      confidence: 'high',
      reason: `Feature request: ${features.slice(0, 2).map((w) => `"${w}"`).join(', ')} asks for something that is not there. Nothing is broken; this is a decision for the product, not a bug.`,
    };
  }

  if (jokes.length) {
    return {
      ...base,
      verdict: 'joke',
      severity: 'none',
      confidence: 'medium',
      reason: `Joke: ${jokes.slice(0, 2).map((w) => `"${w}"`).join(', ')} and no failure described. Filing it as a defect would put a joke in a queue someone has to read.`,
    };
  }

  if (praise.length) {
    return {
      ...base,
      verdict: 'praise',
      severity: 'none',
      confidence: 'medium',
      reason: `Praise: ${praise.slice(0, 2).map((w) => `"${w}"`).join(', ')} with nothing broken named.`,
    };
  }

  return {
    ...base,
    verdict: 'unclear',
    severity: 'none',
    confidence: 'low',
    reason: 'Unclear: no failure, request, joke or complaint could be read out of it. A person should look before anything is filed.',
  };
}

module.exports = { classify, DEFECT, JOKE, NOT_OURS, FEATURE, PRAISE, COMPONENTS };
