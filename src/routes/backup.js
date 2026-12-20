'use strict';

/**
 * GET /admin/backup - a consistent, self-contained snapshot of everything the
 * app owns: the SQLite database plus every uploaded file, packed into one
 * gzipped tar. Guarded by the BACKUP_TOKEN environment variable; if that is
 * not set the route does not exist.
 */

const express = require('express');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const db = require('../db');
const config = require('../config');

const router = express.Router();

const MAX_TOTAL_BYTES = 200 * 1024 * 1024; // refuse rather than buffer forever

function octal(value, width) {
  return value.toString(8).padStart(width - 1, '0') + '\0';
}

function splitName(name) {
  const bytes = Buffer.byteLength(name, 'utf8');
  if (bytes <= 100) return { prefix: '', name };
  const slash = name.lastIndexOf('/', Math.min(name.length, 155));
  if (slash > 0 && Buffer.byteLength(name.slice(slash + 1), 'utf8') <= 100) {
    return { prefix: name.slice(0, slash), name: name.slice(slash + 1) };
  }
  return { prefix: '', name: name.slice(-100) };
}

function tarHeader(name, size, mtimeSeconds) {
  const header = Buffer.alloc(512, 0);
  const parts = splitName(name);
  header.write(parts.name, 0, 100, 'utf8');
  header.write(octal(0o644, 8), 100, 8); // mode
  header.write(octal(0, 8), 108, 8); // uid
  header.write(octal(0, 8), 116, 8); // gid
  header.write(octal(size, 12), 124, 12);
  header.write(octal(Math.max(0, Math.floor(mtimeSeconds)), 12), 136, 12);
  header.write('        ', 148, 8); // checksum placeholder
  header.write('0', 156, 1); // regular file
  header.write('ustar\0', 257, 6);
  header.write('00', 263, 2);
  header.write('orbis', 265, 32);
  header.write('orbis', 297, 32);
  header.write(octal(0, 8), 329, 8);
  header.write(octal(0, 8), 337, 8);
  if (parts.prefix) header.write(parts.prefix, 345, 155, 'utf8');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i];
  header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8);
  return header;
}

function buildTar(entries) {
  const chunks = [];
  for (const entry of entries) {
    const data = entry.data;
    chunks.push(tarHeader(entry.name, data.length, entry.mtime));
    chunks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(chunks);
}

function collectUploads(root) {
  const out = [];
  const walk = (dir, rel) => {
    let items;
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    for (const item of items) {
      const full = path.join(dir, item.name);
      const name = rel ? `${rel}/${item.name}` : item.name;
      if (item.isDirectory()) walk(full, name);
      else if (item.isFile()) {
        const stat = fs.statSync(full);
        out.push({ name: `uploads/${name}`, data: fs.readFileSync(full), mtime: stat.mtimeMs / 1000 });
      }
    }
  };
  walk(root, '');
  return out;
}

router.get('/admin/backup', (req, res, next) => {
  const expected = process.env.BACKUP_TOKEN || '';
  if (!expected) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } });
  const given = String(req.get('x-backup-token') || '');
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Bad backup token' } });
  }

  let tmpDir = null;
  try {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-backup-'));
    const snapshot = path.join(tmpDir, 'orbis.db');
    db.prepare('VACUUM INTO ?').run(snapshot);
    const dbStat = fs.statSync(snapshot);
    const entries = [{ name: 'orbis.db', data: fs.readFileSync(snapshot), mtime: dbStat.mtimeMs / 1000 }];
    entries.push(...collectUploads(config.uploadDir));

    let total = 0;
    for (const entry of entries) total += entry.data.length;
    if (total > MAX_TOTAL_BYTES) {
      return res.status(413).json({
        error: {
          code: 'BACKUP_TOO_LARGE',
          message: `Snapshot would be ${Math.round(total / (1024 * 1024))} MB, over the ${MAX_TOTAL_BYTES / (1024 * 1024)} MB limit`,
        },
      });
    }

    const tar = buildTar(entries);
    const gz = zlib.gzipSync(tar, { level: 9 });
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', 'attachment; filename="orbis-backup.tar.gz"');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Backup-Files', String(entries.length));
    res.setHeader('X-Backup-Bytes', String(tar.length));
    return res.status(200).end(gz);
  } catch (err) {
    return next(err);
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (_) { /* ignore */ }
    }
  }
});

module.exports = router;
