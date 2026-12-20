'use strict';

/**
 * The topic bodies.
 *
 * Written to the map in CONTENT-PLAN.md: one thought about one thing, with a detail
 * only someone who was there would know — a price, a queue, a name, a street, a time.
 * No second clause that changes the subject: the clause bank that used to supply the
 * second half is gone, and every body here stands on its own.
 *
 * Each entry is { topic, body }. The topic is what the post is about, so the guides
 * and the feed labels can read it instead of guessing from a keyword.
 */

const TOPIC_BODIES = [
  // ---------------------------------------------------------------- work and money
  { topic: 'work', body: 'المدير بعت رسالة الساعة ١١ بالليل وفيها "بكرة الصبح بدري". يعني الساعة ٨.' },
  { topic: 'work', body: 'المرتب بيوصل يوم ٢٨ وأنا ببدأ أحسب من يوم ٢٠. كل شهر نفس الحكاية' },
  { topic: 'work', body: 'قدمت على وظيفة قالي "خبرة ٥ سنين" وأنا لسه مكمل ٣. قفلت الصفحة' },
  { topic: 'work', body: 'الشغل من البيت وفّرت مواصلات ٤٠٠ جنيه في الشهر ودفعتهم نت' },
  { topic: 'work', body: 'في الشغل بقى فيه اجتماع كل يوم ٩ ونص، مدته نص ساعة، وبيخلص ١٠ ونص' },
  { topic: 'work', body: 'طلبوا مني أعمل تقرير عن شغل أنا عملته السنة اللي فاتت ومحدش افتكره' },
  { topic: 'work', body: 'الزميل اللي بياخد شغل أكتر مني بياخد نفس المرتب، وأنا اللي بقعد أراجع وراه' },
  { topic: 'work', body: 'طلبت زيادة بعد سنتين، وقالولي "هنشوف"، وبعد شهر جابوا واحد جديد بنفس المرتب' },
  { topic: 'work', body: 'قالولي "العقد تجديده في يناير" وأنا في يناير لسه بستنى' },
  { topic: 'work', body: 'أول مرة أشتغل في مكان فيه تأمين طبي، دخلت أكشف على سناني ببلاش' },
  { topic: 'work', body: 'في مكتب فيه ٦ ناس و٣ تكييفات، واحد بس شغال واللي جنبه هو اللي بيفتحه' },
  { topic: 'work', body: 'واحد صاحبي ساب الشركة وفتح محل عصير في شارع فيصل، بيقبض أكتر مني' },
  { topic: 'work', body: 'سلّمت شغل فريلانس يوم 3، والعميل رد يوم 20 يسأل "فين الشغل؟"' },
  { topic: 'work', body: 'الـ CV بتاعي فيه ٣ وظايف في ٤ سنين، وفي المقابلة سألوني ليه بتنقل كتير' },
  { topic: 'work', body: 'بقيت أجهز شنطة الشغل بالليل عشان الصبح مش لاقي شراب' },

  // ---------------------------------------------------------------- prices
  { topic: 'prices', body: 'كيلو الطماطم في السوق النهاردة بـ ١٨ جنيه، وأنا فاكره بـ ٧' },
  { topic: 'prices', body: 'فاتورة الكهربا وصلت ٤٢٠ جنيه والشقة فيها تلاجة ومروحة وبس' },
  { topic: 'prices', body: 'الميكروباص من الجيزة للتحرير بقى ١٢ جنيه، وكان ٥' },
  { topic: 'prices', body: 'شريت علبة لبن بـ ٣٤ جنيه وسألت البائع مرتين لو الرقم صح' },
  { topic: 'prices', body: 'الأكل برة بقى أغلى من الطبخ، وأنا مش بعرف أطبخ' },
  { topic: 'prices', body: 'صيدلية في شارع الهرم باعتلي الدوا بـ ٩٥ جنيه، وفي واحدة تانية بـ ٦٠' },
  { topic: 'prices', body: 'الجاز في البوتاجاز خلص بعد ١٨ يوم، وأنا فاكره هيقعد شهر' },
  { topic: 'prices', body: 'المحل اللي كنت بشتري منه الفراخ قفل، واللي فتح مكانه بيبيع بـ ١٢٠ الكيلو' },
  { topic: 'prices', body: 'قرفت من كتر ما بسمع "الأسعار زادت"، وقعدت أحسب المصروف الشهري على الورق' },
  { topic: 'prices', body: 'النت البيتي ٣٠٠ جنيه في الشهر، والسرعة نفسها من ٤ سنين' },
  { topic: 'prices', body: 'فاتورة المية بقت ١١٠ جنيه، والشقة نفس الشقة والعيلة نفس العيلة' },
  { topic: 'prices', body: 'شريت جزمة بـ ٧٥٠ جنيه، وهي نفس الماركة اللي شريتها السنة اللي فاتت بـ ٤٠٠' },

  // ---------------------------------------------------------------- food
  { topic: 'food', body: 'عملت مكرونة بالبشاميل لأول مرة والصلصة كانت سايحة، أكلناها بالملعقة' },
  { topic: 'food', body: 'الكشري اللي في شارع السودان بـ ٣٥ جنيه وبيشبع مرتين' },
  { topic: 'food', body: 'أمي بتعمل الرز باللبن بالكريمة، وأنا بحاول من ٣ سنين ومش طالع نفس الطعم' },
  { topic: 'food', body: 'جبت سمك من سوق العبور بـ ١٢٠ جنيه، وطلع نصه رمي' },
  { topic: 'food', body: 'فول وطعمية في محل في السيدة زينب، 15 جنيه للطبق، والزيت حار وبطاطس محمرة جنبه' },
  { topic: 'food', body: 'مطعم فول وطعمية في الدقي بيفتح ٦ الصبح، وطابور الشغل بيقف عليه' },
  { topic: 'food', body: 'عملت فراخ في الفرن ونسيت الملح، أكلناها بصوص طماطم على ما افتكرت' },
  { topic: 'food', body: 'البيتزا اللي بـ ١٤٠ جنيه جت باردة، والمندوب قال "الجو حر" ' },
  { topic: 'food', body: 'عزمت صحابي على عشا وطبخت لـ ٦ ناس، جم ٤ وأكلوا كأنهم ١٠' },
  { topic: 'food', body: 'شوربة عدس في مطعم في شارع شبرا بـ 25 جنيه، وبيدفّي أكتر من التكييف في الشغل' },
  { topic: 'food', body: 'المخبز اللي جنبنا بقى يبيع العيش السوري بـ ٣ جنيه، وأنا بجيب ٥ كل يوم' },
  { topic: 'food', body: 'أول مرة أعمل محشي ورق عنب لوحدي، قعدت ٣ ساعات، وأكلناه في ٢٠ دقيقة' },
  { topic: 'food', body: 'في محل حلويات في المهندسين بيعمل بسبوسة بالسمنة البلدي، بتخلص قبل الضهر' },
  { topic: 'food', body: 'جربت أطلب أكل أونلاين الساعة ٢ بالليل، لاقيت ٣ مطاعم بس شغالة' },

  // ---------------------------------------------------------------- traffic
  { topic: 'traffic', body: 'قعدت في الأتوبيس من الجيزة لرمسيس ٥٠ دقيقة، والمشوار ١٥' },
  { topic: 'traffic', body: 'المترو في محطة الجيزة الساعة ٨ زحمة لدرجة إني نزلت مشوار ورا' },
  { topic: 'traffic', body: 'واحد وقف بالعربية في نص الشارع ونزل يجيب سجاير، والطابور وراه ٧ عربيات' },
  { topic: 'traffic', body: 'الطريق الدائري كان واقف من الاوتوستراد لحد ما نزلت، ساعتين ونص' },
  { topic: 'traffic', body: 'سواق الميكروباص مشي في الاتجاه العكسي عشان يفوّت الزحمة، ونزل واحد في نص الطريق' },
  { topic: 'traffic', body: 'بقيت أمشي من البيت للمترو ١٥ دقيقة بدل ما أستنى ميكروباص نص ساعة' },
  { topic: 'traffic', body: 'المواصلات بقت أغلى والزحمة زي ما هي، مفيش حاجة اتغيرت غير الحساب' },
  { topic: 'traffic', body: 'شارع فيصل الساعة ٧ بالليل واقف، وأنا مش فاهم فين كل الناس دي رايحة' },
  { topic: 'traffic', body: 'عربية نقل وقفت تحت الكوبري سدت نزلة كاملة، وفضلت واقف ٢٠ دقيقة' },
  { topic: 'traffic', body: 'جربت أروح الشغل بالعجلة يوم واحد، وصلت عرقان وفي دقيقة واحدة تأخرت' },
  { topic: 'traffic', body: 'الأوبرا فيها موقف تحت الأرض بـ ١٠ جنيه الساعة، وأنا كنت بدور ٤٠ دقيقة على مكان' },
  { topic: 'traffic', body: 'قطار الإسكندرية اتأخر 40 دقيقة، وقعدت على شنطة في الرصيف وأنا بسمع حد بيحكي عن شغله' },

  // ---------------------------------------------------------------- family and kids
  { topic: 'family', body: 'بنتي عندها ٤ سنين وسألتني "إنتي بتشتغلي ليه؟" وأنا مش لاقية إجابة' },
  { topic: 'family', body: 'أمي بتتصل كل يوم ٩ بالليل تسأل "كلت إيه؟" ولو قلت حاجة مش مطبوخة تزعل' },
  { topic: 'family', body: 'ابن أخويا كسر التليفزيون وأنا اللي اتحملت التكلفة عشان "هو لسه صغير"' },
  { topic: 'family', body: 'العيلة كلها بتتجمع يوم الجمعة في بيت جدتي، وأنا اللي بغسل المواعين' },
  { topic: 'family', body: 'جوزي بيقول "إحنا لازم نوفر" وأول حاجة بيشتريها كيس شبس' },
  { topic: 'family', body: 'أبويا بيسألني كل شهر "إنتي لسه في نفس الشغل؟" كأنه مستني إجابة تانية' },
  { topic: 'family', body: 'الولاد بيصحوا ٦ الصبح في الإجازة، وفي يوم المدرسة مش بيفوقوا' },
  { topic: 'family', body: 'أختي جابت بيبي جديد وأنا بقيت العمة اللي بتقعد بالليل' },
  { topic: 'family', body: 'قررنا نقلل الخروجات الشهر ده، وقعدنا ٣ أسابيع في البيت، وأول خروجة كانت أحلى' },
  { topic: 'family', body: 'ابني عايز موبايل وهو في خامسة ابتدائي، وأنا لسه بدور على إجابة' },

  // ---------------------------------------------------------------- football
  { topic: 'football', body: 'الأهلي كسب ٢-٠ وأنا قعدت أزعق في الصالة لوحدي' },
  { topic: 'football', body: 'الماتش كان ٩ بالليل وأنا عندي شغل ٧ الصبح، وشوفته للآخر' },
  { topic: 'football', body: 'الحكم حسب ضربة جزا في الدقيقة ٩٠، والقهوة اللي جنبنا كلها زعقت في نفس اللحظة' },
  { topic: 'football', body: 'ابن عمي زملكاوي وأنا أهلاوي، وكل عيد بنتخانق على حاجة حصلت في ٢٠١٦' },
  { topic: 'football', body: 'اللاعب اللي كانوا بيقولوا عليه موهبة قعد على الدكة ٧ ماتشات' },
  { topic: 'football', body: 'شوفت ماتش في قهوة في فيصل، والناس كانت بتدفع ٥ جنيه على الكرسي' },
  { topic: 'football', body: 'المدرب الجديد قال "الفريق محتاج وقت" وأنا سمعت الجملة دي ٣ مرات في ٣ سنين' },
  { topic: 'football', body: 'جبت تيشيرت الفريق بـ ٤٥٠ جنيه، وأول غسلة الطبع طلع' },

  // ---------------------------------------------------------------- tech
  { topic: 'tech', body: 'الموبايل بقى بيسخن لما بصور فيديو، والمهندس قال "ده طبيعي"' },
  { topic: 'tech', body: 'التطبيق بيطلب تحديث كل أسبوع، وكل تحديث بياخد ٢٠٠ ميجا' },
  { topic: 'tech', body: 'صلحت شاشة الموبايل بـ ٩٠٠ جنيه، وبعد شهر الشاشة بقت بتلمس لوحدها' },
  { topic: 'tech', body: 'غيّرت الشركة اللي بقدم منها النت، والسرعة نفسها والفاتورة أعلى' },
  { topic: 'tech', body: 'مسحت تطبيق السوشيال من الموبايل ٣ أيام، ورجعت أحمّله تاني يوم الرابع' },
  { topic: 'tech', body: 'اللابتوب القديم بقى بيعمل صوت زي طيارة لما بفتح كذا تاب' },
  { topic: 'tech', body: 'حد في الشغل بعتلي ملف ٤٠ ميجا على الواتساب، ووصل بعد ٢٠ دقيقة' },
  { topic: 'tech', body: 'بقيت بكتب كل حاجة في نوتة على الموبايل، ومش بفتحها تاني' },

  // ---------------------------------------------------------------- health
  { topic: 'health', body: 'دكتور الأسنان قالي الضرس محتاج حشو، والحشو بـ ٨٠٠ جنيه' },
  { topic: 'health', body: 'قعدت في العيادة من ٥ لـ ٨، ودخلت في ٣ دقايق' },
  { topic: 'health', body: 'بدأت أمشي نص ساعة كل يوم، وبعد أسبوع ركبتي وجعتني' },
  { topic: 'health', body: 'التحليل الشامل بـ ٤٥٠ جنيه، والنتيجة "كله طبيعي" ما عدا فيتامين د' },
  { topic: 'health', body: 'المستشفى طلب مني أدفع ٢٠٠ جنيه "ملف" قبل ما أشوف الدكتور' },
  { topic: 'health', body: 'أخويا الصغير عنده حساسية من التراب، وكل شتا بنروح العيادة ٣ مرات' },
  { topic: 'health', body: 'نمت 8 ساعات 3 ليالي، وصحيت قبل المنبه أول مرة من سنة، وحسيت إني شخص تاني في الشغل' },

  // ---------------------------------------------------------------- neighbourhood
  { topic: 'neighbourhood', body: 'جاري اللي تحت بيشتكي من الصوت، وأنا بسمع تليفزيونه لحد ١٢ بالليل' },
  { topic: 'neighbourhood', body: 'الأسانسير واقف من ٣ أسابيع، وأنا ساكن في الدور السادس' },
  { topic: 'neighbourhood', body: 'نضافة السلم بقت على ٤ شقق، وواحدة منهم مش بتدفع' },
  { topic: 'neighbourhood', body: 'بقال الشارع بيقفل ١١، ولو نسيت حاجة بتستنى لبكرة' },
  { topic: 'neighbourhood', body: 'في قطة في الشارع بقى عندها ٤ عيال، والجيران بتحط لهم أكل' },
  { topic: 'neighbourhood', body: 'المية قطعت يوم كامل، والشركة قالت "صيانة" ومجتش تصلح' },
  { topic: 'neighbourhood', body: 'فتحوا كافيه جديد تحت العمارة، والشارع بقى فيه عربيات واقفة لحد ١ بالليل' },

  // ---------------------------------------------------------------- comedy
  { topic: 'comedy', body: 'قلت لنفسي "هنام بدري" وقعدت أتفرج على حلقات لحد ٣ الصبح' },
  { topic: 'comedy', body: 'الميكروباص مشي وأنا بجري وراه، ووقفت أضحك على نفسي في نص الشارع' },
  { topic: 'comedy', body: 'عملت كوباية شاي ونسيتها، وجه حد شربها، وعملت تانية ونسيتها كمان' },
  { topic: 'comedy', body: 'الست اللي في الدور الأول بتحكيلي قصتها كل ما أقابلها، وأنا عارف النهاية' },
  { topic: 'comedy', body: 'سافرت الإسكندرية يومين ونسيت الشاحن، وشحنت الموبايل من محل بـ 20 جنيه' },
  { topic: 'comedy', body: 'فتحت الدولاب أدور على تيشيرت معين، وقعدت أرتّب الدولاب كله' },
  { topic: 'comedy', body: 'فتحت التلاجة أربع مرات في نص ساعة، وفي الآخر عملت بيضة' },

  // ---------------------------------------------------------------- religion and holidays
  { topic: 'religion', body: 'رمضان السنة دي جه في عز الشغل، وأنا بفطر الساعة ٧ وأرجع أشتغل' },
  { topic: 'religion', body: 'العيد الكبير العيلة كلها بتيجي، وبيتنا بيقعد ٣ أيام مليان' },
  { topic: 'religion', body: 'أول مرة أصوم يومين متتاليين في التطوع، وبعدهم نمت ١٢ ساعة' },
  { topic: 'religion', body: 'المسجد اللي جنبنا بقى بيصلي الجمعة في الشارع، والشارع بيتقفل ١١' },
  { topic: 'religion', body: 'في رمضان الشارع اللي جنبنا بيفرش سفرة طويلة على الأرض، وأنا بفطر مع ناس مش عارفهم' },

  // ---------------------------------------------------------------- school and exams
  { topic: 'school', body: 'الدروس الخصوصية بـ ٥٠٠ جنيه في الشهر للمادة الواحدة، وعندنا ٤ مواد' },
  { topic: 'school', body: 'امتحان الميدتيرم كان ٤٠ سؤال في ٥٠ دقيقة، ومحدش خلّص' },
  { topic: 'school', body: 'أختي في ثانوي عام وبتحفظ من ٦ الصبح، وأنا اللي بجيب لها القهوة' },
  { topic: 'school', body: 'كورس الإنجليزي اللي دفعت فيه ٣٠٠٠ جنيه كان فيديوهات مسجلة من ٢٠١٩' },
  { topic: 'school', body: 'ابني بياخد درس رياضة في سنتر في الدقي، والمدرس بيشرح لـ ٤٠ طالب' },

  // ---------------------------------------------------------------- weather
  { topic: 'weather', body: 'التراب النهاردة خلاني أغسل البلكونة مرتين ومفيش فايدة' },
  { topic: 'weather', body: 'نزل مطر ساعة في الجيزة، والشارع بقى بحيرة والشبشب ضاع' },
  { topic: 'weather', body: 'الحرارة ٤٠ وأنا في أتوبيس من غير تكييف، والشباك مش بيفتح' },
  { topic: 'weather', body: 'أول يوم برد حقيقي، وأنا لسه مجبتش الجاكيت من الدولاب' },

  // ---------------------------------------------------------------- moving abroad
  { topic: 'abroad', body: 'صاحبي سافر الخليج وبقى يبعت صور من شقته، وأنا ببعت له صور من المترو' },
  { topic: 'abroad', body: 'التأشيرة طلعت بعد ٧ شهور، وكنت خلاص نسيت إني مقدم' },
  { topic: 'abroad', body: 'واحد في الشغل جاله عرض في دبي براتب ٤ أضعاف، ومشي في أسبوع' },
  { topic: 'abroad', body: 'بفكر أسافر وأنا خايف من الفكرة أكتر من الشغل نفسه' },
  { topic: 'abroad', body: 'أختي بقالها ٣ سنين برة، وأول مرة ترجع كانت بتصور كل حاجة في الشارع' },

  // ---------------------------------------------------------------- weddings and occasions
  { topic: 'weddings', body: 'فرح صاحبي كان في قاعة في المقطم، والعشاء جه ١١ ونص' },
  { topic: 'weddings', body: 'الشبكة والعفش والقاعة، أبو العروسة قعد يحسب قدامي وأنا مش عارف أقول إيه' },
  { topic: 'weddings', body: 'اتجوزت من ٦ شهور، وأول مشكلة حقيقية كانت على مين يغسل المواعين' },
  { topic: 'weddings', body: 'عزومة فطار العيلة بـ ٤٠ فرد، وأنا اللي عملت الطبيخ كله' },
];

