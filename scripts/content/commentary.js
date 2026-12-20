'use strict';

// voice.js needs keywordOf from this file, so the address forms are loaded lazily
// rather than at the top, which would close the circle.
let voiceModule = null;
const voiceLib = () => {
  if (!voiceModule) voiceModule = require('./voice');
  return voiceModule;
};

/**
 * Comment bodies that answer the post, not the template.
 *
 * The first pass produced 4,492 comments from 85 lines: every reader sees the
 * same sentence twice within a minute. More lines over the same skeleton would
 * only move the number, so this module builds each comment from the post it sits
 * under: a keyword lifted out of the post itself, its city, its category, the
 * author's first name, and the comment above it in the thread.
 *
 * Three axes, because a real thread varies on all three:
 *   - register: agreement, disagreement, joke, question, correction, sympathy,
 *     tagging a friend, plain reaction.
 *   - length: a short reaction, a one-liner, or a comment that runs two or three
 *     sentences. A feed where every comment is one full sentence reads generated
 *     even when every string is unique.
 *   - position: the first comments answer the post, later ones answer the person
 *     above them.
 */

const STOPWORDS = new Set([
  'في', 'من', 'على', 'عن', 'إلى', 'الى', 'مع', 'اللي', 'اللى', 'ده', 'دي', 'دا', 'دول',
  'أنا', 'انا', 'إنت', 'انت', 'هو', 'هي', 'احنا', 'إحنا', 'كان', 'كانت', 'مش', 'ما', 'إن', 'ان',
  'كل', 'بس', 'ولا', 'أو', 'او', 'ثم', 'حتى', 'عشان', 'علشان', 'لما', 'لو', 'كده', 'كدا',
  'بعد', 'قبل', 'بين', 'عند', 'عندي', 'عليه', 'علينا', 'لينا', 'فيه', 'فيها', 'هنا', 'هناك',
  'يا', 'و', 'أي', 'اي', 'إيه', 'ايه', 'ليه', 'إزاي', 'ازاي', 'امبارح', 'النهاردة', 'النهارده',
  'أوي', 'اوي', 'خالص', 'برضه', 'كمان', 'تاني', 'لسه', 'دلوقتي', 'أهو', 'اهو', 'يعني',
]);

// The post categories are English keys in the generator. A comment that says
// "food بالذات" is the kind of thing that shows up in a screenshot.
// Keys with a trailing digit are the second and third template bags of the same
// subject, so the label is the subject without the digit.
const CATEGORY_LABELS = {
  food: 'الأكل',
  general: 'الكلام العام',
  sport: 'الكورة',
  work: 'الشغل',
  family: 'العيلة',
  travel: 'السفر',
  study: 'المذاكرة',
  health: 'الصحة',
  money: 'الفلوس',
  tech: 'التكنولوجيا',
  music: 'المزيكا',
  car: 'العربيات',
  home: 'البيت',
  fashion: 'اللبس',
  pets: 'الحيوانات',
  weather: 'الجو',
  traffic: 'الزحمة',
  news: 'الأخبار',
  football: 'الكورة',
  prices: 'الأسعار',
};

// Words that are verbs in this register. A comment that says "إنت جربت جربت في
// القاهرة؟" is the giveaway that a machine took the longest word in the post and
// put it where a noun belongs.
// Comparatives and quantifiers are not subjects either: "بكام موضوع أكتر ده؟"
// is what happens when one gets picked.
const NOT_NOUNS = new Set([
  'أكتر', 'اكتر', 'أرخص', 'ارخص', 'أغلى', 'اغلى', 'أحلى', 'احلى', 'أكبر', 'اكبر',
  'أصغر', 'اصغر', 'أفضل', 'افضل', 'أهم', 'اهم', 'أقل', 'اقل', 'أوحش', 'اوحش',
  'حاجة', 'حاجات', 'كتير', 'شوية', 'نفس', 'حد', 'ناس', 'كده', 'زي', 'أوي', 'اوي',
  'دلوقتي', 'النهاردة', 'نهاردة', 'امبارح', 'بكرة', 'السنة', 'الشهر', 'الأسبوع', 'ساعة', 'ساعتين',
]);

const VERBS = new Set([
  'جربت', 'روحت', 'قعدت', 'شفت', 'قلت', 'عملت', 'رجعت', 'خلصت', 'عرفت', 'حبيت',
  'كنت', 'بقيت', 'فضلت', 'سألت', 'رديت', 'فاتت', 'طلعت', 'نزلت', 'دخلت', 'خرجت',
  'اشتريت', 'بعتت', 'كتبت', 'قريت', 'سمعت', 'لقيت', 'فكرت', 'حاولت', 'قررت',
]);

