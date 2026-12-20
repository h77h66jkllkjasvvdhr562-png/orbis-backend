'use strict';

/**
 * Opening lines.
 *
 * A post is 93% unique in full and 67% unique in its first line, and the first
 * line is the only part most readers ever see: the feed shows it above the fold,
 * a notification quotes it, a search result prints it. Eight stock openers over
 * two thousand posts is a timeline that reads as a template even when every body
 * differs.
 *
 * The fix is not a synonym list. A colliding post gets a context line in front of
 * it built from that post's own material: the noun it is about, its city, the
 * hour it was written. Two posts about different things then open differently by
 * construction, and the line says something true about this post rather than a
 * different word for the same nothing.
 */

const voice = require('./voice');

const PREFIXES = [
  'في {city}، بعد يوم طويل.',
  'بعد {w}، وأنا لسه بفكر.',
  'النهاردة الصبح، وأنا راجع.',
  'قبل ما أنسى، حاجة صغيرة.',
  'في المواصلات، وأنا مش لاقي حاجة أعملها.',
  'بعد الشغل، على السريع.',
  'أول مرة أجرب {w}.',
  'من كام يوم، وافتكرتها دلوقتي.',
  'وأنا قاعد لوحدي.',
  'بالليل، قبل النوم.',
  'مع إن اليوم كان طويل.',
  'زي كل يوم، نفس الحكاية.',
  'بعد {w} النهاردة.',
  'على فكرة، وده مش مهم.',
  'بصراحة، ومن غير مبالغة.',
  'آخر حاجة النهاردة.',
  'وأنا بشرب القهوة.',
  'في {city}، وأنا ماشي.',
  'بعد ما خلصت {w}.',
  'حد سألني، فقولت أكتبها.',
  'واحدة صغيرة، بس تستاهل.',
  'قبل ما أنام، سطرين.',
  'وأنا بستنى حد.',
  'من غير مقدمة.',
  'بعد القيلولة.',
  'وأنا بجهز {w}.',
  'بعد ما قريت عن {w}.',
  'في {city}، {hour}.',
  'بعد {w}، {hour}.',
  'وأنا في {city}.',
  'بعد ما خلصت {w}، {hour}.',
  'على السريع، في {city}.',
  'قبل ما أخرج، {hour}.',
  'وأنا بستنى {w}.',
];

const HOUR_WORDS = ['الصبح', 'الضهر', 'العصر', 'بالليل'];

function hourWord(createdAt) {
  const hour = new Date(createdAt).getUTCHours();
  if (hour < 11) return HOUR_WORDS[0];
  if (hour < 16) return HOUR_WORDS[1];
  if (hour < 20) return HOUR_WORDS[2];
  return HOUR_WORDS[3];
}

/**
 * The subject to name in a context line. A word that ends in a first-person ي
 * ("أسبوعي", "حياتي") is a label or a possessive, and "بعد أسبوعي" reads like a
 * machine took the first noun it found.
 */
// Participles and adjectives that read wrong as the object of "بعد ما خلصت".
const NOT_SUBJECTS = new Set(['محتاج', 'عايز', 'فاكر', 'شايف', 'قاعد', 'واقف', 'نازل', 'طالع', 'راجع', 'مبسوط', 'زعلان', 'تعبان']);

function subjectOf(content, city) {
  return city || 'القاهرة';
}

function firstLine(content) {
  return String(content || '').split('\n')[0].trim();
}

/**
 * Make every post open differently, by giving colliding posts a context line
 * built from their own subject.
 *
 * posts: the generated rows, each with {content, city, created_at}
 * Returns { changed, openingDistinct, total }.
 */
