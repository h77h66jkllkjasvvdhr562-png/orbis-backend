'use strict';

/**
 * Media generation. Real files that decode and play: JPEGs through ImageMagick
 * and H.264 MP4s through ffmpeg. No placeholders and no zero-byte stand-ins.
 *
 * Arabic is shaped and laid out right-to-left properly. That is not automatic:
 * ImageMagick's plain `-annotate` renders Arabic as disconnected, reversed
 * letters (verified), so text goes through Pango, and video captions go through
 * ffmpeg's drawtext, which is built with libharfbuzz and libfribidi here.
 *
 * What this produces is generated illustration and generated footage. It is not
 * photography, and the report says so.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ARABIC_FONT = 'Noto Naskh Arabic';
const ARABIC_FONT_FILE = '/usr/share/fonts/truetype/noto/NotoNaskhArabic-Regular.ttf';

const PALETTES = [
  ['#0d2b3e', '#2a7f8f'],
  ['#2b1b3d', '#7a4f9e'],
  ['#3d1f1f', '#c2603a'],
  ['#12281c', '#4f9e6a'],
  ['#1f2a3d', '#5d7fbf'],
  ['#3d2f10', '#c2a13a'],
  ['#2d2d2d', '#8f8f8f'],
  ['#0f3d3a', '#3fb8a8'],
];

function run(cmd, args) {
  execFileSync(cmd, args, { stdio: 'pipe' });
}

/**
 * Render to a .part file and rename on success. A batch that is killed mid-render
 * must not leave a truncated MP4 that a later run sees and skips.
 */
function atomically(target, render) {
  // Keep the real extension on the partial file: ffmpeg refuses to guess a muxer
  // for "clip.mp4.part".
  const ext = path.extname(target);
  const partial = `${target.slice(0, -ext.length)}.part${ext}`;
  try {
    fs.unlinkSync(partial);
  } catch (err) {
    // nothing to clean
  }
  render(partial);
  fs.renameSync(partial, target);
}

