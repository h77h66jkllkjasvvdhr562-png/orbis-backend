'use strict';

/**
 * Voice: the layer that makes generated Arabic read like a person wrote it.
 *
 * Everything here exists because a counter cannot see the difference between a
 * sentence and a sentence that is wrong. A comment that greets the wrong person,
 * a post that says "أنا مش عارف" under a woman's name, or an opening that ends
 * "بعد ما خلصت قابلة" all pass every distinctness and count check there is.
 */

const { keywordOf } = require('./commentary');

// ---------------------------------------------------------------- gender
// Egyptian Arabic marks gender on participles and adjectives, not on pronouns.
// A woman's post that says "أنا مش عارف" tells the reader nobody wrote it, so the
// text a woman speaks is passed through this map.
const FEMININE = [
  ['مش عارف', 'مش عارفة'],
  ['مش فاهم', 'مش فاهمة'],
  ['فاهم', 'فاهمة'],
  ['مش قادر', 'مش قادرة'],
  ['أنا فاكر', 'أنا فاكرة'],
  ['مصدوم', 'مصدومة'],
  ['محتاج', 'محتاجة'],
  ['مبسوط', 'مبسوطة'],
  ['زعلان', 'زعلانة'],
  ['تعبان', 'تعبانة'],
  ['قاعد', 'قاعدة'],
  ['واقف', 'واقفة'],
  ['نازل', 'نازلة'],
  ['طالع', 'طالعة'],
  ['راجع', 'راجعة'],
  ['مشغول', 'مشغولة'],
  ['موجود', 'موجودة'],
  ['متأكد', 'متأكدة'],
  ['متضايق', 'متضايقة'],
  ['متفق', 'متفقة'],
  ['مضطر', 'مضطرة'],
  ['عايز', 'عايزة'],
  ['ناوي', 'ناوية'],
  ['بتاعي', 'بتاعتي'],
  ['لوحدي', 'لوحدي'],
  ['مش شايف', 'مش شايفة'],
  ['شايف', 'شايفة'],
  ['عارف', 'عارفة'],
  ['فاكر', 'فاكرة'],
  ['قادر', 'قادرة'],
  ['حاسس', 'حاسة'],
  ['خايف', 'خايفة'],
  ['مكسوف', 'مكسوفة'],
  ['متفق معاك', 'متفقة معاك'],
];

// Words that can only be the speaker talking about themselves, so they are safe to
// feminise at the start of a sentence as well as after "أنا".
// Words that describe the speaker, so a woman's text never carries the masculine
// form. Anything that could be about a man near her stays untouched (MALE_SUBJECTS).
const SPEAKER_WORDS = [
  ['مش عارف', 'مش عارفة'],
  ['مش فاهم', 'مش فاهمة'],
  ['ماشي', 'ماشية'],
  ['رايح', 'رايحة'],
  ['طالع', 'طلعة'],
  ['نازل', 'نازلة'],
  ['جاي', 'جاية'],
  ['قاعد', 'قاعدة'],
  ['فاكر', 'فاكرة'],
  ['مش قادر', 'مش قادرة'],
  ['مبسوط', 'مبسوطة'],
  ['تعبان', 'تعبانة'],
  ['ندمان', 'ندمانة'],
  ['زهقان', 'زهقانة'],
  ['مصدوم', 'مصدومة'],
  ['متضايق', 'متضايقة'],
  ['متفق', 'متفقة'],
  ['قاعد', 'قاعدة'],
  ['فاكر', 'فاكرة'],
  ['ناسي', 'ناسية'],
  ['حاسس', 'حاسة'],
  ['متأكد', 'متأكدة'],
  ['مرتاح', 'مرتاحة'],
  ['مقتنع', 'مقتنعة'],
  ['مشغول', 'مشغولة'],
  ['مبسوط', 'مبسوطة'],
];
const MALE_SUBJECTS = [
  'ابن صاحبي', 'جوزي', 'أبويا', 'ابويا', 'والدي', 'أخويا', 'اخويا', 'ابني', 'إبني', 'صاحبي',
  'صديقي', 'زميلي', 'المدير', 'بابا', 'جدي', 'جدي', 'عمي', 'خالي', 'خطيبي',
  'الراجل', 'الشاب', 'الولد', 'حد تاني', 'واحد', 'اليوم ده', 'الموضوع', 'الشغل',
  'الأكل', 'الوقت', 'الحكاية', 'الكلام', 'الأسعار', 'التكنولوجيا', 'المواصلات',
];

