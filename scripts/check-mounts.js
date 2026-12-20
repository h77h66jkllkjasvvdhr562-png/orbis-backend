#!/usr/bin/env node
'use strict';

/**
 * Every route file in src/routes must be mounted on the app.
 *
 * A router that is written but never wired cannot fail a test: the suite passes
 * because the thing under test is not the thing that ships. That is the same
 * shape as a debug asset folder shadowing the real one, so it is checked here
 * rather than left to be noticed.
 *
 *   node scripts/check-mounts.js
 */

const fs = require('fs');
const path = require('path');

const ROUTES_DIR = path.join(__dirname, '..', 'src', 'routes');
const APP_FILE = path.join(__dirname, '..', 'src', 'app.js');

const app = fs.readFileSync(APP_FILE, 'utf8');

// const fooRoutes = require('./routes/foo');
const requires = new Map();
for (const match of app.matchAll(/const\s+(\w+)\s*=\s*require\(\s*'\.\/routes\/([\w.-]+)'\s*\)/g)) {
  requires.set(match[2], match[1]);
}

// app.use(fooRoutes) or app.use(fooRoutes); with a comment after it
const mounted = new Set();
for (const match of app.matchAll(/app\.use\(\s*(?:'[^']*'\s*,\s*)?(\w+)/g)) mounted.add(match[1]);

const files = fs
  .readdirSync(ROUTES_DIR)
  .filter((name) => name.endsWith('.js'))
  .map((name) => name.replace(/\.js$/, ''))
  .sort();

const problems = [];
for (const name of files) {
  const variable = requires.get(name);
  if (!variable) {
    problems.push(`${name}.js: never required in src/app.js`);
    continue;
  }
  if (!mounted.has(variable)) {
    problems.push(`${name}.js: required as ${variable} but never passed to app.use()`);
  }
}

for (const [name, variable] of requires) {
  if (!files.includes(name)) problems.push(`${name}: required as ${variable} but src/routes/${name}.js does not exist`);
}

if (problems.length) {
  console.log('MOUNTS: FAILED');
  for (const problem of problems) console.log(`  ${problem}`);
  process.exit(1);
}

console.log(`MOUNTS: all ${files.length} route files in src/routes are mounted`);