/**
 * The most distinctive noun-ish word in a post.
 *
 * Longest is not the same as most useful: Arabic glues particles onto the front
 * of a verb, so the longest token in a sentence is often "والاستهلاك" or
 * "ومحلناش". Those are filtered out, and if nothing survives the comment falls
 * back to the post's category, which always reads.
 */
function keywordOf(content) {
  const words = String(content || '')
    .split(/[\s،.,:!?؟\n]+/)
    .map((word) => word.replace(/[^\u0600-\u06FF]/g, '').replace(/^(ال)/, ''))
    .filter((word) => word.length >= 4 && !STOPWORDS.has(word) && !VERBS.has(word) && !NOT_NOUNS.has(word))
    .filter((word) => !/^[وفبلك]/.test(word))
    .filter((word) => !/(ت|نا|ته|تها|هم|ها|ين|ون|ني|وش|كم)$/.test(word));
  if (!words.length) return null;
  return words.sort((a, b) => b.length - a.length)[0];
}

/** A short quote of what the previous comment said, for a reply to answer. */
function gistOf(content) {
  const text = String(content || '').trim();
  if (!text) return null;
  const firstClause = text.split(/[،.؟!\n]/)[0].trim();
  return firstClause.length > 42 ? `${firstClause.slice(0, 39).trim()}…` : firstClause;
}

// ---------------------------------------------------------------- registers
// Every line either names something from the post ({w}, {city}, {cat}, {author})
// or is deliberately short. The slots are what stop two posts from collecting the
// same comment.

const SHORT = [
  'ماشي كده', 'الله أعلم', 'ده كلام', 'أنا مش شايف كده', 'خد وقتك', 'قولي لما تقرر',
  'تمام كده', 'أنا فاهم', 'واضح', 'بسيطة', 'مش مشكلة', 'أنا معاك في ده', 'مش دايماً',
  'يمكن', 'أكيد', 'غريبة', 'حصل معايا', 'نفس الحكاية', 'معلومة جديدة', 'أول مرة أعرف',
  'ده بجد؟', 'قول أكتر', 'وصلت', 'فهمت', 'أنا سمعت عكس كده', 'مش مقتنع', 'ينفع',
  'أنا هجرب', 'مش هجرب', 'الله ينور عليك', 'كلام سليم', 'أنا شفتها', 'مش شفتها',
  'غالي شوية', 'رخيص', 'بعيد', 'قريب', 'وقت طويل', 'دقيقة واحدة', 'أسبوع', 'مش مهم',
  'أكيد', 'تمام', 'جميل', 'ماشي', 'صح', 'لا', 'بجد؟', 'إزاي؟', 'الله', 'حلو', 'معقول',
  'جامد', 'تسلم', 'فعلاً', 'أه', 'معلش', 'خير', 'متابع', 'طيب', 'يعني إيه؟',
  'بصراحة؟', 'مش فاهم', 'إيه ده', 'غريبة', 'الله ينور', 'أووف', 'تحت',
  'ربنا يكرم', 'ما شاء الله', 'لا تعليق', 'حصل', 'مظبوط', 'إمتى؟', 'فين؟', 'مين؟',
  'ليه كده', 'أوبس', 'الله أكبر', 'شد حيلك', 'كمل', 'يلا بينا', 'أنا هنا', 'مهتم',
  'والنبي؟', 'إيه الكلام ده', 'مش معقول', 'تصدق', 'الله', 'حرام',
  'لا بجد؟', 'دي حقيقة', 'كلام سليم', 'شكرًا على المشاركة', 'مفيد', 'عجبني',
  'ضحكتني', 'حصل معايا', 'أنا كمان',
  'نفس الحكاية', 'ده كلام كبير', 'بتفكر صح', 'مش دايماً',
  'يمكن', 'مش متأكد', 'أكيد لأ', 'أكيد أيوه', 'ده رأيك', 'وجهة نظر',
  'متفق', 'مختلف', 'يلا خير',
  'بالتوفيق', 'مش جديدة', 'أول مرة أعرف', 'معلومة جديدة',
  'مش مقتنع', 'ممكن', 'أه والله', 'ده بجد', 'حلو أوي',
  'كلامك صح', 'كلامك غلط', 'فكرتني بحاجة', 'ذكرتني', 'أيام', 'زمان',
  'الله عليك', 'تسلم إيدك', 'برافو', 'شاطر', 'حبيت', 'مش حبيت',
  'غريب', 'مش غريب', 'متوقع', 'غير متوقع', 'مثير للاهتمام', 'متابع باهتمام',
  'قول أكتر', 'كمل كلامك', 'وصلت', 'فهمت', 'مش فاهمة', 'أنا مش فاهم',
  'كان نفسي', 'إن شاء الله', 'ربنا يسهل', 'الله يوفقك',
  'دي مشكلة', 'مش مشكلة', 'حلها بسيط', 'مش بسيطة', 'الله يكون في عونك',
  'بتفهم', 'مش شايف كده', 'شوفتها قبل كده', 'أول مرة أشوفها',
  'بالظبط كده', 'لا حول ولا قوة', 'حلو أوي', 'مش بطال', 'عادي',
  'إيه الحكاية', 'أنا مش فاهم حاجة', 'قول تاني', 'كمل كلامك', 'أيوه',
  'مستحيل', 'أكيد لأ', 'خلاص', 'بلاش', 'الله أعلم', 'معلش بقى', 'صباح الخير',
  'قشطة', 'تم', 'زي الفل', 'هحاول', 'أنا معاك', 'شكرًا',
  'محتاج تفاصيل', 'ينفع كده؟', 'طب وبعدين', 'ربنا يسهل', 'دقيقة',
];