const FIRST_PERSON_ONLY = [
  ['مش عارف', 'مش عارفة'],
  ['مش فاهم', 'مش فاهمة'],
  ['عايز', 'عايزة'],
  ['محتاج', 'محتاجة'],
  ['مش قادر', 'مش قادرة'],
  ['مصدوم', 'مصدومة'],
  ['محتاج', 'محتاجة'],
  ['مبسوط', 'مبسوطة'],
  ['زعلان', 'زعلانة'],
  ['تعبان', 'تعبانة'],
  ['متفق', 'متفقة'],
  ['متضايق', 'متضايقة'],
];

function feminize(text) {
  let out = String(text || '');
  for (const [masculine, feminine] of FIRST_PERSON_ONLY) {
    const atStart = new RegExp(`(^|[\\n،.؟!]\\s*)${masculine}(?=[\\s،.؟!]|$)`, 'g');
    out = out.replace(atStart, (_match, lead) => `${lead}${feminine}`);
  }
  for (const [masculine, feminine] of FEMININE) {
    // Anchored on the speaker: "أنا مش عارف" becomes "أنا مش عارفة", while
    // "حد حاسس بنفس الحاجة" is about somebody else and stays as it is.
    // Up to three words may sit between the speaker and the word: "أنا لسه مش
    // متأكد" is still her talking about herself.
    const anchored = new RegExp(
      `(^|[\\s،.؟!])((?:و)?أنا\\s+(?:[^\\s،.؟!\\n]+\\s+){0,3}?)${masculine}(?=[\\s،.؟!]|$)`,
      'g'
    );
    out = out.replace(anchored, (_match, lead, middle) => {
      if (MALE_SUBJECTS.some((who) => middle.includes(who))) return _match;
      return `${lead}${middle}${feminine}`;
    });
  }
  // A woman describing her own state mid-sentence ("ومبسوط", "ومش ندمان") is the
  // same leak as the anchored case, so the word changes wherever she is the one
  // speaking. The guard keeps a man who is not her in the masculine: "جوزي تعبان"
  // is about her husband, not about her.
  for (const [masculine, feminine] of SPEAKER_WORDS) {
    // The prefix is a conjunction only: the entry itself may start with "مش",
    // and allowing another "مش" in the prefix made every "ومش عارف" unmatchable.
    const word = new RegExp(`(^|[\\s،.؟!])((?:و|ف|ب)?)${masculine}(?=[\\s،.؟!]|$)`, 'g');
    out = out.replace(word, (match, lead, prefix, offset, whole) => {
      const before = whole.slice(Math.max(0, offset - 22), offset);
      if (MALE_SUBJECTS.some((who) => before.includes(who))) return match;
      return `${lead}${prefix}${feminine}`;
    });
  }
  return out;
}

/**
 * The same sentence addressed to a woman. Used only on lines that name the writer
 * ("يا {author} شوف البوست ده"), because a second-person masculine verb in front of
 * a woman's name is the comment version of a man's voice under her post.
 */
const ADDRESS_FORMS = [
  ['تعالا', 'تعالي'], ['شوف ', 'شوفي '], ['شوفى', 'شوفي'], ['قولنا', 'قوليلنا'],
  ['خليك', 'خليكي'], ['جربت بنفسك', 'جربتي بنفسك'], ['إنت كنت بتقول', 'إنتي كنتي بتقولي'],
  ['لازم تشوف', 'لازم تشوفي'], ['لازم تسمع', 'لازم تسمعي'], ['ابقى قابلني', 'ابقى قابليني'],
  ['قولي إنت', 'قوليلي إنتي'], ['إنت شايف', 'إنتي شايفة'], ['إنت فاكر', 'إنتي فاكرة'],
  ['إنت عارف', 'إنتي عارفة'], ['إنت عايز', 'إنتي عايزة'], ['إنت محتاج', 'إنتي محتاجة'],
  ['كنت بتقول', 'كنتي بتقولي'], ['جربت إيه', 'جربتي إيه'],
];

