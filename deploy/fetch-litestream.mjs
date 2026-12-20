#!/usr/bin/env node
/**
 * Downloads the Litestream binary into ./bin during the build, verifying the
 * published SHA-256 first. Runs at build time on the host, never on a laptop.
 *
 * LITESTREAM_VERSION can pin a different release.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';

const version = process.env.LITESTREAM_VERSION || '0.5.21';
const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
const asset = `litestream-${version}-linux-${arch}.tar.gz`;
const base = `https://github.com/benbjohnson/litestream/releases/download/v${version}`;

if (existsSync('bin/litestream')) {
  console.log(`[litestream] bin/litestream already present, keeping it`);
  process.exit(0);
}

const sha = async (buf) => createHash('sha256').update(buf).digest('hex');

async function get(url) {
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const sums = (await get(`${base}/checksums.txt`)).toString('utf8');
const line = sums.split('\n').find((l) => l.trim().endsWith(asset));
if (!line) throw new Error(`no checksum for ${asset} in checksums.txt`);
const expected = line.trim().split(/\s+/)[0];

const tarball = await get(`${base}/${asset}`);
const actual = await sha(tarball);
if (actual !== expected) throw new Error(`checksum mismatch for ${asset}: ${actual} != ${expected}`);

writeFileSync(`/tmp/${asset}`, tarball);
mkdirSync('bin', { recursive: true });
execFileSync('tar', ['xzf', `/tmp/${asset}`, '-C', 'bin', 'litestream'], { stdio: 'inherit' });
execFileSync('chmod', ['+x', 'bin/litestream']);
rmSync(`/tmp/${asset}`, { force: true });

const version_out = execFileSync('bin/litestream', ['version'], { encoding: 'utf8' }).trim();
console.log(`[litestream] ${asset} verified (${expected.slice(0, 12)}...) and installed: ${version_out}`);
