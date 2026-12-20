'use strict';

/**
 * Pixels, not words.
 *
 * The judge reads text, and text cannot tell a clip from a logo card. Two checks
 * here, one that always works and one that needs a model:
 *
 * 1. A clip we host can be read directly: five frames a second apart, scaled to
 *    32x57, and two numbers that separate a video from a still with a title on
 *    it. Motion is the mean change between consecutive frames; detail is the
 *    spread of values inside a frame. A static card has almost no motion, and a
 *    flat colour has almost no detail, and either one is refused as
 *    `static_frame`. This needs ffmpeg on the machine; when it is missing the
 *    check is skipped and the log says so rather than pretending it ran.
 *
 * 2. A clip we do not host (YouTube) still ships a thumbnail, and the thumbnail
 *    is enough to catch the worst cases: a logo, a wall of text, a colour card.
 *    That one needs the model, because decoding a JPEG to judge it would mean a
 *    native image library in a server that deliberately has none. Without a key
 *    it is skipped and logged.
 */

const { spawn, spawnSync } = require('child_process');
const fs = require('fs');

const FRAME_W = 32;
const FRAME_H = 57;
const FRAME_BYTES = FRAME_W * FRAME_H * 3;
const FRAMES = 5;

function ffmpegBinary() {
  return (process.env.WORKER_FFMPEG || 'ffmpeg').trim();
}

let probed = null;

/** Is ffmpeg usable here? Asked once, remembered. */
function ffmpegAvailable() {
  if (probed !== null) return probed;
  try {
    const result = spawnSync(ffmpegBinary(), ['-version'], { timeout: 4000 });
    probed = result.status === 0;
  } catch (err) {
    probed = false;
  }
  return probed;
}

function readFrames(filePath) {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpegBinary(), [
      '-v', 'error',
      '-i', filePath,
      '-vf', `fps=1,scale=${FRAME_W}:${FRAME_H}`,
      '-frames:v', String(FRAMES),
      '-f', 'rawvideo',
      '-pix_fmt', 'rgb24',
      '-',
    ]);
    const chunks = [];
    let size = 0;
    child.stdout.on('data', (chunk) => {
      chunks.push(chunk);
      size += chunk.length;
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0 && size === 0) return reject(new Error(`ffmpeg exited ${code}`));
      resolve(Buffer.concat(chunks, size));
    });
  });
}

function statsForFrame(buffer, offset) {
  let sum = 0;
  let sumSq = 0;
  const n = FRAME_BYTES;
  for (let i = 0; i < n; i += 1) {
    const v = buffer[offset + i];
    sum += v;
    sumSq += v * v;
  }
  const mean = sum / n;
  return { mean, stddev: Math.sqrt(Math.max(0, sumSq / n - mean * mean)) };
}

/**
 * @returns {Promise<{checked:boolean, frames:number, motion:number, detail:number,
 *                    flat:boolean, reason?:string}>}
 */
async function analyseFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return { checked: false, frames: 0, motion: 0, detail: 0, flat: false, reason: 'file_missing' };
  }
  if (!ffmpegAvailable()) {
    return { checked: false, frames: 0, motion: 0, detail: 0, flat: false, reason: 'ffmpeg_missing' };
  }

  let buffer;
  try {
    buffer = await readFrames(filePath);
  } catch (err) {
    return { checked: false, frames: 0, motion: 0, detail: 0, flat: false, reason: `ffmpeg_error: ${String(err.message).slice(0, 120)}` };
  }

  const frames = Math.floor(buffer.length / FRAME_BYTES);
  if (frames === 0) {
    return { checked: false, frames: 0, motion: 0, detail: 0, flat: false, reason: 'no_frames_decoded' };
  }

  const frameStats = [];
  for (let f = 0; f < frames; f += 1) frameStats.push(statsForFrame(buffer, f * FRAME_BYTES));

  let motion = 0;
  let pairs = 0;
  for (let f = 1; f < frames; f += 1) {
    let diff = 0;
    for (let i = 0; i < FRAME_BYTES; i += 1) {
      diff += Math.abs(buffer[f * FRAME_BYTES + i] - buffer[(f - 1) * FRAME_BYTES + i]);
    }
    motion += diff / FRAME_BYTES;
    pairs += 1;
  }
  motion = pairs ? motion / pairs : 0;
  const detail = frameStats.reduce((acc, s) => acc + s.stddev, 0) / frames;

  // A still with a title on it has no motion at all, whatever detail the text
  // adds: a card of type scores 28 on detail and 0 on motion, and a real clip
  // measured here scores 2.7. So motion is the deciding number and detail is
  // carried in the evidence to explain a borderline call. The threshold is low
  // on purpose: a locked-off camera still catches the people in front of it.
  const flat = frames >= 2 && motion < 0.75;

  return {
    checked: true,
    frames,
    motion: Math.round(motion * 100) / 100,
    detail: Math.round(detail * 100) / 100,
    flat,
  };
}

/**
 * The thumbnail check, for a clip we do not host. One image, one question, one
 * sentence. It can only refuse: a model saying "this looks real" does not add a
 * clip that the rules already refused.
 */
async function reviewThumbnail(url, provider) {
  if (!url) return { checked: false, reason: 'no_thumbnail' };
  if (!provider || !provider.isConfigured || !provider.isConfigured()) {
    return { checked: false, reason: 'model_not_configured' };
  }
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) return { checked: false, reason: `thumbnail_http_${response.status}` };
    const type = response.headers.get('content-type') || 'image/jpeg';
    if (!/^image\//.test(type)) return { checked: false, reason: 'not_an_image' };
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 2 * 1024 * 1024) return { checked: false, reason: 'thumbnail_too_large' };

    const result = await provider.complete({
      temperature: 0,
      maxTokens: 80,
      messages: [
        {
          role: 'system',
          content:
            'You look at one video thumbnail for a social app. Answer with one line of JSON: ' +
            '{"real":true|false,"reason":"one short sentence"}. ' +
            'real is false when the image is a logo, a colour card, a wall of text, a stock graphic with no scene, ' +
            'or too blurred or dark to see anything. real is true when it shows an actual scene, place or person.',
        },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Thumbnail:' },
            { type: 'image_url', image_url: { url: `data:${type};base64,${bytes.toString('base64')}` } },
          ],
        },
      ],
    });

    const raw = String(result.text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
    const parsed = JSON.parse(raw);
    if (typeof parsed.real !== 'boolean') return { checked: false, reason: 'unreadable_answer' };
    return { checked: true, real: parsed.real, reason: String(parsed.reason || '').slice(0, 200), usage: result.usage || null };
  } catch (err) {
    return { checked: false, reason: `thumbnail_error: ${String(err.message).slice(0, 120)}` };
  }
}

module.exports = { analyseFile, reviewThumbnail, ffmpegAvailable };
