'use strict';

/**
 * Egyptian Arabic name banks. Not transliterated Latin, not Gulf names, not
 * MSA-formal: the register people in Cairo and Giza actually write in.
 */

const MALE_FIRST = [
  'أحمد', 'محمد', 'محمود', 'مصطفى', 'كريم', 'عمر', 'يوسف', 'علي', 'حسن', 'حسين',
  'إبراهيم', 'خالد', 'طارق', 'شريف', 'عمرو', 'وليد', 'هشام', 'سامح', 'تامر', 'رامي',
  'أيمن', 'مينا', 'بيشوي', 'ماجد', 'زياد', 'أنس', 'مروان', 'سيف', 'عادل', 'فتحي',
  'جمال', 'صلاح', 'نادر', 'بلال', 'أسامة', 'رضا', 'عصام', 'شادي', 'حاتم', 'مؤمن',
];

const FEMALE_FIRST = [
  'نور', 'سارة', 'منة', 'مريم', 'ياسمين', 'هبة', 'دعاء', 'أمنية', 'إسراء', 'رنا',
  'سلمى', 'نهى', 'شيماء', 'مي', 'داليا', 'غادة', 'لبنى', 'رانيا', 'بسنت', 'فاطمة',
  'آية', 'هند', 'ريهام', 'سمر', 'جنى', 'ملك', 'تسنيم', 'حبيبة', 'روان', 'لميس',
  'علا', 'شروق', 'نرمين', 'مروة', 'صفاء', 'أمل', 'وفاء', 'سعاد', 'كريمة', 'نادية',
];

const FAMILY = [
  'عبد الرحمن', 'عبد الله', 'السيد', 'الشريف', 'حسنين', 'الجندي', 'المصري', 'شعبان',
  'فهمي', 'سليمان', 'النجار', 'الحداد', 'الطحان', 'الخولي', 'بدوي', 'الشامي', 'الصياد',
  'غنيم', 'رزق', 'سعيد', 'منصور', 'عوض', 'حجازي', 'شلبي', 'زكي', 'فؤاد', 'ماهر',
  'قنديل', 'بركات', 'الشاذلي', 'الغزالي', 'الزيات', 'عبد الحميد', 'كامل', 'عامر',
];

const AREAS = [
  'المعادي', 'المهندسين', 'الدقي', 'الزمالك', 'مدينة نصر', 'مصر الجديدة', 'شبرا', 'حلوان',
  'الهرم', 'فيصل', '6 أكتوبر', 'الشيخ زايد', 'التجمع الخامس', 'المقطم', 'عين شمس', 'المرج',
  'إمبابة', 'الوراق', 'شبرا الخيمة', 'المنيل', 'السيدة زينب', 'الجيزة', 'الدخيلة', 'سموحة',
  'المنصورة', 'طنطا', 'أسيوط', 'الأقصر', 'بورسعيد',
  'وسط البلد', 'جاردن سيتي', 'عابدين', 'السيدة عائشة', 'منشية ناصر', 'الزاوية الحمراء',
  'الشرابية', 'روض الفرج', 'الساحل', 'الأميرية', 'حدائق القبة', 'الوايلي', 'الظاهر',
  'الموسكي', 'المطرية', 'النزهة', 'هليوبوليس', 'العجوزة', 'الطالبية', 'العمرانية',
  'أوسيم', 'كرداسة', 'أبو النمرس', 'الحوامدية', 'البدرشين', 'منشأة القناطر', 'حدائق أكتوبر',
  'العجمي', 'المندرة', 'سيدي بشر', 'العطارين', 'محرم بك', 'كرموز', 'أبو قير', 'المنتزه',
  'سبورتنج', 'الإسماعيلية', 'السويس', 'دمياط', 'كفر الشيخ', 'دمنهور', 'بنها', 'شبين الكوم',
  'الزقازيق', 'الفيوم', 'بني سويف', 'المنيا', 'سوهاج', 'قنا', 'أسوان', 'الغردقة',
  'شرم الشيخ', 'مرسى مطروح', 'العريش', 'بلبيس', 'ميت غمر', 'دسوق', 'ملوي', 'إدفو',
  'الخانكة', 'قويسنا', 'أخميم', 'سفاجا', 'رأس غارب', 'طور سيناء', 'سيوة',
];