// Slots are typed. {cat} is a category noun (الأكل، الشغل، الكورة), {city} is a
// place, {author} and {name} are people. Nothing else is substituted, because a
// lifted word from the post can be a verb, a time word or a clause, and a template
// that takes anything produces "بعد ما خلصت قابلة" and "ينفع أبعتلك سؤال عن قالتلي".
const AGREE = [
  'كلامك صح في النقطة دي',
  'أنا معاك في الحكاية دي',
  'بالظبط، وأنا شفت نفس الحكاية في {city}',
  'ده اللي بقوله من زمان',
  'حسيت نفس الإحساس، خصوصًا في {city}',
  'أنا كنت فاكر أنا بس اللي لاحظت',
  'اتفق معاك، الدنيا بقت كده فعلاً',
  'معاك حق مية في المية',
  'دي الحقيقة اللي محدش بيتكلم عنها',
  'أنا جربت بنفسي وطلع كلامك صح',
  'كلامك فتح عيني على حاجة',
  'أه والله، وخصوصًا لما الموضوع بيخص حد قريب',
  'صح، وأنا كمان بقيت أعمل كده',
  'عندك حق، وده اللي ناس كتير مش واخدة بالها منه',
  'كلام منطقي، وأنا كنت هقول نفس الحاجة عن {city}',
  'متفق، ولو حد عنده تجربة تانية يقولنا',
];

const DISAGREE = [
  'أنا شايف العكس في الحكاية دي',
  'مش متفق، الموضوع مش بالبساطة دي',
  'أنا جربت وطلع مختلف تمامًا',
  'في رأيي {author} بيبسّط الموضوع شوية',
  'يمكن في {city} غير هنا، بس أنا شفت حاجة تانية',
  'الحكاية مش كده بالظبط، فيه تفصيلة ناقصة',
  'أنا معاك في الأولى ومش معاك في التانية',
  'مش كل الناس عندها نفس الظروف',
  'ده مش صحيح دايمًا، أنا عندي تجربة عكس كده',
  'بصراحة شايف إن المشكلة في حاجة تانية خالص',
];

const JOKE = [
  'ههههه أنا قريت البوست وافتكرت حاجة تانية',
  'ضحكت وأنا في المواصلات، ربنا يسامحك',
  'ده أنا اللي كنت فاكر إني لوحدي',
  'جامدة، بس {city} ليها رأي تاني في الموضوع',
  'ههههه لا خلاص، الموضوع ده كبير',
  'أنا هقرا البوست ده تاني لما أكون صاحي',
  'واضح إن {author} جربها بنفسه',
  'ضحكت بجد، والحكاية دي حقيقية',
  'ده أحلى حاجة قريتها النهاردة، تسلم',
  'ههههه خليها بينا، محدش سمع حاجة',
];

const QUESTION = [
  'ده فين بالظبط؟',
  'بكام تقريبًا؟',
  'ينفع تقولي أكتر عن الموضوع؟',
  'إنت جربت في {city} ولا بره؟',
  'إيه أحسن حاجة في الموضوع ده من وجهة نظرك؟',
  'مين اللي قالك الكلام ده؟',
  'إمتى حصل ده؟ أنا مهتم أعرف',
  'ينفع أبعتلك سؤال صغير؟',
  'إنت بتتعامل مع الحكاية دي إزاي؟',
  'فيه حد تاني جرب نفس الحاجة هنا؟',
];

const CORRECTION = [
  'تصحيح صغير: الاسم مكتوب مختلف شوية عما هو معروف',
  'هو في الحقيقة بيتم في {city} مش هنا',
  'معلومة للفايدة: الموضوع له قواعد تانية',
  'بس التفصيلة دي مش مظبوطة، ده حصل السنة اللي فاتت',
  'أنا شفت المصدر، الكلام اتقال بشكل تاني',
  'تصحيح: الرقم اللي في البوست مش مظبوط',
];

const SYMPATHY = [
  'ربنا يعينك، الموضوع ده صعب بجد',
  'الله يكون في عونك، أنا عارف الإحساس',
  'قلبي معاك، ولو عايز تتكلم أنا موجود',
  'دي حاجة صعبة، ومحدش يستحقها',
  'خير إن شاء الله، وهتعدي زي ما عدت قبل كده',
  'معلش، كلنا بنمر بفترة زي دي',
];