function addressFeminine(text) {
  let out = String(text || '');
  for (const [masculine, feminine] of ADDRESS_FORMS) out = out.split(masculine).join(feminine);
  return out;
}

/** The text a person speaks, in their own grammatical voice. */
function inVoice(person, text) {
  if (!text) return text;
  return person && person.female ? feminize(text) : text;
}

// ---------------------------------------------------------------- bios
// A bio says what this person does, what they are to other people, and one small
// habit. Composed rather than drawn, because sixteen stock bios over four hundred
// accounts is a directory, and a bio that contradicts the name is worse than none.
const BIO_JOBS = {
  teacher: ['مدرّس', 'مدرّسة'],
  engineer: ['مهندس', 'مهندسة'],
  banker: ['بشتغل في بنك', 'بشتغل في بنك'],
  designer: ['مصمم', 'مصممة'],
  doctor: ['دكتور', 'دكتورة'],
  student: ['طالب', 'طالبة'],
  seller: ['بشتغل في محل', 'بشتغل في محل'],
  driver: ['سواق', 'سواقة'],
  cook: ['شيف', 'شيف'],
  accountant: ['محاسب', 'محاسبة'],
  programmer: ['مبرمج', 'مبرمجة'],
  journalist: ['صحفي', 'صحفية'],
  nurse: ['ممرض', 'ممرضة'],
  lawyer: ['محامي', 'محامية'],
  freelancer: ['بشتغل حر', 'بشتغل حرة'],
};

const BIO_FAMILY = [
  'أم لطفلين، وبحاول ألحق أقرأ صفحة في اليوم',
  'عندي بنت واحدة، وهي اللي بتنظم يومي',
  'متجوز من سنتين، ولسه بنتعلم الطبخ',
  'ساكن مع أهلي، والبيت مليان على طول',
  'لوحدي في شقة صغيرة، وده مناسبني',
  'أخويا الكبير شريك في كل حاجة',
  'عندي قطة اسمها زعتر، وهي أهم من الشغل',
  'بحب العيلة، وبشوفهم كل جمعة',
];

const BIO_HABITS = [
  'بحب القهوة والكورة، وبكره الزحمة',
  'بمشي على الكورنيش كل ما أقدر',
  'بقرأ قبل النوم، وبنام متأخر',
  'بجرب مطاعم جديدة كل أسبوع',
  'بحوش من كل شهر حاجة صغيرة',
  'بتعلم طبخ من يوتيوب، والنتيجة متفاوتة',
  'بحب التصوير بالموبايل أكتر من الكاميرا',
  'بقعد مع أصحابي على قهوة بعد الشغل',
  'بحب الأفلام القديمة، وبشوفها تاني',
  'بلعب كورة يوم الجمعة، وبطلع تعبان',
  'بحب السفر، وبرتب رحلة كل سنة',
  'بكتب لما ألاقي حاجة تستاهل',
];

function bioFor(person, rng, used = new Set()) {
  const job = BIO_JOBS[person.jobKey] || BIO_JOBS.freelancer;
  const jobWord = person.female ? job[1] : job[0];
  const family = rng.pick(BIO_FAMILY);
  const habit = rng.pick(BIO_HABITS);
  // A woman does not say "متجوز" and a man does not say "أم لطفلين".
  const familyLine = person.female ? family : family.replace(/^أم لطفلين/, 'أب لطفلين').replace(/^متجوز من/, 'متجوز من');
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const candidate = `${jobWord}. ${familyLine}. ${habit}.`;
    if (!used.has(candidate)) return candidate;
  }
  return `${jobWord}. ${familyLine}. ${habit}. ${person.area || 'القاهرة'}.`;
}