const JOBS = [
  'مهندس برمجيات', 'مصمم جرافيك', 'مدرّس لغة عربية', 'محاسب', 'صيدلي', 'طبيب أسنان',
  'صحفي', 'مصور', 'صاحب كافيه', 'سائق أوبر', 'بائع ملابس', 'محامي', 'ممرضة',
  'طالب هندسة', 'طالبة صيدلة', 'مبرمج فريلانس', 'موظف بنك', 'فني تكييف', 'خباز',
  'مترجم', 'مدرسة رياض أطفال', 'مدرب جيم', 'حلاق', 'نجار', 'كهربائي', 'رسام',
];

const INTERESTS = [
  'الكورة', 'الأهلي', 'الزمالك', 'الطبخ', 'السفر', 'القراءة', 'التصوير', 'الجيم',
  'الموسيقى', 'الأفلام', 'الدراجات', 'القهوة', 'الكوميكس', 'التكنولوجيا', 'الزراعة',
  'الخط العربي', 'الغوص', 'التخييم', 'الشطرنج', 'الخياطة', 'العطور', 'الكتب القديمة',
];


/**
 * Latin forms as people actually write them. Transliteration by rule produces
 * "mstfa.lsyd"; real handles read "mostafa.elsayed", so the common names are
 * spelled out. Anything missing falls back to the rule.
 */
const LATIN = {
  أحمد: 'ahmed', محمد: 'mohamed', محمود: 'mahmoud', مصطفى: 'mostafa', كريم: 'karim',
  عمر: 'omar', يوسف: 'youssef', علي: 'ali', حسن: 'hassan', حسين: 'hussein',
  إبراهيم: 'ibrahim', خالد: 'khaled', طارق: 'tarek', شريف: 'sharif', عمرو: 'amr',
  وليد: 'walid', هشام: 'hisham', سامح: 'sameh', تامر: 'tamer', رامي: 'ramy',
  أيمن: 'ayman', مينا: 'mina', بيشوي: 'bishoy', ماجد: 'maged', زياد: 'ziad',
  أنس: 'anas', مروان: 'marwan', سيف: 'seif', عادل: 'adel', فتحي: 'fathy',
  جمال: 'gamal', صلاح: 'salah', نادر: 'nader', بلال: 'belal', أسامة: 'osama',
  رضا: 'reda', عصام: 'essam', شادي: 'shady', حاتم: 'hatem', مؤمن: 'momen',
  نور: 'nour', سارة: 'sara', منة: 'menna', مريم: 'mariam', ياسمين: 'yasmin',
  هبة: 'heba', دعاء: 'doaa', أمنية: 'omnia', إسراء: 'esraa', رنا: 'rana',
  سلمى: 'salma', نهى: 'noha', شيماء: 'shaimaa', مي: 'mai', داليا: 'dalia',
  غادة: 'ghada', لبنى: 'lobna', رانيا: 'rania', بسنت: 'basant', فاطمة: 'fatma',
  آية: 'aya', هند: 'hend', ريهام: 'reham', سمر: 'samar', جنى: 'gana',
  ملك: 'malak', تسنيم: 'tasneem', حبيبة: 'habiba', روان: 'rawan', لميس: 'lamis',
  علا: 'ola', شروق: 'shorouk', نرمين: 'nermin', مروة: 'marwa', صفاء: 'safaa',
  أمل: 'amal', وفاء: 'wafaa', سعاد: 'soad', كريمة: 'karima', نادية: 'nadia',
  'عبد الرحمن': 'abdelrahman', 'عبد الله': 'abdullah', السيد: 'elsayed',
  الشريف: 'elsherif', حسنين: 'hassanein', الجندي: 'elgendy', المصري: 'elmasry',
  شعبان: 'shaban', فهمي: 'fahmy', سليمان: 'soliman', النجار: 'elnaggar',
  الحداد: 'elhadad', الطحان: 'eltahan', الخولي: 'elkholy', بدوي: 'badawy',
  الشامي: 'elshamy', الصياد: 'elsayad', غنيم: 'ghoneim', رزق: 'rezk',
  سعيد: 'saeed', منصور: 'mansour', عوض: 'awad', حجازي: 'hegazy', شلبي: 'shalaby',
  زكي: 'zaki', فؤاد: 'fouad', ماهر: 'maher', قنديل: 'kandil', بركات: 'barakat',
  الشاذلي: 'elshadly', الغزالي: 'elghazaly', الزيات: 'elzayat',
  'عبد الحميد': 'abdelhamid', كامل: 'kamel', عامر: 'amer',
  المعادي: 'maadi', المهندسين: 'mohandessin', الدقي: 'dokki', الزمالك: 'zamalek',
  'مدينة نصر': 'nasrcity', 'مصر الجديدة': 'heliopolis', شبرا: 'shubra', حلوان: 'helwan',
  الهرم: 'haram', فيصل: 'faisal', '6 أكتوبر': 'october', 'الشيخ زايد': 'sheikhzayed',
  'التجمع الخامس': 'tagamoa', المقطم: 'mokattam', 'عين شمس': 'ainchams', المرج: 'marg',
  إمبابة: 'imbaba', الوراق: 'warraq', 'شبرا الخيمة': 'shubrakheima', المنيل: 'manial',
  'السيدة زينب': 'sayeda', الجيزة: 'giza', الدخيلة: 'dekhila', سموحة: 'smouha',
  المنصورة: 'mansoura', طنطا: 'tanta', أسيوط: 'assiut', الأقصر: 'luxor', بورسعيد: 'portsaid',
};