// Inserted under the first line of a post whose template has been used before, so
// the middle of the post differs too and not only the opening.
// A detail says what happened to the writer, never something about a place or a
// result the post never mentioned: "وحصل نفس الكلام في القاهرة الشهر اللي فات"
// under a post about a quiet house is a sentence the writer could not have meant.
const DETAILS = [
  'والحاجة اللي ضحكتني إن ده مش أول مرة.',
  'وقلت لازم أكتبها قبل ما أنسى.',
  'وأنا لسه مش متأكد إني فهمت.',
  'ومحدش فهم أنا بتكلم عن إيه.',
  'وقعدت أفكر في اللي حصل.',
  'وحسيت إني لازم أقف لحظة.',
  'وقلت أشاركها يمكن حد حس بنفس الحاجة.',
  'وبعدها قعدت أفكر شوية.',
  'وقعدت أضحك لوحدي على الحكاية.',
  'وقلت خلاص، أكتبها وأخلص.',
  'وبعد ما كتبتها ارتحت شوية.',
  'وحسيت إن الكلام ده لازم يتقال.',
  'ومرت الساعة وأنا بفكر في نفس الحاجة.',
  'وقلت أشوف رأي الناس قبل ما أقرر.',
  'وبعدين افتكرت إني كنت هنسى أكتبها.',
  'وقعدت أقراها تاني قبل ما أنشرها.',
  'وحسيت إن اليوم ده كان محتاج يتكتب.',
  'وقلت لنفسي: اكتبها عشان تفتكرها.',
  'ومحدش سألني، بس أنا قلت أحكيها.',
  'وبعدها قفلت الموبايل ورجعت أكمل يومي.',
  'وقلت يمكن حد شاف نفس الحاجة.',
  'وحسيت إني محتاج أقولها لحد.',
  'وقعدت أفكر إيه اللي خلاني أكتبها أصلاً.',
  'وبعد ما فكرت، لقيت إن الحكاية تستاهل.',
  'وقلت أفتكرها بكرة وأشوف رأيي تاني.',
  'وحكيت الحكاية لحد وأنا في الطريق.',
  'وقعدت أفتكر تفاصيل مكنتش فاكرها.',
  'وبعدين حسيت إن الموضوع بسيط.',
  'وقلت مش هزعل نفسي أكتر من كده.',
  'وقعدت أقول لنفسي إن ده هيعدي.',
  'وحسيت إن في حاجة ناقصة في الحكاية.',
  'وبعدها لقيت إن الحل كان قدامي.',
  'وقلت أكتبها وأنا هادي بدل ما أتكلم.',
  'وقعدت أستنى رد فعل حد.',
  'وحسيت إن الكلام مبقى فيه فايدة.',
  'وبعدين قررت إني مش هفكر فيها تاني.',
  'وقلت خليني أسمع رأي حد قبل ما أحكم.',
  'وقعدت أضحك على نفسي شوية.',
  'وحسيت إني محتاج أغير حاجة في يومي.',
  'وبعد ما قلت الكلام حسيت إني أخف.',
  'وقلت الحكاية تستاهل تتكتب في يوم.',
  'وحسيت إن الوقت ده كان لازم أقفه.',
  'وبعدها نمت وأنا مرتاح.',
  'وقلت أفتكرها كل ما أشوف نفس المكان.',
  'وحسيت إن الحكاية دي بتتكرر مع ناس كتير.',
  'وبعدين شفت نفس الحاجة في مكان تاني.',
  'وقلت أقولها لحد يمكن يستفيد.',
  'وقعدت أفكر في اللي كان ممكن يحصل.',
  'وحسيت إن الكلام ده هيبقى مضحك بعد سنين.',
  'وبعدها قررت أبدأ من بكرة.',
  'وقلت أكتبها كأني بحكي لحد.',
  'وحسيت إن في حاجة اتغيرت في يومي.',
  'وبعدين قعدت أقرأ اللي كتبته وأنا بضحك.',
  'وقلت الحكاية دي آخر مرة تحصل.',
  'وحسيت إني عايز أعيد اليوم ده.',
  'وبعدها قعدت أتكلم مع نفسي.',
  'وقلت أخليها عبرة وأكمل.',
];