// ---------------------------------------------------------------- frames
// Opening frames that are grammatical whatever the post is about. They take the
// city, the category and the time of day, never a bare noun: "بعد ما خلصت قابلة"
// is what happens when a template invites any word into a slot built for one kind
// of word.
// Every frame names a place, so two posts written in different areas of the city
// cannot open with the same line. A frame that named nothing would be a stock
// sentence after the fiftieth use.
// An opening is a shape first and a sentence second. A feed where sixty percent of
// the posts open "في <place>، ..." is one sentence with new nouns in it, however
// distinct the strings are, so the shapes are counted and balanced: place-first,
// time-first, first person, question, statement, dialogue, number, fragment.
const FRAMES = [
  { shape: 'place', text: 'في {city}، {hour}.' },
  { shape: 'place', text: 'في {city}، بعد الشغل.' },
  { shape: 'place', text: 'في {city}، وأنا ماشي.' },
  { shape: 'place', text: 'في {city}، قبل ما أنام.' },
  { shape: 'place', text: 'في {city}، في المواصلات.' },
  { shape: 'place', text: 'في {city}، على السريع.' },
  { shape: 'time', text: '{hour}، وأنا راجع.' },
  { shape: 'time', text: '{hour} ولسه فاضل يوم كامل.' },
  { shape: 'time', text: '{hour}، والدنيا هادية.' },
  { shape: 'time', text: '{hour}، وقعدت أفكر.' },
  { shape: 'time', text: 'بعد الشغل، {hour}.' },
  { shape: 'first', text: 'أنا مش عارف أبدأ منين.' },
  { shape: 'first', text: 'أنا لسه بفكر في اللي حصل.' },
  { shape: 'first', text: 'أنا كنت فاكر إني لوحدي في الحكاية دي.' },
  { shape: 'first', text: 'أنا مش من الناس اللي بتكتب كتير، بس.' },
  { shape: 'first', text: 'أنا مش زعلان، بس لازم أقول حاجة.' },
  { shape: 'first', text: 'أنا مقتنع إن الحكاية دي تستاهل تتكتب.' },
  { shape: 'question', text: 'حد يعرف حاجة عن ده؟' },
  { shape: 'question', text: 'إيه رأيكم في اللي حصل ده؟' },
  { shape: 'question', text: 'هو أنا بس اللي بيحصل معايا كده؟' },
  { shape: 'question', text: 'ينفع أسأل سؤال غريب شوية؟' },
  { shape: 'question', text: 'حد جرب الحكاية دي قبل كده؟' },
  { shape: 'statement', text: 'الحكاية بدأت امبارح.' },
  { shape: 'dialogue', text: 'حد قال لي حاجة النهاردة وخلتني أفكر.' },
  { shape: 'dialogue', text: 'قعدت أتكلم مع حد وأنا لسه بفكر في الكلام.' },
  { shape: 'statement', text: 'حصلت حاجة النهاردة تستاهل تتكتب.' },
  { shape: 'statement', text: 'في حاجة صغيرة لاحظتها النهاردة.' },
  { shape: 'statement', text: 'الحكاية مش كبيرة، بس مأثرة فيا.' },
  { shape: 'statement', text: 'كنت فاكر إني مش هكتب عن ده تاني.' },
          { shape: 'number', text: 'تالت مرة في يومين.' },
  { shape: 'number', text: 'ساعتين على نفس الحالة.' },
      { shape: 'fragment', text: 'حاجة غريبة خالص.' },
  { shape: 'fragment', text: 'مش عارف أقول إيه بصراحة.' },
  { shape: 'fragment', text: 'خلاص، كفاية كده.' },
  { shape: 'fragment', text: 'أه، الموضوع ده تاني.' },
  { shape: 'fragment', text: 'بعد كل ده، لسه مش فاهم.' },
  { shape: 'place', text: 'في {city}، {hour}، وأنا راجع.' },
  { shape: 'place', text: 'في {city}، قبل ما أخرج.' },
  { shape: 'time', text: '{hour}، وقاعد على القهوة.' },
    { shape: 'first', text: 'أنا مش بحب أكتب، بس المرة دي مختلفة.' },
  { shape: 'question', text: 'ممكن حد يفهمني ليه ده بيحصل؟' },
];

