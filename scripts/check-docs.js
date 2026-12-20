#!/usr/bin/env node
'use strict';

/**
 * API.md must document every route the server mounts, matched exactly.
 *
 * Two failures this prevents. The first is quiet: a route ships and the
 * reference the app is written against never mentions it. The second is quieter:
 * a substring match says "/chat is documented" because "/ai/chat" contains it,
 * so a ghost route passes the gate. Every route here is matched as a whole
 * "### METHOD /path" heading, with the path compared exactly.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
const api = fs.readFileSync(path.join(ROOT, 'API.md'), 'utf8');

// app.use('/prefix', routes) and app.use(routes), single or double quoted.
const mounts = {};
for (const m of app.matchAll(/app\.use\(\s*(?:['"]([^'"]+)['"]\s*,\s*)?(\w+)\s*\)/g)) {
  if (m[1] !== undefined) mounts[m[2]] = m[1];
  else if (!(m[2] in mounts)) mounts[m[2]] = '';
}

const required = new Map();
for (const m of app.matchAll(/const\s+(\w+)\s*=\s*require\(\s*['"]\.\/routes\/([\w.-]+)['"]\s*\)/g)) {
  required.set(m[2], m[1]);
}

// Every "### METHOD /path" heading in API.md, as an exact set.
// One heading may document several routes: "### GET /a · POST /b · DELETE /c".
const documented = new Set();
for (const line of api.split('\n')) {
  if (!/^#{2,4}\s/.test(line)) continue;
  const heading = line.replace(/^#{2,4}\s+/, '');
  for (const part of heading.split('·')) {
    const m = part.trim().match(/^(GET|POST|PATCH|PUT|DELETE)\s+(\S+)$/);
    if (m) {
      // A heading may carry a query string for documentation; the route path is
      // what is before the '?', and '/' must stay '/'.
      const bare = m[2].split('?')[0].replace(/\/+$/, '') || '/';
      documented.add(`${m[1]} ${bare}`);
    }
  }
}

const missing = [];
let checked = 0;

for (const file of fs.readdirSync(path.join(ROOT, 'src', 'routes'))) {
  if (!file.endsWith('.js')) continue;
  const name = file.replace(/\.js$/, '');
  const variable = required.get(name);
  const prefix = variable && mounts[variable] !== undefined ? mounts[variable] : '';
  const src = fs.readFileSync(path.join(ROOT, 'src', 'routes', file), 'utf8');

  for (const m of src.matchAll(/router\.(get|post|patch|delete|put)\(\s*['"]([^'"]+)['"]/g)) {
    const full = `${prefix}${m[2]}`.replace(/\/+/g, '/').replace(/\/+$/, '') || '/';
    const key = `${m[1].toUpperCase()} ${full}`;
    checked += 1;
    if (!documented.has(key)) missing.push(`${key}  (${file})`);
  }
}

if (missing.length) {
  process.stdout.write(`API.md is missing ${missing.length} of ${checked} routes (matched exactly, method and path):\n`);
  for (const line of missing) process.stdout.write(`  ${line}\n`);
  process.exit(1);
}

process.stdout.write(`RESULT: API.md documents all ${checked} mounted routes (method and path matched exactly)\n`);
