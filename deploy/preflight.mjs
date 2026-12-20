#!/usr/bin/env node
/**
 * Preflight: refuse to push a database, a dependency folder, or a secret.
 *
 * It checks exactly the files git would push: tracked files plus untracked files
 * that are not ignored. So a local .env that .gitignore already covers is fine,
 * but a .env that was force-added is caught.
 *
 * Run by .githooks/pre-commit before every commit, and safe to run by hand:
 *   node deploy/preflight.mjs
 *
 * Exit 1 and print what is wrong, exit 0 with one line when the tree is clean.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';

const MAX_BYTES = 5 * 1024 * 1024;

// Paths that must never be pushed, whatever .gitignore says.
const FORBIDDEN_PATHS = [
  { re: /(^|\/)\.env$/, why: 'a real environment file' },
  { re: /(^|\/)\.env\.(?!example$)[^/]+$/, why: 'a real environment file' },
  { re: /(^|\/)node_modules\//, why: 'installed dependencies' },
  { re: /(^|\/)data\//, why: 'the local database folder' },
  { re: /(^|\/)uploads\//, why: 'uploaded media' },
  { re: /(^|\/)bin\/litestream$/, why: 'the downloaded Litestream binary' },
  { re: /\.(db|db-wal|db-shm|sqlite|sqlite3)$/i, why: 'a database file' },
  { re: /(^|\/)\.(db|orbis\.db)-litestream\//, why: 'Litestream replication metadata' },
  { re: /\.(pem|key|p12|pfx|jks)$/i, why: 'a key or certificate' },
  { re: /(^|\/)id_(rsa|ed25519|ecdsa)$/, why: 'an SSH private key' },
];

// Content that looks like a live credential.
const SECRET_PATTERNS = [
  { re: /\bgh[pousr]_[A-Za-z0-9]{20,}/, why: 'a GitHub token' },
  { re: /\bgithub_pat_[A-Za-z0-9_]{20,}/, why: 'a GitHub token' },
  { re: /\brnd_[A-Za-z0-9]{20,}/, why: 'a Render API key' },
  { re: /\bAKIA[0-9A-Z]{16}\b/, why: 'an AWS access key id' },
  { re: /\bsk-[A-Za-z0-9]{20,}/, why: 'an OpenAI-style API key' },
  { re: /\b00[0-9a-f]{18,}\b/, why: 'a Backblaze application key id' },
  { re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/, why: 'a private key' },
  { re: /(JWT_ACCESS_SECRET|JWT_SECRET)\s*[=:]\s*['"]?[A-Za-z0-9+/=_-]{32,}/, why: 'a real JWT signing secret' },
  { re: /(BACKUP_APP_KEY|BACKUP_KEY_ID|AI_API_KEY|YOUTUBE_API_KEY|WORKER_ADMIN_TOKEN)\s*[=:]\s*['"]?[A-Za-z0-9+/=_-]{16,}/, why: 'a filled-in secret variable' },
  { re: /(api[_-]?key|secret|password|token)\s*[=:]\s*['"][^'"\s]{24,}['"]/i, why: 'a hard-coded credential', strong: true },
];

// Templates that legitimately contain placeholder text.
const TEMPLATES = new Set(['.env.example', 'render.yaml', 'DEPLOY-FREE.md', 'SECRETS.md', 'PUSH.md', 'RENDER-API.md', 'PHONE-GUIDE.md']);

function gitFiles() {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split('\0').filter(Boolean);
}

const files = gitFiles();
const problems = [];

for (const file of files) {
  const name = file.replace(/^\.\//, '');

  for (const rule of FORBIDDEN_PATHS) {
    if (rule.re.test(name)) {
      problems.push(`${name}: ${rule.why} must not be pushed (remove it from git: git rm --cached "${name}")`);
      break;
    }
  }

  let size = 0;
  try {
    size = statSync(name).size;
  } catch {
    continue; // deleted but still in the index; nothing to read
  }
  if (size > MAX_BYTES) {
    problems.push(`${name}: ${(size / 1024 / 1024).toFixed(1)} MB is too big to push`);
    continue;
  }

  let text;
  try {
    text = readFileSync(name, 'utf8');
  } catch {
    continue; // binary; the path rules above are the guard for those
  }
  if (text.includes('\u0000')) continue;

  const isTemplate = TEMPLATES.has(name) || name.endsWith('.example');
  for (const rule of SECRET_PATTERNS) {
    const hit = text.match(rule.re);
    if (!hit) continue;
    // Anything with a shell or template expansion in it is a reference, not a
    // value: "${BACKUP_APP_KEY:-}" is the code that reads the variable.
    if (/[$]<|\{\{|\$\{/.test(hit[0])) continue;
    // A template is allowed to name a variable and show a placeholder. In one,
    // only a value that looks generated (upper and lower case and a digit, the
    // shape of a real random key) counts as a secret.
    if (isTemplate && !/[A-Z]/.test(hit[0].slice(-24))) continue;
    if (isTemplate && !/[0-9]/.test(hit[0].slice(-24))) continue;
    // The loose rule needs a value with a digit and a capital in it. The dev
    // default in config.js and any sentence-shaped placeholder has neither.
    if (rule.strong) {
      const value = hit[0].slice(hit[0].search(/[='"]/) + 1);
      if (!/[0-9]/.test(value) || !/[A-Z]/.test(value)) continue;
    }
    problems.push(`${name}: looks like ${rule.why}: ${hit[0].slice(0, 8)}...`);
    break;
  }
}

if (problems.length) {
  console.error('preflight: refusing to commit\n');
  for (const p of problems) console.error(`  - ${p}`);
  console.error('\nFix the file, or add it to .gitignore if it should never be pushed.');
  process.exit(1);
}

console.log(`preflight: ${files.length} files checked, no database, no dependencies, no secrets`);