const HOURS = ['الصبح', 'الضهر', 'العصر', 'بالليل'];

function hourOf(isoString) {
  const hour = new Date(isoString).getUTCHours();
  if (hour < 11) return HOURS[0];
  if (hour < 16) return HOURS[1];
  if (hour < 20) return HOURS[2];
  return HOURS[3];
}

function frameFor(post, rng) {
  const template = rng.pick(FRAMES);
  return template.replace(/\{city\}/g, post.city || 'القاهرة').replace(/\{hour\}/g, hourOf(post.created_at));
}

// ---------------------------------------------------------------- closers
// A closing line repeated 126 times is a jukebox even when every first line is
// unique. These are drawn least-used-first and capped per line, so the tail of the
// timeline varies too.
// Closing lines that take a typed slot: a city or a subject, never a bare noun.
const CLOSERS = [
  'وبعدها قعدت أفكر شوية.',
  'ومش عارف ليه افتكرت ده دلوقتي.',
  'وقلت لازم أكتبها قبل ما أنسى.',
  'وبعدين لقيت إن الموضوع أبسط من كده.',
  'وأنا لسه مش متأكد إني فهمت.',
  'وبعدها نمت ونسيت.',
  'وقعدت أضحك لوحدي.',
  'ومحدش في البيت فهم أنا بتكلم عن إيه.',
  'وقلت أشاركها يمكن حد حاسس بنفس الحاجة.',
  'وأنا مش ندمان، بس تعلمت.',
  'ويمكن أنا غلطان في الحاجة دي.',
  'وبعدها قفلت الموبايل ورجعت أكمل يومي.',
  'وقلت خلاص، دي آخر مرة أتكلم فيها عن الموضوع ده.',
  'وحسيت إن الكلام ده كان لازم يتقال من زمان.',
  'ومرت الساعة وأنا بفكر في نفس الحاجة.',
  'وقلت أشوف رأي الناس قبل ما أقرر.',
  'وبعد ما كتبتها ارتحت شوية.',
  'وقعدت أقراها تاني قبل ما أنشرها.',
  'ومحدش سألني، بس أنا قلت أحكيها.',
  'وقلت يمكن حد شاف نفس الحاجة.',
  'وحسيت إني محتاج أقولها لحد.',
  'وقعدت أفكر إيه اللي خلاني أكتبها أصلاً.',
  'وبعد ما فكرت، لقيت إن الحكاية تستاهل.',
  'وقلت أفتكرها بكرة وأشوف رأيي تاني.',
];

const CLOSERS_SLOT = [
  'وبعدين قعدت أفكر في اللي حصل.',
  'وحسيت إني لازم أكتبها وأنا لسه فاكر.',
  'وبعد ما كتبتها ارتحت شوية.',
];



// A group is described by what it is for, not by the admin's biography.
const GROUP_SUBJECTS = [
  { match: /دراجات/, line: 'كل حاجة عن الدراجات في القاهرة: قطع غيار، ورش، ومشاوير مشتركة. ممنوع البيع خارج الموضوع.' },
  { match: /وظائف/, line: 'وظائف القاهرة والجيزة فقط. اكتب الوظيفة والمرتب والمنطقة في أول سطر، وأي إعلان من غيرهم بيتشال.' },
  { match: /أمهات/, line: 'أمهات القاهرة الجديدة: مدارس، حضانات، ودكاترة أطفال، وتجارب بعض في كل حاجة بتخص العيال.' },
  { match: /مهندسين|برمجيات/, line: 'مهندسين برمجيات: أسئلة تقنية، مراجعات كود، وفرص شغل. ممنوع الإعلانات المدلوقة.' },
  { match: /كورة|الأهلي/, line: 'الكورة المصرية: ماتشات، تحليل، وذكريات. النقاش في حدود الأدب وممنوع خناق.' },
  { match: /الطبخ|الأكل/, line: 'الطبخ المصري الأصلي: وصفات البيت، مشاكل الفرن، وأسئلة عن المقادير.' },
  { match: /مصورو/, line: 'مصورين الشارع: صور، أماكن، وإيه اللي ماشي في السوق من كاميرا ومعدات.' },
  { match: /طلبة/, line: 'طلبة هندسة عين شمس: ملازم، جداول، وأسئلة عن الدكاترة والامتحانات.' },
  { match: /كافيهات/, line: 'أصحاب الكافيهات الصغيرة: تكاليف، موردين، وتجارب مع الزباين والموظفين.' },
  { match: /إنجليزي|اللغة/, line: 'تعلم الإنجليزي: مصادر مجانية، تدريب على المحادثة، وتصحيح مشترك للأخطاء.' },
  { match: /سكان|بائعو|الجيزة/, line: 'أهل المعادي والجيزة: أسعار، مواصلات، خدمات قريبة، وأي حاجة بتخص المنطقة.' },
];