// Tagging somebody means naming the author of the post you are under, never a
// stranger: a comment that greets the wrong person is the fastest way to tell a
// reader that nobody wrote it.
const TAG_FRIEND = [
  'يا {author} شوف البوست ده',
  'يا {author} إنت كنت بتقول حاجة زي كده',
  'يا {author} تعالا اقرا الكلام ده',
  '{author} لازم تشوف ده',
  'يا {author} ده اللي كنا بنتكلم فيه',
];

// A closer is chosen by what the post is about. A sympathy line under a coffee post
// and a price question under a football post are the same defect: the tail was
// appended after the body instead of being about it. A post whose subject cannot be
// named gets no closer at all.
const CLOSERS_ANY = [
  'بس ده رأيي وأنا ممكن أكون غلط.',
  'وأنا لسه بفكر في الموضوع.',
  'ومحدش فينا عنده الإجابة الكاملة.',
  'وأنا مش متأكد إني فهمت صح.',
  'وكلامك خلاني أفكر تاني.',
  'وقلت أقول اللي أنا شايفه.',
  'ومش أول مرة أسمع الكلام ده.',
  'وأنا هنا لو حبيت تكمل الكلام.',
  'وأنا في انتظار ردك.',
  'بس مش كل الناس هتوافق.',
  'وأنا حاسس إن في تفصيلة ناقصة.',
  'وقررت أجربها بنفسي.',
  'ورأيي إن الموضوع أكبر من كده.',
  'وقولي إنت عملت إيه.',
];

const CLOSERS_TOPIC = {
  transport: [
    'والمواصلات لوحدها محتاجة خطة.',
    'وأنا بقيت أطلع قبل معادي بنص ساعة.',
    'والزحمة دي بتتكرر كل يوم.',
    'وأنا بشوف ناس بتمشي المشوار ده كل يوم.',
  ],
  food: [
    'والأكل البيتي مفيش بعده.',
    'وأنا هجرب الوصفة دي الأسبوع الجاي.',
    'والمطاعم بقت غالية عن الأول.',
    'وأنا بحب الأكل البسيط أكتر.',
  ],
  work: [
    'والشغل ده محتاج ترتيب.',
    'وأنا بمر بنفس الحكاية في الشغل.',
    'والاجتماعات بقت أكتر من الشغل نفسه.',
    'وأنا بقيت أكتب كل حاجة عشان مينسانيش.',
  ],
  family: [
    'والعيلة هي الحاجة اللي بترجع لها في الآخر.',
    'وأنا شفت نفس الحكاية في بيتنا.',
    'والكلام مع الأهل بيفرق.',
    'وأنا بحب القعدة اللي مفيش فيها موبايلات.',
  ],
  prices: [
    'والأسعار بقت محتاجة حسبه كل شهر.',
    'وأنا بقيت أكتب كل حاجة بشتريها.',
    'والفرق بين المحل والسوق واضح.',
    'وأنا بحاول أوفّر من غير ما أمنع نفسي من كل حاجة.',
  ],
  tech: [
    'وأنا بقيت أقفل الإشعارات كلها.',
    'والتطبيقات بقت عايزة صلاحيات أكتر من اللازم.',
    'وأنا شفت نفس المشكلة في تليفوني.',
    'والتحديثات بتغير الحاجات من غير ما نسأل.',
  ],
  football: [
    'وأنا شفت الماتش ده تاني بعد كده.',
    'والكورة ملهاش كبير.',
    'والفريق محتاج لاعب في النص مش مدرب جديد.',
    'وأنا مش هتفرج على ماتش تاني بغضب.',
  ],
  travel: [
    'والسفر القصير بيريّح أكتر من الطويل.',
    'وأنا بقيت أسافر بشنطة صغيرة.',
    'والمشي في بلد تانية أحسن من أي خطة.',
    'وأنا شفت نفس المكان في {city} وأحسن.',
  ],
  neighborhood: [
    'والحي ده بيتغير بسرعة.',
    'وأنا ساكن قريب من نفس المكان.',
    'والناس في {city} بيعرفوا الحكاية دي.',
    'وأنا شفت نفس الحاجة في الشارع اللي جنبنا.',
  ],
  books: [
    'وأنا بدور على كتاب جديد الفترة دي.',
    'والقراية في المواصلات أحسن من الموبايل.',
    'وأنا بقيت أقرا قبل ما أنام.',
    'والكتاب ده شكله يستاهل.',
  ],
};

