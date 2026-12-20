#!/usr/bin/env node
'use strict';

/**
 * Build ROUTE-LIST.md: every route the server actually mounts, with method, path,
 * auth requirement and source file, plus the request and response shapes for the
 * routes the app needs first.
 *
 * The table comes from the route files, not from API.md, so it cannot inherit a
 * stale document. The shapes are lifted from API.md's own sections, and the docs
 * gate (scripts/check-docs.js) is what keeps API.md honest about method and path.
 *
 *   node scripts/route-list.js > ROUTE-LIST.md
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const app = fs.readFileSync(path.join(ROOT, 'src', 'app.js'), 'utf8');
const api = fs.readFileSync(path.join(ROOT, 'API.md'), 'utf8');

const mounts = {};
for (const m of app.matchAll(/app\.use\(\s*(?:['"]([^'"]+)['"]\s*,\s*)?(\w+)\s*\)/g)) {
  if (m[1] !== undefined) mounts[m[2]] = m[1];
  else if (!(m[2] in mounts)) mounts[m[2]] = '';
}
const required = new Map();
for (const m of app.matchAll(/const\s+(\w+)\s*=\s*require\(\s*['"]\.\/routes\/([\w.-]+)['"]\s*\)/g)) {
  required.set(m[2], m[1]);
}

const routes = [];
for (const file of fs.readdirSync(path.join(ROOT, 'src', 'routes')).sort()) {
  if (!file.endsWith('.js')) continue;
  const name = file.replace(/\.js$/, '');
  const variable = required.get(name);
  const prefix = variable && mounts[variable] !== undefined ? mounts[variable] : '';
  const src = fs.readFileSync(path.join(ROOT, 'src', 'routes', file), 'utf8');

  const re = /router\.(get|post|patch|delete|put)\(\s*['"]([^'"]+)['"]/g;
  let m;
  while ((m = re.exec(src)) !== null) {
    // Look at the registration block: up to the next router.* call.
    const next = src.indexOf('router.', m.index + 6);
    const block = src.slice(m.index, next === -1 ? src.length : next);
    const auth = /requireAuth/.test(block) ? 'token' : /optionalAuth/.test(block) ? 'optional' : 'public';
    const full = `${prefix}${m[2]}`.replace(/\/+/g, '/').replace(/\/+$/, '') || '/';
    routes.push({ method: m[1].toUpperCase(), path: full, auth, file });
  }
}
routes.sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)));

// API.md sections, keyed "METHOD /path", for the routes the app needs first.
const sections = new Map();
const lines = api.split('\n');
for (let i = 0; i < lines.length; i += 1) {
  const line = lines[i];
  if (!/^#{2,4}\s/.test(line)) continue;
  const heading = line.replace(/^#{2,4}\s+/, '');
  let end = lines.length;
  for (let j = i + 1; j < lines.length; j += 1) {
    if (/^#{2,4}\s/.test(lines[j])) { end = j; break; }
  }
  const body = lines.slice(i + 1, end).join('\n').trim();
  for (const part of heading.split('·')) {
    const m = part.trim().match(/^(GET|POST|PATCH|PUT|DELETE)\s+(\S+)$/);
    if (m) sections.set(`${m[1]} ${m[2].split('?')[0].replace(/\/+$/, '') || '/'}`, body);
  }
}

const FIRST = [
  'POST /auth/register', 'POST /auth/login', 'POST /auth/refresh', 'POST /auth/logout', 'GET /auth/me',
  'GET /feed/following', 'GET /feed/for-you', 'GET /explore', 'GET /trending', 'GET /reels', 'GET /posts/audience',
  'POST /posts', 'GET /posts/:id', 'DELETE /posts/:id', 'GET /users/:id/posts',
  'POST /media', 'GET /media/faces',
  'GET /notifications', 'POST /notifications/:id/read', 'POST /notifications/read-all',
  'GET /posts/:id/comments', 'POST /posts/:id/comments', 'DELETE /comments/:id',
  'POST /posts/:id/like', 'DELETE /posts/:id/like', 'POST /posts/:id/repost',
  'POST /users/:id/follow', 'DELETE /users/:id/follow', 'GET /users/:id/followers', 'GET /users/:id/following',
  'GET /search',
  'POST /stories', 'GET /stories', 'POST /stories/:id/view', 'GET /stories/:id/viewers',
];

const out = [];
out.push('# Orbis API route list');
out.push('');
out.push(`Generated from the route files themselves on ${new Date().toISOString().slice(0, 10)}, not from API.md.`);
out.push(`${routes.length} routes, across ${new Set(routes.map((r) => r.file)).size} route files, all mounted in \`src/app.js\`.`);
out.push('');
out.push('`auth` column: `token` = requires a Bearer access token, `optional` = works signed out but returns more signed in, `public` = no auth.');
out.push('');
out.push('## Every route');
out.push('');
out.push('| Method | Path | auth | Source |');
out.push('| --- | --- | --- | --- |');
for (const route of routes) out.push(`| ${route.method} | \`${route.path}\` | ${route.auth} | ${route.file} |`);

out.push('');
out.push('## Gaps the app will hit, and what exists instead');
out.push('');
out.push('These are places where the obvious route name does not exist. Nothing was renamed: this is what the server serves today, and the app should be written against the right-hand column.');
out.push('');
out.push('| The app might expect | What exists |');
out.push('| --- | --- |');
out.push('| `GET /posts/:id/likes` (who liked this) | **nothing** — only `POST /posts/:id/like` and `DELETE /posts/:id/like`. There is no endpoint that lists a post\'s likers. |');
out.push('| `POST /notifications/read` (mark all) | `POST /notifications/read-all`, and `POST /notifications/:id/read` for one |');
out.push('| `GET /stories/:id` (one story) | `GET /stories` returns the active stories grouped by author |');
out.push('| `DELETE /stories/:id` | **nothing** — a story expires, it is not deleted through the API |');
out.push('| `GET /users/:id/posts` | exists, as `GET /users/:id/posts` |');
out.push('');
out.push('## Shapes for the routes the app needs first');
out.push('');
out.push('Each block below is API.md\'s own section for that route, copied verbatim, so the document and the route list cannot disagree about a path without the docs gate failing the build.');
out.push('');
for (const key of FIRST) {
  const section = sections.get(key);
  const route = routes.find((r) => `${r.method} ${r.path}` === key);
  out.push(`### ${key}`);
  out.push('');
  out.push(`auth: ${route ? route.auth : 'MISSING FROM THE SERVER'} | source: ${route ? route.file : '-'}`);
  out.push('');
  if (section) {
    out.push(section);
  } else {
    out.push('_No API.md section found for this path._');
  }
  out.push('');
}

process.stdout.write(`${out.join('\n')}\n`);
