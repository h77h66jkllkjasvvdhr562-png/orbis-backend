#!/usr/bin/env node
'use strict';

/**
 * No export string may carry a template token.
 *
 * A `{city}` that never got substituted is invisible to every other check: the
 * row is valid, the API returns 200, the shape is right, and the user reads the
 * braces on their screen. The inbox caught one in a conversation preview, so this
 * walks every JSON file in the export, at any depth, and fails on any
 * brace-delimited token.
 *
 * It fails rather than skips when the export it is meant to scan is missing: a
 * skip in CI is a green tick over an unchecked artifact.
 *
 *   node scripts/check-placeholders.js [export-dir]
 */

const fs = require('fs');
const path = require('path');

const dir = process.argv[2] || path.join(__dirname, '..', 'content-export');
// Anything between braces, whatever its script or spacing: {city}, {city name},
// {city-name}, {مدينة}, {0}. Narrowing this to ASCII identifiers is how the first
// version of this check would have passed an Arabic token.
const TOKEN = /\{[^{}\n]{1,80}\}/;

if (!fs.existsSync(dir)) {
  console.error(`PLACEHOLDERS: FAILED — no export at ${dir} to scan (run scripts/content/export.js first)`);
  process.exit(1);
}

const files = [];
(function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.isFile() && entry.name.endsWith('.json')) files.push(full);
  }
})(dir);

if (files.length === 0) {
  console.error(`PLACEHOLDERS: FAILED — ${dir} contains no JSON to scan, so this proves nothing`);
  process.exit(1);
}

const hits = [];
let scanned = 0;

function walkValue(value, file, where) {
  if (typeof value === 'string') {
    scanned += 1;
    const match = value.match(TOKEN);
    if (match) hits.push({ file: path.relative(dir, file), where, token: match[0], sample: value.slice(0, 90) });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => walkValue(item, file, `${where}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, inner] of Object.entries(value)) walkValue(inner, file, where ? `${where}.${key}` : key);
  }
}

for (const file of files) {
  walkValue(JSON.parse(fs.readFileSync(file, 'utf8')), file, '');
}

if (hits.length) {
  console.log(`PLACEHOLDERS: FAILED — ${hits.length} string(s) still carry a template token`);
  for (const hit of hits.slice(0, 20)) console.log(`  ${hit.file} ${hit.where} ${hit.token} -> ${hit.sample}`);
  process.exit(1);
}

console.log(`PLACEHOLDERS: ${scanned} strings scanned across ${files.length} JSON files, none carry a template token`);