const GROUP_FALLBACK = [
  'مجموعة للنقاش الجاد في موضوعها، بلا إعلانات ولا سبام.',
  'أسئلة وأجوبة بين الناس اللي عندهم تجربة في الموضوع ده.',
  'بنشارك تجاربنا ونسأل بعض، وأي حد عنده سؤال يكتبه.',
];

function groupDescription(name, rng) {
  const found = GROUP_SUBJECTS.find((entry) => entry.match.test(String(name)));
  return found ? found.line : rng.pick(GROUP_FALLBACK);
}

// ---------------------------------------------------------------- conversations
// Three-line exchanges: a question, an answer to that question, and a follow-up
// that answers the answer. Threads are built from these, so a conversation reads
// as one conversation instead of eight strangers taking turns.
const EXCHANGES = [
  ['إزيك، عايز أسألك على حاجة في {city}', 'أهلاً، اسأل', 'كنت بفكر أروح {city} الأسبوع الجاي، تنصحني بإيه؟'],
  ['إنت لسه بتشتري الكتب من المعرض؟', 'أه، بس الأسعار بقت أعلى من السنة اللي فاتت', 'طيب فيه مكان تاني أرخص؟'],
  ['النت عندك بيقطع كتير؟', 'بيقطع بعد الضهر كل يوم', 'عندي نفس المشكلة، جربت تغير الراوتر؟'],
  ['جربت المطعم اللي افتتحناه قريب؟', 'لسه، سمعت إنه زحمة', 'روح قبل الساعة سبعة، بيفضى'],
  ['إنت خلصت الشغل على المشروع؟', 'خلصت الجزء الأول وباقي التاني', 'محتاج مساعدة في أي حاجة؟'],
  ['شفت الماتش امبارح؟', 'شفت الشوط التاني بس', 'كان يستاهل تتفرج على كله'],
  ['ممكن أبعتلك الملف على الواتس؟', 'ابعت، بس أنا هرد بكرة', 'ماشي، مش مستعجل'],
  ['إنت ساكن في {city} من إمتى؟', 'من حوالي خمس سنين', 'وأنا كمان قريب، ممكن نتقابل'],
  ['عايز أغير شغلي، عندك نصيحة؟', 'متسيبش الشغل القديم قبل ما تلاقي الجديد', 'كلام منطقي، هعمل كده'],
  ['الكهربا قطعت عندك امبارح؟', 'قطعت ساعتين بالليل', 'نفس الحكاية، وخلصت على الضهر'],
  ['إنت جربت تطبخ الكشري؟', 'مرة واحدة وطلعت حلوة', 'إيه السر في الصلصة؟'],
  ['فيه حد بيعرف ميكانيكي كويس في {city}؟', 'أنا بتعامل مع واحد قريب من البيت', 'ينفع تبعتلي رقمه؟'],
  ['إنت قرأت الخبر بتاع الإيجارات؟', 'قرأته، والأرقام مش مظبوطة', 'أنا كمان شكيت فيها'],
  ['ممكن نأجل الاجتماع لبكرة؟', 'مفيش مشكلة، نفس الميعاد؟', 'أه، نفس الميعاد'],
  ['المواصلات كانت واقفة الصبح؟', 'واقفة من السابعة', 'أنا وصلت متأخر نص ساعة'],
  ['إنت بتشتغل من البيت؟', 'تلات أيام في الأسبوع', 'وباقي الأيام بتروح المكتب؟'],
  ['عايز أشترك في الجيم، تنصحني بواحد؟', 'اللي في {city} كويس وسعره معقول', 'هروح أشوفه بكرة'],
  ['إنت عارف حد بيعلم إنجليزي؟', 'فيه واحد على النت مجاني', 'ابعتلي اللينك لو سمحت'],
  ['الأكل اللي عملته امبارح كان إيه؟', 'محشي، وطلع حلو', 'ممكن الوصفة؟'],
  ['إنت رحت المعرض؟', 'رحت أول يوم', 'كان زحمة؟'],
  ['عندك فكرة عن سعر التصليح؟', 'سألت وقالوا حوالي ألف', 'ده كتير بالنسبة للحاجة دي'],
  ['النت شغال عندك؟', 'شغال بس بطيء', 'نفس المشكلة، هكلم الشركة'],
  ['ممكن تسلفني الكتاب؟', 'خده، أنا خلصته', 'شكرًا، هرجعه الأسبوع الجاي'],
  ['إنت بتفطر إيه الصبح؟', 'فول وطعمية لما ألحق', 'وأنا كمان، بس مش كل يوم'],
  ['الطريق من {city} للمكتب بياخد قد إيه؟', 'ساعة في الزحمة', 'أنا بحسب نص ساعة، هعيد حساباتي'],
  ['شفت الفيلم الجديد؟', 'شفته، النهاية كانت ضعيفة', 'كنت هروح، خلاص هأجله'],
  ['إنت جربت تعمل قهوة بالفلتر؟', 'بجربها كل يوم الصبح', 'طعمها أحسن من الإسبريسو؟'],
  ['محتاج حد يساعدني في النقل يوم الجمعة', 'أنا فاضي، أحتاج عربية؟', 'عربية صغيرة تكفي'],
  ['إنت لسه بتلعب كورة؟', 'بطلت من سنة تقريبًا', 'ليه؟ كنت شاطر'],
  ['المشروع خلص ولا لسه؟', 'لسه، باقي المراجعة', 'أنا ممكن أراجع معاك'],
  ['إنت عارف سعر تذكرة القطر؟', 'حوالي مية جنيه', 'أرخص من اللي توقعت'],
  ['فيه مكان كويس للقراية في {city}؟', 'المكتبة العامة هادية', 'هجربها الأسبوع الجاي'],
  ['إنت بتشتري الخضار من السوق؟', 'من السوق أرخص وأطازج', 'وأنا كمان، بس بياخد وقت'],
  ['الامتحان كان صعب؟', 'أصعب من اللي كنا متوقعين', 'ربنا يعينكم'],
  ['إنت جربت تطبيق التوصيل ده؟', 'جربته، التوصيل بطيء', 'يبقى مش هجربه'],
  ['ممكن نتقابل بكرة على القهوة؟', 'بكرة مشغول، ينفع بعد بكرة؟', 'بعد بكرة تمام'],
  ['إنت عرفت أخبار الشغل الجديد؟', 'سمعت إنهم بيفتحوا فرع في {city}', 'ده خبر كويس'],
  ['الشبكة عندك بتشتغل على اللابتوب؟', 'بشتغل على الموبايل بس', 'جرب تعمل ريستارت للراوتر'],
  ['إنت بتنام بدري؟', 'بحاول، بس بنام متأخر', 'نفس الحكاية، والصباح بيبقى صعب'],
  ['فيه عروض على الرحلات الأسبوع ده؟', 'لقيت واحدة أرخص بس مواعيدها صعبة', 'ابعتلي لو لقيت حاجة أحسن'],
];

module.exports = { feminize, addressFeminine, inVoice, bioFor, frameFor, hourOf, groupDescription, EXCHANGES, CLOSERS, CLOSERS_SLOT, FRAMES, BIO_JOBS };