/**
 * Who is speaking.
 *
 * Arabic carries the speaker's gender in the verb and the possessive, so a body
 * written in a woman's voice lands wrong on a man's account ("جوزي بيقول"). The
 * first version of this classifier looked for a handful of markers and found 8 of
 * 248; the reader read batch one and found 15 by eye. This is built the way the
 * reader reads: kinship words and a quoted "إنتي" fix the speaker as female, and a
 * closed list of masculine first-person participles fixes him as male. Everything
 * else stays neutral, because most posts do not say who is speaking.
 *
 * A female-voiced body on a male account is visible nonsense and is refused
 * outright. A masculine participle under a woman's name is an ordinary typo, so it
 * is a preference, not a rule.
 */
const FEMALE_MARKERS = ['جوزي', 'العمة', 'إنتي ', 'إنتِ ', 'أنا حاسة', 'مش ندمانة', 'بنتي عندها'];
const MALE_MARKERS = ['مراتي', 'جوزتي', 'أنا عارف', 'أنا اللي بجيب'];
// First-person participles a man writes. A woman writing "مش لاقي" is a typo, not a
// different person, so these only steer the draw.
// Stems, not whole words: a stem matches itself and itself plus ة, so فاهم/فاهمة come
// from one entry. An inanimate noun takes the same shape ("عربيات واقفة", "الطريق
// واقف"), so a match only counts when أنا or a first-person verb is within two tokens
// of it — otherwise it is a thing being described, not a person speaking.
const MALE_STEMS = ['لاقي', 'مكمل', 'واقف', 'عرقان', 'ساكن', 'جاي', 'خايف', 'محتفظ', 'ندمان', 'حاطط', 'فاكر', 'فخور', 'فاهم', 'عارف', 'قادر', 'زهقان'];
const FIRST_PERSON_NEAR = /(^|[\s،.])(أنا|وأنا|مش)\s+(?:[^\s،.]+\s+){0,2}$/;

