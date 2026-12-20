'use strict';

/**
 * The cast: real photographs, one per person, never reused.
 *
 * Faces are read from a directory at run time, so adding photographs later is
 * dropping files in a folder, not a code change. Every file is used at most
 * once, and the assignment is recorded so the same seed produces the same cast.
 *
 * Each face carries its native pixel size, because a 128x128 source is sharp at
 * 48 dp and soft the moment it is shown large. The generator writes that
 * manifest next to the media, and GET /media/faces answers "can this face carry
 * this size" for the client. When larger photographs arrive, the same mechanism
 * starts allowing them and nothing else changes.
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const IMAGE_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);

/** Native pixel size of an image, via ImageMagick. */
function pixelSize(file) {
  try {
    const out = execFileSync('magick', ['identify', '-format', '%w %h', file], { encoding: 'utf8' }).trim();
    const [width, height] = out.split(/\s+/).map(Number);
    return { width, height };
  } catch (err) {
    return { width: 0, height: 0 };
  }
}

/**
 * @returns {{file:string, path:string, width:number, height:number, sharpAtPx:number}[]}
 *          sorted by filename, so the order is stable across runs
 */
function loadFaces(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => IMAGE_EXT.has(path.extname(name).toLowerCase()))
    .sort()
    .map((name) => {
      const full = path.join(dir, name);
      const { width, height } = pixelSize(full);
      return { file: name, path: full, width, height, sharpAtPx: Math.min(width, height) };
    });
}

/** Can this source carry a request for `px` device pixels without going soft? */
function canCarry(face, px) {
  return Boolean(face) && face.sharpAtPx >= Number(px || 0);
}

/** Copy a face into the media dir under a stable name and return its filename. */
function placeFace(face, mediaDir, personSlug) {
  const ext = path.extname(face.path).toLowerCase();
  const target = path.join(mediaDir, `avatar-${personSlug}${ext}`);
  fs.copyFileSync(face.path, target);
  return path.basename(target);
}

/** Write the manifest the API serves, so the client can ask before it renders. */
function writeManifest(faces, mediaDir, assignments) {
  const manifest = {
    generatedAt: new Date().toISOString(),
    count: faces.length,
    note: 'sharpAtPx is the native short edge: a source smaller than the requested size will be soft.',
    faces: faces.map((face) => ({
      file: face.file,
      width: face.width,
      height: face.height,
      sharpAtPx: face.sharpAtPx,
      // Everything a screen might match on travels with the record: age,
      // expression and setting are fields, not something to parse out of the
      // English description later.
      placed: face.placed || null,
      age: face.age ?? null,
      expression: face.expression ?? null,
      setting: face.setting ?? null,
      description: face.description ?? null,
      person: assignments[face.file] || null,
    })),
  };
  fs.writeFileSync(path.join(mediaDir, 'faces.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

function readManifest(mediaDir) {
  const file = path.join(mediaDir, 'faces.json');
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return null;
  }
}

module.exports = { loadFaces, canCarry, placeFace, writeManifest, readManifest, pixelSize };