// What the comment above actually is, and whether it has anything to answer. A
// two-word reaction ("برافو", "مش متأكد") has no subject: a reply to it can only
// pretend, so there is no reply and the comment becomes a comment of its own.
const ANSWER_BANKS = {
  question: [
    'أيوه، حصل معايا',
    'لأ، أول مرة أسمع عنها',
    'أنا جربتها وطلعت زي ما بتقول',
    'معرفش بصراحة، وأنا بسال نفس السؤال',
    'أنا شفت ناس بتقول العكس',
  ],
  disagree: [
    'وأنا شفت عكس كده، بس يمكن أنا غلط',
    'يمكن الفرق في التجربة، أنا اللي حصل معايا غير كده',
    'أنا معاك في النص، ومش معاك في الباقي',
    'ده مش اللي حصل معايا، وأنا متأكد',
  ],
  praise: [
    'تسلم، وأنا لسه بتعلم',
    'شكرًا، الكلام ده بيفرق',
    'ربنا يكرمك، وأنا كنت متردد أكتبها',
  ],
  doubt: [
    'وأنا كمان مش متأكد، بس ده اللي شفته',
    'يمكن أنا فاهمها غلط، بس حسيت بكده',
    'أنا هتأكد وأقولك',
  ],
};

// A question wants an answer to that question, not a topical continuation. "إمتى؟"
// answered with "أنا جربت في القاهرة وطلع زي ما جمال قال" is a reply to something
// nobody asked.
const WH_ANSWERS = {
  'إمتى': ['النهاردة الصبح', 'من كام يوم', 'لسه من شوية', 'الأسبوع اللي فات'],
  'امتى': ['النهاردة الصبح', 'من كام يوم', 'لسه من شوية'],
  'فين': ['قريب من هنا', 'في وسط البلد', 'في {place}', 'في المكان اللي بنتكلم عنه'],
  'مين': ['حد أعرفه من زمان', 'مش عارف بصراحة', 'واحد صاحبي'],
  'ليه': ['يمكن عشان الوقت', 'مش عارف، بس ده اللي حصل', 'عشان كده بقيت بفكر قبل ما أرد'],
  'إزاي': ['بالتدريج', 'جربت أكتر من طريقة', 'بإني بطلت أستعجل'],
  'ازاي': ['بالتدريج', 'جربت أكتر من طريقة'],
  'كام': ['مش كتير', 'حاجة بسيطة', 'أقل من اللي كنت فاكره'],
  'ينفع': ['أيوه ينفع', 'ممكن، بس مش دايماً', 'أنا جربتها وينفع'],
  'ممكن': ['ممكن، بس محتاج وقت', 'أيوه، جربتها'],
  'هو': ['أيوه، هو ده', 'لأ، مش هو'],
};

/** The question word a comment asks with, if it asks with one. */
function whOf(text) {
  const body = String(text || '').trim();
  if (!/؟\s*$/.test(body)) return null;
  const first = body.split(/\s+/)[0].replace(/[؟?]/g, '');
  return WH_ANSWERS[first] ? first : null;
}

// The neutral family: lines that fit any parent. They are the fallback, and they
// are why a reply can read as a bot - a specific reply or no reply is better.
const GENERIC_REPLIES = [
  'يا {above} كلامك خلاني أفكر تاني',
  'يا {above} أنا كنت هقول نفس الحاجة',
  'يا {above} عندك حق، بس فيه تفصيلة صغيرة',
  'أنا مع {above} في النقطة دي، خصوصًا في ${city}',
  'يا {above} جربت بنفسك؟',
  'كلام {above} أقرب للحقيقة',
  'يا {above} أنا شفت نفس الحاجة في ${city} برضه',
  'أنا معاك يا {above}، بس مش دايما كده',
  'يا {above} قولنا أكتر عن تجربتك',
];

const PLACE_REPLIES = [
  'وأنا في {place} شفت نفس الحاجة',
  'الحكاية دي بتحصل في {place} كتير',
  'أنا من {place} والكلام ده مألوف',
];

const NAMES = require('./names');

/** The kind of thing the parent is, and the subject it names, if any. */
function parentInfo(text) {
  const body = String(text || '').trim();
  const place = (NAMES.AREAS || []).find((area) => body.includes(area)) || null;
  const topic = topicOf({ content: body });
  let kind = 'statement';
  if (/؟\s*$/.test(body)) kind = 'question';
  else if (/^(مش متفق|مختلف|أنا شايف العكس|الحكاية مش كده|ده مش صحيح)/.test(body)) kind = 'disagree';
  else if (/^(برافو|تسلم|جامد|حلو|الله ينور|ما شاء الله|أحسنت|عاش)/.test(body)) kind = 'praise';
  else if (/مش متأكد|مش عارف|مش فاهم|مش مقتنع/.test(body)) kind = 'doubt';
  // "يا سمر تعالي اقرا الكلام ده" is a person calling someone over, not a remark
  // with a subject: there is nothing in it to answer.
  else if (/^(يا\s+\S+\s+)?(تعال|تعالي|شوف|شوفي|اقرا|اقرأ|بص|بصي)/.test(body)) kind = 'tag';
  else if (body.split(/\s+/).filter(Boolean).length <= 3) kind = 'bare';
  const wh = whOf(body);
  const short = body.split(/\s+/).filter(Boolean).length <= 2;
  // A two-word parent is answered only when the answer mirrors it: a question word,
  // or a doubt. "مش فاهم" does not want "كلام فلان أقرب للحقيقة".
  const answerable =
    kind !== 'tag' &&
    (short ? kind === 'question' || kind === 'doubt' : kind !== 'bare' && (kind !== 'statement' || Boolean(topic || place)));
  return { kind, place, topic, wh, short, answerable };
}