/** Latin usernames as Egyptians actually write them, not transliteration of full names. */
function usernameFor(first, family, rng) {
  const map = {
    أ: 'a', إ: 'e', آ: 'a', ب: 'b', ت: 't', ث: 'th', ج: 'g', ح: 'h', خ: 'kh', د: 'd',
    ذ: 'z', ر: 'r', ز: 'z', س: 's', ش: 'sh', ص: 's', ض: 'd', ط: 't', ظ: 'z', ع: 'a',
    غ: 'gh', ف: 'f', ق: 'k', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', و: 'w', ي: 'y',
    ى: 'a', ة: 'a', ء: '', ئ: 'e', ؤ: 'o', ' ': '', '-': '',
  };
  const latin = (text) =>
    [...text]
      .map((ch) => (map[ch] !== undefined ? map[ch] : /[a-zA-Z0-9]/.test(ch) ? ch : ''))
      .join('')
      .toLowerCase();

  const firstLatin = (LATIN[first] || latin(first)).slice(0, 14) || 'user';
  const familyLatin = (LATIN[family] || latin(family)).slice(0, 14) || 'eg';

  // A handle has to look like it belongs to the name above it: a reader who sees
  // مريم الشامي and @marian88 learns the network is generated. So it is always
  // built from the romanised name, and only the separator and a trailing digit
  // vary, never a random word or a random area.
  const style = rng.weighted([
    { weight: 55, value: 'dot' },
    { weight: 25, value: 'underscore' },
    { weight: 20, value: 'plain' },
  ]);
  const base = style === 'dot' ? `${firstLatin}.${familyLatin}` : style === 'underscore' ? `${firstLatin}_${familyLatin}` : `${firstLatin}${familyLatin}`;
  return base;
}

module.exports = { MALE_FIRST, FEMALE_FIRST, FAMILY, AREAS, JOBS, INTERESTS, LATIN, usernameFor };