/** Escape a caption for Pango markup. */
function pangoEscape(text) {
  return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Escape a caption for ffmpeg drawtext. */
function drawtextEscape(text) {
  return String(text).replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\u2019").replace(/%/g, '\\%');
}

/**
 * A post image: a generated illustration with the caption set in Arabic.
 * 1080x1350, JPEG quality 86, textured so it is a real photo-sized file rather
 * than a flat gradient that compresses to nothing.
 */
/**
 * A picture, not a quote card.
 *
 * The old renderer drew the post's own text into the image, so every tile in the
 * grid was a caption baked into a gradient: a wall of quote cards, and a square
 * centre-crop sliced the second line through the glyphs. An image is a picture; the
 * caption is the post and it is already rendered under the picture wherever it
 * belongs.
 *
 * Compositions are chosen by the post's topic and varied by seed: a street, a plate,
 * a room, a queue, a counter, a bus stop, a market, a skyline. No text, no logo.
 */
const SCENES = ['street', 'plate', 'room', 'queue', 'counter', 'busstop', 'market', 'skyline'];

const SCENE_BY_TOPIC = {
  food: 'plate', coffee: 'counter', prices: 'market', work: 'room', traffic: 'busstop',
  family: 'room', football: 'street', tech: 'room', health: 'queue', neighbourhood: 'street',
  comedy: 'street', religion: 'street', school: 'queue', weather: 'skyline', abroad: 'skyline',
  weddings: 'counter', books: 'room', markets: 'market', daytrip: 'skyline', gym: 'room',
  music: 'counter', series: 'room',
};

function sceneSvg({ scene, seed }) {
  const rnd = (n) => {
    // A small deterministic stream per image, so the same seed draws the same picture.
    let a = (seed * 2654435761 + n * 40503) >>> 0;
    a ^= a << 13; a >>>= 0; a ^= a >> 17; a ^= a << 5; a >>>= 0;
    return a / 4294967296;
  };
  const hue = Math.floor(rnd(1) * 360);
  const sky = `hsl(${hue}, 26%, 66%)`;
  const ground = `hsl(${(hue + 28) % 360}, 16%, 32%)`;
  const wall = `hsl(${(hue + 200) % 360}, 12%, ${46 + Math.floor(rnd(2) * 12)}%)`;
  const warm = `hsl(${(hue + 40) % 360}, 55%, 62%)`;
  const indoor = ['plate', 'counter', 'room', 'queue'].includes(scene);
  const parts = [];
  if (indoor) {
    // A room is a wall and a floor, not a sky over a horizon.
    parts.push(`<rect width="1080" height="1350" fill="${wall}"/>`);
    // The table takes two thirds of the frame: a plate against a tall empty wall reads
    // as a diagram of a plate, not as a photograph of a meal.
    parts.push(`<rect y="430" width="1080" height="920" fill="hsl(${(hue + 20) % 360}, 14%, 26%)"/>`);
  } else {
    parts.push(`<rect width="1080" height="1350" fill="${sky}"/>`);
    parts.push(`<rect y="${620 + Math.floor(rnd(3) * 120)}" width="1080" height="900" fill="${ground}"/>`);
  }

  if (scene === 'street' || scene === 'skyline' || scene === 'market' || scene === 'busstop') {
    let x = -40;
    while (x < 1120) {
      const w = 90 + Math.floor(rnd(x + 7) * 150);
      const h = 220 + Math.floor(rnd(x + 11) * 420);
      const top = 900 - h;
      parts.push(`<rect x="${x}" y="${top}" width="${w}" height="${h}" fill="${wall}" opacity="0.95"/>`);
      for (let wy = top + 30; wy < 880; wy += 46) {
        for (let wx = x + 16; wx < x + w - 20; wx += 38) {
          if (rnd(wx + wy) > 0.55) parts.push(`<rect x="${wx}" y="${wy}" width="18" height="24" fill="${warm}" opacity="0.85"/>`);
        }
      }
      x += w + 12 + Math.floor(rnd(x + 3) * 24);
    }
    if (scene === 'busstop') {
      parts.push(`<rect x="120" y="960" width="300" height="14" fill="#2b2b2b"/>`);
      parts.push(`<rect x="130" y="974" width="12" height="150" fill="#2b2b2b"/>`);
      parts.push(`<rect x="398" y="974" width="12" height="150" fill="#2b2b2b"/>`);
      parts.push(`<ellipse cx="700" cy="1180" rx="180" ry="46" fill="#1f1f1f" opacity="0.35"/>`);
    }
    if (scene === 'market') {
      for (let i = 0; i < 6; i += 1) {
        const bx = 60 + i * 165;
        parts.push(`<rect x="${bx}" y="1010" width="140" height="90" fill="#6b4b2a"/>`);
        parts.push(`<path d="M${bx - 14} 1010 L${bx + 154} 1010 L${bx + 120} 950 L${bx + 20} 950 Z" fill="${i % 2 ? warm : '#d9d2c4'}"/>`);
        for (let f = 0; f < 5; f += 1) parts.push(`<circle cx="${bx + 20 + f * 26}" cy="1055" r="16" fill="hsl(${(hue + f * 40) % 360}, 65%, 55%)"/>`);
      }
    }
    // A few people, walking, never more than four.
    for (let i = 0; i < 2 + Math.floor(rnd(9) * 3); i += 1) {
      const px = 120 + rnd(i + 21) * 820;
      const py = 1120 + rnd(i + 31) * 120;
      parts.push(`<circle cx="${px}" cy="${py - 90}" r="22" fill="#2a2a2a" opacity="0.9"/>`);
      parts.push(`<rect x="${px - 18}" y="${py - 66}" width="36" height="96" rx="14" fill="#2a2a2a" opacity="0.9"/>`);
    }
  }

  if (scene === 'plate' || scene === 'counter') {
    const cx = 380 + Math.floor(rnd(4) * 300);
    const cy = 980 + Math.floor(rnd(5) * 40);
    // Table first, with a soft light falloff, then the plate sitting on it.
    parts.push(`<defs>
      <linearGradient id="table" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="hsl(${(hue + 30) % 360}, 26%, 44%)"/>
        <stop offset="1" stop-color="hsl(${(hue + 30) % 360}, 30%, 26%)"/>
      </linearGradient>
      <radialGradient id="glow" cx="0.5" cy="0.2" r="0.8">
        <stop offset="0" stop-color="#ffffff" stop-opacity="0.28"/>
        <stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
      </radialGradient>
      <filter id="soft"><feGaussianBlur stdDeviation="18"/></filter>
    </defs>`);
    parts.push(`<rect y="430" width="1080" height="920" fill="url(#table)"/>`);
    parts.push(`<ellipse cx="${cx}" cy="${cy + 40}" rx="300" ry="70" fill="#000" opacity="0.28" filter="url(#soft)"/>`);
    parts.push(`<ellipse cx="${cx}" cy="${cy}" rx="250" ry="150" fill="#f4eee2"/>`);
    parts.push(`<ellipse cx="${cx}" cy="${cy - 6}" rx="186" ry="108" fill="hsl(${(hue + 18) % 360}, 48%, 40%)"/>`);
    for (let i = 0; i < 9; i += 1) {
      parts.push(`<circle cx="${cx - 120 + rnd(i + 5) * 240}" cy="${cy - 60 + rnd(i + 6) * 110}" r="${10 + Math.floor(rnd(i + 8) * 10)}" fill="hsl(${(hue + 70 + i * 24) % 360}, 48%, 52%)"/>`);
    }
    // A glass and a folded napkin, sized like objects rather than icons.
    const gx = cx + 330;
    parts.push(`<ellipse cx="${gx}" cy="${cy + 66}" rx="60" ry="16" fill="#000" opacity="0.22" filter="url(#soft)"/>`);
    parts.push(`<path d="M${gx - 42} ${cy - 120} L${gx + 42} ${cy - 120} L${gx + 32} ${cy + 62} L${gx - 32} ${cy + 62} Z" fill="#ffffff" opacity="0.34"/>`);
    parts.push(`<path d="M${gx - 34} ${cy - 40} L${gx + 34} ${cy - 40} L${gx + 28} ${cy + 58} L${gx - 28} ${cy + 58} Z" fill="hsl(${(hue + 30) % 360}, 40%, 62%)" opacity="0.55"/>`);
    parts.push(`<rect x="${cx - 430}" y="${cy - 10}" width="150" height="96" rx="6" fill="#efe8da" opacity="0.9" transform="rotate(-8 ${cx - 430} ${cy - 10})"/>`);
    parts.push(`<rect y="0" width="1080" height="1350" fill="url(#glow)"/>`);
  }

  if (scene === 'room' || scene === 'queue') {
    parts.push(`<rect x="90" y="640" width="330" height="360" fill="hsl(${(hue + 180) % 360}, 30%, 74%)" stroke="#3d3d3d" stroke-width="10"/>`);
    parts.push(`<rect x="120" y="900" width="270" height="24" fill="#3d3d3d"/>`);
    parts.push(`<rect x="700" y="720" width="260" height="280" rx="18" fill="hsl(${(hue + 90) % 360}, 24%, 60%)"/>`);
    if (scene === 'queue') {
      for (let i = 0; i < 4; i += 1) {
        const px = 220 + i * 170;
        parts.push(`<circle cx="${px}" cy="960" r="26" fill="#262626" opacity="0.9"/>`);
        parts.push(`<rect x="${px - 20}" y="986" width="40" height="120" rx="16" fill="#262626" opacity="0.9"/>`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350">${parts.join('')}</svg>`;
}

function renderPostImage({ dir, filename, caption, palette, seed, topic }) {
  const target = path.join(dir, filename);
  const scene = SCENE_BY_TOPIC[topic] || SCENES[Math.abs(seed) % SCENES.length];
  const svg = sceneSvg({ scene, seed: Math.abs(seed) || 1 });
  const svgFile = path.join(dir, `.${path.basename(filename, '.jpg')}.svg`);
  fs.writeFileSync(svgFile, svg);
  atomically(target, (partial) => {
    // Grain and falloff are applied at half resolution and then scaled up: the same
    // look for about a quarter of the time, and the noise softens slightly on the way
    // up, which reads more like film than like a filter.
    run('magick', [
      '-background', 'none', svgFile,
      '-resize', '540x675^', '-gravity', 'center', '-extent', '540x675',
      '-attenuate', '0.5', '+noise', 'Gaussian',
      '-vignette', '0x90+0+0',
      '-resize', '1080x1350',
      '-modulate', '104,96,100',
      '-quality', '86', partial,
    ]);
  });
  fs.rmSync(svgFile, { force: true });
  return target;
}

/**
 * A reel: a slow move over a generated illustration, with the caption in a band
 * at the bottom. Something in the frame moves, so it reads as video rather than
 * as a caption card, and it is honestly a generated illustration with motion
 * rather than footage of anything.
 *
 * The caption is wrapped to a readable measure and may take three lines. If it
 * would still overflow, the type shrinks. Long lines running off both edges of a
 * full-screen surface read as a broken app, which is what this replaced.
 */
/**
 * The caption font for clips is Noto Naskh Arabic, which is Arabic-only: it has
 * no Latin letters and no ASCII punctuation. Anything outside its coverage
 * renders as an empty box, which is what the app caught on a caption containing
 * straight quotes. drawtext takes one font and does no per-glyph fallback, so the
 * caption is mapped onto characters the font actually has, and anything left
 * over is dropped rather than printed as tofu.
 */
const CAPTION_MAP = [
  [/[\u201c\u201d"]/g, '«'],
  [/[\u2018\u2019']/g, ''],
  [/…/g, '...'],
  [/\?/g, '؟'],
  [/;/g, '؛'],
  [/\(\s*/g, ''], [/\s*\)/g, ''],
  [/[-\u2013\u2014]/g, ' '],
  [/[\/\\*=_\[\]{}<>|~^`]/g, ' '],
];

function clipCaption(raw) {
  let text = String(raw || '');
  for (const [pattern, to] of CAPTION_MAP) text = text.replace(pattern, to);
  // Keep only what the font can draw: Arabic, digits, and the few punctuation
  // marks Noto Naskh Arabic carries.
  text = text.replace(/[^\u0600-\u06FF\uFE70-\uFEFF0-9.!«»:،؛؟\s]/g, '');
  return text.replace(/[ \t]+/g, ' ').trim();
}

function renderClip({ dir, filename, caption, illustration, palette, seed, seconds = 14, crf = 22 }) {
  const target = path.join(dir, filename);
  const base = path.basename(filename, '.mp4');
  const [from, to] = palette || PALETTES[seed % PALETTES.length];
  const c0 = `0x${from.replace('#', '')}`;
  const c1 = `0x${to.replace('#', '')}`;

  // Wrap to about 28 characters, at most three lines.
  const words = clipCaption(caption).replace(/\s+/g, ' ').trim().split(' ');
  const lines = [];
  let line = '';
  for (const word of words) {
    if ((line + ' ' + word).trim().length > 28 && line) {
      lines.push(line.trim());
      line = word;
    } else {
      line = (line + ' ' + word).trim();
    }
    if (lines.length === 3) break;
  }
  if (line && lines.length < 3) lines.push(line.trim());
  // If the wrap stopped before the end of the post, say so: a caption that ends
  // mid-sentence reads as a rendering bug, and the font has no ellipsis glyph, so
  // three dots are drawn instead.
  const consumed = lines.join(' ').split(' ').filter(Boolean).length;
  const truncated = consumed < words.filter(Boolean).length;
  if (truncated) lines[lines.length - 1] = `${lines[lines.length - 1]} ...`;
  const text = lines.join('\n');
  const fontSize = lines.length >= 3 ? 34 : lines.length === 2 ? 38 : 42;

  // The caption is a soft, rounded band rather than a hard rectangle sitting on
  // the picture: a rounded panel with feathered edges, inset from the frame, so
  // it reads as part of the image instead of a debug overlay.
  const bandWidth = 640;
  const pad = 26;
  const radius = 30;
  const textFile = path.join(dir, `${base}-cap-txt.png`);
  const bandFile = path.join(dir, `${base}-cap.png`);
  run('magick', [
    '-background', 'none',
    '-fill', 'white',
    '-font', ARABIC_FONT,
    '-pointsize', String(fontSize),
    '-size', `${bandWidth - 2 * pad}x`,
    `pango:<span foreground="white">${pangoEscape(text)}</span>`,
    textFile,
  ]);
  const textHeight = Number(
    execFileSync('magick', ['identify', '-format', '%h', textFile], { encoding: 'utf8' }).trim() || 0
  );
  const bandHeight = textHeight + 2 * pad;
  run('magick', [
    '-size', `${bandWidth}x${bandHeight}`,
    'xc:none',
    '-fill', 'rgba(0,0,0,0.58)',
    '-draw', `roundrectangle 0,0,${bandWidth - 1},${bandHeight - 1},${radius},${radius}`,
    '-blur', '0x7',
    bandFile,
  ]);
  run('magick', [bandFile, textFile, '-gravity', 'center', '-compose', 'over', '-composite', bandFile]);
  fs.rmSync(textFile, { force: true });

  // A slow zoom over the illustration, or a drifting gradient when there is no
  // illustration to move over.
  const hasPlate = illustration && fs.existsSync(illustration);
  const source = hasPlate
    ? ['-loop', '1', '-framerate', '25', '-i', illustration]
    : ['-f', 'lavfi', '-i', `gradients=s=1080x1350:c0=${c0}:c1=${c1}:d=${seconds}:speed=0.04`];

  const zoom = hasPlate
    ? "scale=1080:1350:force_original_aspect_ratio=increase,crop=1080:1350,zoompan=z='min(zoom+0.0006,1.10)':d=400:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=720x1280:fps=25"
    : 'scale=720:1280';

  const filter = [
    `[0:v]${zoom},noise=alls=6:allf=t[bg]`,
    `[bg][1:v]overlay=x=(W-w)/2:y=H-h-44[out]`,
  ].join(';');

  atomically(target, (partial) => {
    run('ffmpeg', [
      '-hide_banner', '-loglevel', 'error', '-y',
      ...source,
      '-i', bandFile,
      '-filter_complex', filter,
      '-map', '[out]',
      '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(crf),
      '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      '-t', String(seconds),
      partial,
    ]);
  });

  fs.rmSync(bandFile, { force: true });
  return target;
}

/**
 * A generated illustration of a place: sky, a low sun, a skyline standing on a
 * horizon, lit windows, and a street band in front. Text-free, so a clip can lay
 * its own caption over it without printing two captions in one frame.
 *
 * This replaced a plain colour field, which read on screen as a caption card on
 * a gradient rather than as a place.
 */
function hexToRgb(hex) {
  const clean = String(hex).replace('#', '');
  return [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16));
}

function mix(a, b, t) {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  const at = Math.max(0, Math.min(1, t));
  const out = [r1, g1, b1].map((v, i) => Math.round(v + ([r2, g2, b2][i] - v) * at));
  return `#${out.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

function alpha(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

/** Small deterministic generator, so a seed always draws the same scene. */
function sceneRng(seed) {
  let state = (seed * 2654435761) % 4294967296;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

function renderIllustration({ dir, filename, palette, seed }) {
  const [from, to] = palette || PALETTES[seed % PALETTES.length];
  const target = path.join(dir, filename);
  const rand = sceneRng(seed + 7);
  const W = 1080;
  const H = 1350;
  const horizon = Math.round(H * (0.56 + rand() * 0.1));

  const skyTop = mix(from, '#000000', 0.25);
  const skyBottom = mix(from, to, 0.6);
  const ground = mix(from, '#000000', 0.45);
  const tower = mix(from, '#000000', 0.62);
  const lit = mix(to, '#ffffff', 0.35);

  const draw = [];
  // sun, low and soft
  const sunX = Math.round(W * (0.18 + rand() * 0.64));
  const sunY = Math.round(horizon * (0.22 + rand() * 0.45));
  const sunR = Math.round(52 + rand() * 74);
  draw.push(`fill ${alpha(lit, 0.45)} stroke none circle ${sunX},${sunY} ${sunX + sunR},${sunY}`);
  draw.push(`fill ${alpha(lit, 0.25)} stroke none circle ${sunX},${sunY} ${sunX + Math.round(sunR * 1.9)},${sunY}`);

  // skyline: towers of different heights standing on the horizon
  let x = -60;
  while (x < W + 60) {
    const width = Math.round(58 + rand() * 150);
    const height = Math.round(horizon * (0.14 + rand() * 0.5));
    const top = horizon - height;
    draw.push(`fill ${alpha(tower, 0.94)} stroke none rectangle ${x},${top} ${x + width},${horizon}`);
    // lit windows
    const cols = Math.max(1, Math.floor(width / 34));
    const rows = Math.max(1, Math.floor(height / 42));
    for (let c = 0; c < cols; c += 1) {
      for (let r = 0; r < rows; r += 1) {
        if (rand() > 0.42) continue;
        const wx = x + 12 + c * 34;
        const wy = top + 14 + r * 42;
        draw.push(`fill ${alpha(lit, 0.35 + rand() * 0.5)} stroke none rectangle ${wx},${wy} ${wx + 14},${wy + 18}`);
      }
    }
    x += width + Math.round(4 + rand() * 26);
  }

  // ground and a street band in front of the skyline
  draw.push(`fill ${alpha(ground, 1)} stroke none rectangle 0,${horizon} ${W},${H}`);
  // The street bands stay in the upper part of the ground. Drawn lower they sit
  // under the caption panel, and because the panel is translucent they show
  // through it as two hard horizontal streaks across the caption.
  const groundDepth = H - horizon;
  const roadY = horizon + Math.round(groundDepth * (0.06 + rand() * 0.1));
  draw.push(`fill ${alpha(mix(ground, '#ffffff', 0.1), 1)} stroke none rectangle 0,${roadY} ${W},${roadY + 24}`);
  draw.push(`fill ${alpha(mix(ground, '#ffffff', 0.06), 1)} stroke none rectangle 0,${roadY + Math.round(groundDepth * 0.22)} ${W},${roadY + 12 + Math.round(groundDepth * 0.22)}`);

  const args = [
    '-size', `${W}x${H}`,
    `gradient:${skyTop}-${skyBottom}`,
    '-draw', draw.join(' '),
    // texture, so it is a real photo-sized file and not a flat field
    '(', '-size', `${W}x${H}`, 'plasma:fractal', '-blur', '0x1', '-colorspace', 'Gray', ')',
    '-compose', 'overlay', '-composite',
    '-attenuate', '0.22', '+noise', 'Gaussian',
    '-quality', '84',
    target,
  ];
  atomically(target, (partial) => {
    run('magick', [...args.slice(0, -1), partial]);
  });
  return target;
}

/**
 * Initials avatar for accounts that only ever appear as a byline.
 *
 * One glyph, not two or three: at 40dp on a notification row three connected Arabic
 * letters read as a word, and "مؤح" is not an abbreviation of anything. The glyph is
 * trimmed to its own bounding box before it is sized and placed, because an Arabic
 * letter's descender puts a text-box centre visibly low, and it is sized to a fixed
 * share of the canvas so a م and an ا occupy the same space on every plate.
 */
function renderInitialsAvatar({ dir, filename, initial, palette, seed }) {
  const [from, to] = palette || PALETTES[seed % PALETTES.length];
  const target = path.join(dir, filename);
  const glyphFile = path.join(dir, `.${path.basename(filename, '.jpg')}-glyph.png`);
  atomically(target, (partial) => {
    // The glyph, alone on nothing, large enough that the trim is exact.
    run('magick', [
      '-background', 'none', '-fill', 'white', '-font', ARABIC_FONT, '-pointsize', '320',
      `pango:<b>${pangoEscape(initial)}</b>`,
      '-trim', '+repage',
      glyphFile,
    ]);
    // 45% of the canvas height, whatever the glyph's natural size.
    run('magick', [
      '-size', '400x400', `gradient:${from}-${to}`,
      '(', glyphFile, '-resize', 'x180', ')',
      '-gravity', 'center', '-compose', 'over', '-composite',
      '-quality', '88', partial,
    ]);
  });
  fs.rmSync(glyphFile, { force: true });
  return target;
}

function sizeOf(file) {
  try {
    return fs.statSync(file).size;
  } catch (err) {
    return 0;
  }
}

module.exports = { renderPostImage, renderClip, renderIllustration, renderInitialsAvatar, sizeOf, PALETTES, ARABIC_FONT_FILE };
