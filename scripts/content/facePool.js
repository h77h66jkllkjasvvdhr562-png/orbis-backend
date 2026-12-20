'use strict';

/**
 * The face pool.
 *
 * 191 photographs arrived in two folders with a manifest each, made for the
 * accounts that were still carrying an initials tile. This module reads those
 * manifests, matches each face to an account whose first name implies the same
 * gender, and places the file as avatar-<username>.jpg so the rest of the system
 * (the cast check, the manifest, the API) treats it exactly like a cast face.
 *
 * Nothing here invents a face or reuses one: a file is placed once, and what is
 * left over is reported so the next batch is a list of names rather than a guess.
 */

const fs = require('fs');
const path = require('path');

const cast = require('./cast');

const SEX_LABELS = { man: 'male', male: 'male', woman: 'female', female: 'female' };

// A third label in a future batch must fail loudly rather than quietly landing
// nobody: a photograph that matches no account is invisible until a screen shows
// a letter where a face should be.
const KNOWN_SEX_LABELS = Object.keys(SEX_LABELS);

/** The expression, read once at import and then stored as a field. */
// Ordered: the first match wins, so the specific readings come before the
// general ones. A photograph with no expression in its description gets null
// rather than a guess.
const EXPRESSIONS = [
  ['small closed-mouth smile', 'smiling'],
  ['closed-mouth smile', 'smiling'],
  ['small smile', 'smiling'],
  ['smil', 'smiling'],
  ['laugh', 'laughing'],
  ['grin', 'grinning'],
  ['thinking', 'thinking'],
  ['calm expression', 'calm'],
  ['serious', 'serious'],
  ['frown', 'frowning'],
  ['surpris', 'surprised'],
  ['neutral expression', 'neutral'],
  ['mouth closed', 'neutral'],
  ['eyes lowered', 'looking down'],
  ['looking down', 'looking down'],
  ['looking just past the camera', 'looking away'],
  ['looking off to one side', 'looking away'],
  ['looking to one side', 'looking away'],
  ['looking straight at the camera', 'direct gaze'],
];

function expressionOf(description) {
  const text = String(description || '').toLowerCase();
  for (const [needle, label] of EXPRESSIONS) if (text.includes(needle)) return label;
  return null;
}

/** Read every manifest under the given directories into one pool. */
function loadPool(dirs) {
  const entries = [];
  for (const dir of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    const manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const rows = Array.isArray(manifest) ? manifest : manifest.faces || manifest.items || [];
    for (const row of rows) {
      const file = path.join(dir, row.file);
      if (!fs.existsSync(file)) continue;
      const rawSex = String(row.sex_presentation || row.gender || '').toLowerCase();
      const sex = SEX_LABELS[rawSex];
      if (!sex) {
        throw new Error(
          `face pool: ${row.file} says sex_presentation "${rawSex}", which is not one of ${KNOWN_SEX_LABELS.join(', ')}. ` +
            'Add the label to SEX_LABELS rather than letting the photograph go unplaced.'
        );
      }
      entries.push({
        file: row.file,
        path: file,
        sex,
        age: row.approx_age ?? row.age ?? null,
        expression: expressionOf(row.description),
        description: row.description || '',
        setting: row.setting || '',
        source: path.basename(dir),
      });
    }
  }
  return entries;
}

/**
 * Give every account that has no photograph one from the pool, matching gender.
 *
 * people: the generator's account records, each with {username, female, face}
 * Returns { placed: [{entry, person, placed}], pool: what is left, bySex }.
 */
function assign({ people, mediaDir, pool, rng }) {
  const placed = [];
  const used = new Set();
  const bySex = { male: 0, female: 0 };
  const free = { male: pool.filter((e) => e.sex === 'male'), female: pool.filter((e) => e.sex === 'female') };

  const order = people.filter((person) => !person.face);
  // Deterministic shuffle so a rerun with the same seed hands out the same faces.
  const shuffled = rng ? rng.sample(order, order.length) : order;
  for (const person of shuffled) {
    const sex = person.female ? 'female' : 'male';
    const entry = free[sex].shift();
    if (!entry) continue;
    used.add(entry.file);
    const slug = person.username.replace(/[^a-z0-9._-]/gi, '').toLowerCase();
    const filename = `avatar-${slug}${path.extname(entry.file).toLowerCase()}`;
    const target = path.join(mediaDir, filename);
    if (!fs.existsSync(target)) fs.copyFileSync(entry.path, target);
    const size = cast.pixelSize(target);
    person.face = `/uploads/${filename}`;
    person.faceFile = entry.file;
    person.faceSource = 'pool';
    person.faceDescription = entry.description;
    placed.push({
      entry,
      person,
      placed: filename,
      width: size.width,
      height: size.height,
      sharpAtPx: Math.min(size.width, size.height),
      age: entry.age,
      expression: entry.expression,
      setting: entry.setting,
      description: entry.description,
    });
    bySex[sex] += 1;
  }

  const left = pool.filter((entry) => !used.has(entry.file));
  return {
    placed,
    left,
    bySex,
    leftBySex: {
      male: left.filter((e) => e.sex === 'male').length,
      female: left.filter((e) => e.sex === 'female').length,
    },
  };
}

/** What the manifests carry besides a file name, so the report can say. */
function describeManifests(dirs) {
  const out = [];
  for (const dir of dirs) {
    const manifestPath = path.join(dir, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const rows = Array.isArray(manifest) ? manifest : manifest.faces || manifest.items || [];
    const keys = new Set();
    for (const row of rows) for (const key of Object.keys(row)) keys.add(key);
    out.push({ dir: path.basename(dir), entries: rows.length, fields: [...keys].sort() });
  }
  return out;
}

module.exports = { loadPool, assign, describeManifests, KNOWN_SEX_LABELS, expressionOf };