/** Whether a comment can be answered at all. */
function canAnswer(text) {
  return parentInfo(text).answerable;
}

// A reply answers what the comment above it said, so its lines are chosen by that
// comment's subject and by whether it asked, pushed back, joked or sympathised.
// A name in the right place over a sentence that could follow any parent is still
// a reply that did not listen.
const TOPIC_REPLIES = {
  transport: [
    'والمواصلات لوحدها حكاية، أنا بطلع قبل معادي بنص ساعة',
    'وأنا بجرّب أغير ميعادي عشان أهرب من الزحمة',
    'الطريق ده أنا سايبه من زمان وبمشي مشي',
  ],
  food: [
    'والأكل البيتي مفيش بعده، جربت تعمله في البيت؟',
    'أنا جربت الوصفة دي وكانت أحلى من المطعم',
    'والمطاعم بقت غالية، بس ساعات الواحد بيستاهل',
  ],
  work: [
    'والشغل ده محتاج ترتيب، إنت بتعمل إيه في الاجتماعات؟',
    'أنا بمر بنفس الحكاية في الشغل ومفيش حل سهل',
    'والمرتب مش كل حاجة، بس هو اللي بيخليك تقول لأ',
  ],
  family: [
    'والعيلة هي اللي بترجع لها في الآخر',
    'وأنا شفت نفس الحكاية في بيتنا بالظبط',
    'والكلام مع الأهل بيفرق، حتى لو مش بيحل حاجة',
  ],
  prices: [
    'والأسعار بقت محتاجة حسبه كل شهر',
    'أنا بقيت أكتب كل حاجة بشتريها وبشوف الفرق',
    'والسوق أرخص، بس محتاج وقت',
  ],
  tech: [
    'وأنا قفلت الإشعارات وارتحت، جربت؟',
    'والتطبيقات بقت عايزة صلاحيات أكتر من اللازم',
    'أنا شفت نفس المشكلة في تليفوني وحليتها بإني قفلت التحديث',
  ],
  football: [
    'والكورة ملهاش كبير، أي حاجة ممكن تحصل',
    'أنا شفت الماتش ده تاني وطلعت نفس النتيجة',
    'والفريق محتاج لاعب في النص مش مدرب جديد',
  ],
  travel: [
    'والسفر القصير بيريّح أكتر من الطويل',
    'أنا بقيت أسافر بشنطة صغيرة ومش نادم',
    'والمشي في بلد تانية أحسن من أي خطة',
  ],
  books: [
    'والقراية في المواصلات أحسن من الموبايل',
    'أنا بدور على كتاب جديد، عندك اقتراح؟',
    'والكتاب ده شكله يستاهل، هجيبه',
  ],
  neighborhood: [
    'والحي ده بيتغير بسرعة، وأنا ساكن قريب',
    'وأنا شفت نفس الحاجة في الشارع اللي جنبنا',
    'والناس في المنطقة دي بيعرفوا الحكاية كويس',
  ],
};

// What the post is about. The category label is used when it names a subject; a post
// with no subject of its own gets null, and then the comment gets no closer.
function topicOf(post) {
  const label = String((post && post.category) || '');
  const byLabel = {
    'الكورة': 'football', 'الأكل': 'food', 'الشغل': 'work', 'العيلة': 'family',
    'السفر': 'travel', 'التكنولوجيا': 'tech', 'الأسعار': 'prices',
  };
  if (byLabel[label]) return byLabel[label];
  const body = String((post && post.content) || '');
  const rules = [
    ['transport', /مواصلات|أتوبيس|مترو|مشاوير|زحمة|تاكسي|طريق/],
    ['food', /أكل|مطعم|طبخ|قهوة|كافيه|فطار|غدا|عشاء|وصفة|محشي|شاي/],
    ['books', /كتاب|قرا|قراءة|رواية/],
    ['football', /ماتش|كورة|لاعب|فريق|دوري|هدف|ملعب/],
    ['prices', /جنيه|سعر|أسعار|فلوس|مصاريف|غالي|رخيص/],
    ['work', /شغل|مدير|اجتماع|مرتب|إيميل|زميل|مكتب/],
    ['family', /العيلة|أمي|أبويا|أخويا|أختي|ابن|جيراني/],
    ['travel', /سفر|فندق|مطار|رحلة|إجازة|بحر/],
    ['tech', /موبايل|لابتوب|تطبيق|إنترنت|شاشة|بطارية|تليفون/],
    ['neighborhood', /الشارع|الحي|المنطقة|البلد/],
  ];
  for (const [topic, rule] of rules) if (rule.test(body)) return topic;
  return null;
}