function genderOf(body) {
  const text = String(body);
  if (FEMALE_MARKERS.some((marker) => text.includes(marker))) return 'feminine';
  if (MALE_MARKERS.some((marker) => text.includes(marker))) return 'masculine';
  for (const stem of MALE_STEMS) {
    const pattern = new RegExp(`(?:^|[\\s،.])${stem}(?:ة)?(?=[\\s،.؟!]|$)`, 'g');
    let match = pattern.exec(text);
    while (match) {
      const before = text.slice(0, match.index + 1);
      if (FIRST_PERSON_NEAR.test(before)) return 'masculine';
      match = pattern.exec(text);
    }
  }
  return 'neutral';
}

// Latin digits, always: the app renders every other number in the product in Latin,
// and a body that says ١٨ beside a card that says 18 is the one place a reader meets
// two numbering systems in the same screen. Measured across three earlier exports,
// 6,030 post rows held not one Arabic-Indic digit.
const ARABIC_INDIC = '٠١٢٣٤٥٦٧٨٩';
function latinDigits(body) {
  return String(body).replace(/[٠-٩]/g, (digit) => String(ARABIC_INDIC.indexOf(digit)));
}

const tagged = TOPIC_BODIES.map((entry) => ({
  topic: entry.topic,
  gender: entry.gender || genderOf(entry.body),
  body: latinDigits(entry.body),
}));

module.exports = { TOPIC_BODIES: tagged, genderOf, latinDigits };