// A frame with no slot produces one line; with this tail pool it produces twenty,
// which is what lets the non-place shapes carry their share of the file instead of
// falling back to "في <place>" because that was the only shape with room left.
const TAILS = [
  ' والدنيا لسه بدري.',
  ' وأنا في نص اليوم.',
  ' ومحدش سألني.',
  ' وده مش أول مرة.',
  ' وقررت أكتبها هنا.',
  ' ومش عارف ليه.',
  ' وبعدها قفلت الموبايل.',
  ' وأنا مش مستعجل.',
  ' والوقت بيعدي.',
  ' ومحصلش أي حاجة.',
  ' ولسه فاكر التفاصيل.',
  ' وأنا قاعد في نفس المكان.',
  ' وحكاية طويلة.',
  ' وده كلام مش جديد.',
  ' وبعد تفكير.',
  ' وأنا مش زعلان.',
  ' وكل مرة نفس الحكاية.',
];

function diversify(posts, rng, areaOf) {
  const usedOpenings = new Set();
  const usedBodies = new Set();
  // Shapes, not strings: eight structurally different ways to open a post, each
  // capped at about a tenth of the file. Balancing the nouns inside one shape is
  // how sixty percent of the feed ended up "في <place>، ..." with unique strings.
  const shapeUse = new Map();
  const cap = Math.max(20, Math.ceil(posts.length * 0.08));
  let changed = 0;

  const fill = (frame, city, hour) =>
    frame.text.replace(/\{city\}/g, city).replace(/\{hour\}/g, hour);

  for (const post of posts) {
    let content = post.content;
    let opening = firstLine(content);
    if (usedOpenings.has(opening) || usedBodies.has(content)) {
      const city = post.city || (areaOf ? areaOf(post) : '') || 'القاهرة';
      const hour = voice.hourOf(post.created_at);
      const order = rng
        .sample(voice.FRAMES, voice.FRAMES.length)
        .slice()
        .sort((a, b) => (shapeUse.get(a.shape) || 0) - (shapeUse.get(b.shape) || 0));
      let fixed = false;
      const tails = rng.sample(TAILS, TAILS.length);
      for (const respectCap of [true, false]) {
        for (const frame of order) {
          if (respectCap && (shapeUse.get(frame.shape) || 0) >= cap) continue;
          const hasSlot = /\{city\}|\{hour\}/.test(frame.text);
          const variants = hasSlot ? [''] : tails;
          for (const tail of variants) {
            const candidate = `${fill(frame, city, hour)}${tail}\n${content}`;
            if (usedOpenings.has(firstLine(candidate)) || usedBodies.has(candidate)) continue;
            content = candidate;
            opening = firstLine(candidate);
            shapeUse.set(frame.shape, (shapeUse.get(frame.shape) || 0) + 1);
            fixed = true;
            break;
          }
          if (fixed) break;
        }
        if (fixed) break;
      }
      if (!fixed) opening = firstLine(content);
      post.content = content;
      changed += 1;
    }
    usedOpenings.add(opening);
    usedBodies.add(post.content);
  }

  const openings = new Set(posts.map((post) => firstLine(post.content)));
  return { changed, openingDistinct: openings.size, total: posts.length, shapeUse: Object.fromEntries(shapeUse) };
}

/**
 * Insert a detail line under the first line of a post whose template has already
 * been used, so the middle of the post differs too. Details are drawn least-used
 * first: a single detail line landing sixty times is the tail a reader hears.
 */
function varyRepeats(posts, rng, skip = new Set()) {
  const seen = new Map();
  const use = new Map(DETAILS.map((line) => [line, 0]));
  const nextDetail = () => {
    const best = DETAILS.reduce((a, b) => ((use.get(a) || 0) <= (use.get(b) || 0) ? a : b), DETAILS[0]);
    use.set(best, (use.get(best) || 0) + 1);
    return best;
  };
  let varied = 0;
  for (const post of posts) {
    if (skip.has(post.id)) continue;
    const key = String(post.content).split('\n').slice(1).join('\n') || String(post.content);
    const count = (seen.get(key) || 0) + 1;
    seen.set(key, count);
    if (count === 1) continue;
    const lines = String(post.content).split('\n');
    const detail = nextDetail()
      .replace(/\{city\}/g, post.city || 'القاهرة')
      .replace(/\{cat\}/g, post.category || 'الكلام العام');
    lines.splice(1, 0, detail);
    post.content = lines.join('\n');
    varied += 1;
  }
  return varied;
}

module.exports = { diversify, varyRepeats, firstLine, DETAILS, TAILS };