const REGISTER_WEIGHTS = {
  agree: 0.24,
  disagree: 0.13,
  joke: 0.11,
  question: 0.13,
  correction: 0.04,
  sympathy: 0.05,
  tag: 0.05,
  short: 0.25,
};

function pickRegister(rng, { after }) {
  // A thread that starts with a joke usually continues with jokes; a question
  // gets answers. The register of the comment above shifts the odds.
  const weights = { ...REGISTER_WEIGHTS };
  if (after) {
    if (after.register === 'question') weights.agree += 0.15;
    if (after.register === 'joke') weights.joke += 0.2;
    if (after.register === 'disagree') weights.disagree += 0.12;
    if (after.register === 'short') weights.short -= 0.05;
  }
  const total = Object.values(weights).reduce((sum, n) => sum + n, 0);
  let roll = rng.next() * total;
  for (const [register, weight] of Object.entries(weights)) {
    roll -= weight;
    if (roll <= 0) return register;
  }
  return 'agree';
}

/**
 * One comment body.
 *
 * post:   { category (Arabic label), city, authorName, authorFirst }
 * rng:    the seeded generator
 * after:  the comment this one follows in the thread, or null
 */
function composeRaw({ rng, post, after, person, nameOf, meta }) {
  const mark = (branch) => { if (meta) meta.branch = branch; };
  const category = post.category || 'الكلام ده';
  // "الكلام العام" is what a post with no subject of its own carries. A comment
  // that names it ("الكلام العام بقى كده فعلاً") tells the reader nothing, so those
  // comments use a neutral word instead.
  const generic = !category || category === 'الكلام العام';
  const label = generic ? '' : category;
  const topic = label || 'الكلام ده';
  const city = post.city || 'القاهرة';
  const author = post.authorFirst || 'صاحب البوست';
  const addressFeminine = post.authorFemale ? voiceLib().addressFeminine : (line) => line;
  const addressAbove = after && after.female ? voiceLib().addressFeminine : (line) => line;
  const register = pickRegister(rng, { after });
  const bank = {
    agree: AGREE,
    disagree: DISAGREE,
    joke: JOKE,
    question: QUESTION,
    correction: CORRECTION,
    sympathy: SYMPATHY,
    tag: TAG_FRIEND,
    short: SHORT,
  }[register];

  // A reply answers the comment above it, and names that person.
  if (after) {
    const above = after.firstName || 'صاحبي';
    const gist = gistOf(after.text);
    if (after.register === 'question' && gist) {
      return rng.pick([
        `عن سؤالك: الموضوع موجود في ${city}`,
        `أه، وأنا جربته الأسبوع اللي فات`,
        `أنا سألت قبل كده، والجواب إن الموضوع بيختلف من مكان لمكان`,
        `بص يا ${above}، الموضوع مش محتاج كل ده`,
        `أنا جربت في ${city} وطلع زي ما ${above} قال`,
        `اللي أعرفه إن الحكاية دي بتحصل في ${city} بس`,
        `سؤال مهم يا ${above}، وأنا كمان محتاج أعرف`,
        `على حد علمي مش متاح غير في ${city}`,
      ]);
    }
    if (after.register === 'disagree' && gist) {
      return addressAbove(rng.pick([
        `أنا معاك في أول كلامك، بس فيه تفصيلة تانية`,
        `يا ${above} إنت شوفت الحكاية بنفسك؟`,
        `مختلف معاك يا ${above}، الموضوع مش ماشي بالشكل ده`,
        `أنا في ${city} شفت عكس كلامك`,
        `يا ${above} كلامك محتاج دليل`,
      ]));
    }
    if (after.register === 'joke') {
      return addressAbove(rng.pick([
        `ههههه يا ${above} خلاص كفاية`,
        `يا ${above} إنت بتضحك علينا ولا إيه`,
        `ههههه والموضوع بقى نكتة`,
        `يا ${above} ضحكتني وأنا في ${city}`,
      ]));
    }
    // The parent's own words are the material: its place, its subject, and what kind
    // of comment it is. A reply that could follow any parent is not a reply.
    const info = parentInfo(after.text || '');
    if (info.wh && rng.chance(0.75)) {
      const answers = WH_ANSWERS[info.wh].map((line) => line.replace(/\{place\}/g, info.place || 'وسط البلد'));
      mark('wh');
      return addressAbove(`يا ${above} ${rng.pick(answers)}`);
    }
    const bank = ANSWER_BANKS[info.kind];
    if (bank && bank.length && rng.chance(0.55)) {
      mark('answer:' + info.kind);
      return addressAbove(`يا ${above} ${rng.pick(bank)}`);
    }
    if (info.place && rng.chance(0.5)) {
      mark('place');
      return addressAbove(`يا ${above} ${rng.pick(PLACE_REPLIES).replace(/\{place\}/g, info.place)}`);
    }
    const topical = info.topic ? TOPIC_REPLIES[info.topic] || [] : [];
    if (topical.length && rng.chance(0.7)) {
      mark('topic');
      return addressAbove(`يا ${above} ${rng.pick(topical)}`);
    }
    // No specific reply fits this parent. An unanswered comment reads as a quiet
    // thread; a neutral reply reads as a bot, so there is no reply.
    mark('none');
    return null;
  }

  // A reply addresses the comment above it, so a line that names the post's author
  // would address a third person in the middle of the conversation.
  let usable = generic ? bank.filter((line) => !line.includes('{cat}')) : bank;
  if (after) usable = usable.filter((line) => !line.includes('{author}'));
  // A comment that names the writer has to address them in their own gender:
  // "يا نرمين شوف البوست ده" is a sentence no one writes.
  let body = addressFeminine(rng.pick(usable.length ? usable : bank))
    .replace(/\{cat\}/g, label)
    .replace(/\{city\}/g, city)
    .replace(/\{author\}/g, author)
    .replace(/\{name\}/g, author);

  // Length: a short reaction stays short, everything else can grow one more
  // sentence, and one in six grows two.
  const sentences = register === 'short' ? 1 : 1 + (rng.chance(0.35) ? 1 : 0) + (rng.chance(0.14) ? 1 : 0);
  const fill = (line) =>
    String(line)
      .replace(/\{cat\}/g, label)
      .replace(/\{city\}/g, city)
      .replace(/\{author\}/g, author)
      .replace(/\{name\}/g, author);
  const subject = topicOf(post);
  if (sentences > 1 && subject) {
    // A closer that repeats a word the first sentence already used ("بصراحة ...
    // بصراحة") reads like two people talking at once, so it is dropped.
    const firstWords = new Set(String(body).split(/[\s،.؟!]+/).filter((w) => w.length > 3));
    const pool = CLOSERS_ANY.concat(CLOSERS_TOPIC[subject] || []).map(fill);
    const closers = pool.filter(
      (line) => !String(line).split(/[\s،.؟!]+/).some((w) => w.length > 3 && firstWords.has(w))
    );
    const closer = rng.pick(closers.length ? closers : pool);
    body = /[؟.!]$/.test(body) ? `${body} ${closer}` : `${body}. ${closer}`;
  }
  if (sentences > 2 && subject) {
    const extras = [
      `وأنا في ${city} شفت نفس الحكاية أكتر من مرة.`,
      `بس مش كل الناس عندها نفس الوقت تجرب.`,
    ];
    const extra = fill(rng.pick(extras));
    body = `${body.replace(/[.،]$/, '')}. ${extra}`;
  }
  return body;
}

/** Every comment goes through the same tidy-up on its way out. */
function tidy(body) {
  return String(body)
    .replace(/\b(تقريبًا|تقريبا|يعني|كمان|برضه|برضو|خالص)(\s+\1)+\b/g, '$1')
    .replace(/\s+(تقريبًا|تقريبا|يعني)\s*([.!؟]?)$/, '$2')
    .replace(/\s+([.!؟])$/, '$1')
    .trim();
}

function compose(args) {
  const raw = composeRaw(args);
  return raw === null ? null : tidy(raw);
}

function composeOld(args) {
  let body = composeRaw(args);
  // Two particles in a row is a sentence that stopped mid-thought: "تقريبًا تقريبًا"
  // and "خالص يعني" are what happens when a closer is stapled onto a body that
  // already ended with one.
  body = String(body)
    .replace(/\b(تقريبًا|تقريبا|يعني|كمان|برضه|برضو|خالص)(\s+\1)+\b/g, '$1')
    .replace(/\s+(تقريبًا|تقريبا|يعني)\s*([.!؟]?)$/, '$2')
    .replace(/\s+([.!؟])$/, '$1')
    .trim();
  return body;
}

module.exports = { compose, tidy, gistOf, topicOf, canAnswer, parentInfo, whOf, GENERIC_REPLIES, ANSWER_BANKS, WH_ANSWERS, PLACE_REPLIES, TOPIC_REPLIES, SHORT, REGISTER_WEIGHTS, AGREE, DISAGREE, JOKE, QUESTION, CORRECTION, SYMPATHY, TAG_FRIEND, CLOSERS_ANY, CLOSERS_TOPIC };
