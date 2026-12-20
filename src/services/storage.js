'use strict';

/**
 * The storage seam.
 *
 * One module takes bytes and returns a URL, and one module hands them back for
 * GET /uploads/<key>. No route knows whether the bytes went to the local volume
 * or to an object store, and `media_url` stays a plain string in every
 * response, so the Android client never learns which driver is in use.
 *
 * Two drivers: "local" (the volume at UPLOAD_DIR) and "bucket" (any
 * S3-compatible store: R2, S3, MinIO, Backblaze). The bucket driver signs its
 * own requests, server-side, and the server streams the bytes through
 * /uploads/<key>; there is no presigned URL and no client-side upload path, so
 * switching drivers changes no client code and no URL shape.
 *
 * STORAGE_DRIVER=bucket requires MEDIA_BUCKET, MEDIA_BUCKET_ENDPOINT,
 * MEDIA_BUCKET_KEY and MEDIA_BUCKET_SECRET. A half-configured bucket refuses to
 * start rather than falling back to disk and losing files on the next deploy.
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const config = require('../config');

const CONTENT_TYPE_BY_EXTENSION = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
};

const EXTENSION_BY_MIME = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/quicktime': '.mov',
  'video/webm': '.webm',
};

function extensionFor(mimeType, originalName) {
  return (
    EXTENSION_BY_MIME[mimeType] ||
    (originalName ? path.extname(originalName).toLowerCase() : '') ||
    '.bin'
  );
}

function absoluteUrl(relativePath) {
  return config.publicBaseUrl ? `${config.publicBaseUrl}${relativePath}` : relativePath;
}

/** Local volume: files land in UPLOAD_DIR and are served at /uploads/<key>. */
const localDriver = {
  name: 'local',

  save({ bytes, originalName, mimeType }) {
    const key = `${Date.now()}-${crypto.randomUUID()}${extensionFor(mimeType, originalName)}`;
    fs.mkdirSync(config.uploadDir, { recursive: true });
    fs.writeFileSync(path.join(config.uploadDir, key), bytes);
    return { key, url: absoluteUrl(`/uploads/${key}`), size: bytes.length };
  },

  remove(key) {
    try {
      fs.unlinkSync(path.join(config.uploadDir, key));
      return true;
    } catch (err) {
      if (err.code === 'ENOENT') return false;
      throw err;
    }
  },

  urlFor(key) {
    return absoluteUrl(`/uploads/${key}`);
  },

  exists(key) {
    return Promise.resolve(fs.existsSync(path.join(config.uploadDir, key)));
  },

  /** Bytes for GET /uploads/<key>, honouring a Range header so video seeks. */
  async read(key, range) {
    const file = path.join(config.uploadDir, path.basename(key));
    let stat;
    try {
      stat = fs.statSync(file);
    } catch (err) {
      if (err.code === 'ENOENT') return { missing: true };
      throw err;
    }
    const contentType = CONTENT_TYPE_BY_EXTENSION[path.extname(file).toLowerCase()] || 'application/octet-stream';
    if (!range) {
      return { stream: fs.createReadStream(file), size: stat.size, contentType, status: 200 };
    }
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) return { stream: fs.createReadStream(file), size: stat.size, contentType, status: 200 };
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (start > end || start >= stat.size) {
      return { unsatisfiable: true, size: stat.size, contentType };
    }
    return {
      stream: fs.createReadStream(file, { start, end }),
      size: end - start + 1,
      contentType,
      range: `bytes ${start}-${end}/${stat.size}`,
      status: 206,
      total: stat.size,
    };
  },
};

/**
 * Object store: any S3-compatible endpoint. Requests are signed with SigV4 by
 * this module, so there is no SDK dependency and no presigned URL handed to a
 * client.
 */
function hmac(key, value) {
  return crypto.createHmac('sha256', key).update(value).digest();
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function bucketSettings() {
  const b = config.storage.bucket;
  const missing = [];
  if (!b.name) missing.push('MEDIA_BUCKET');
  if (!b.endpoint) missing.push('MEDIA_BUCKET_ENDPOINT');
  if (!b.accessKey) missing.push('MEDIA_BUCKET_KEY');
  if (!b.secretKey) missing.push('MEDIA_BUCKET_SECRET');
  if (missing.length) {
    throw new Error(
      `STORAGE_DRIVER=bucket needs ${missing.join(', ')}. ` +
        'Set them, or leave STORAGE_DRIVER unset to store uploads on the volume at UPLOAD_DIR.'
    );
  }
  return b;
}

function bucketUrl(key) {
  const b = bucketSettings();
  const safeKey = key
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
  if (b.pathStyle) return `${b.endpoint}/${b.name}/${safeKey}`;
  const host = b.endpoint.replace(/^https?:\/\//, '');
  const scheme = b.endpoint.startsWith('http://') ? 'http' : 'https';
  return `${scheme}://${b.name}.${host}/${safeKey}`;
}

/** SigV4 for one request. Header names must be signed exactly as sent. */
function signBucketRequest({ method, key, body, contentType, extraHeaders }) {
  const b = bucketSettings();
  const url = new URL(bucketUrl(key));
  const payloadHash = body ? sha256(body) : sha256('');
  const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const dateStamp = amzDate.slice(0, 8);

  const headers = {
    host: url.host,
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
    ...(contentType ? { 'content-type': contentType } : {}),
    ...(extraHeaders || {}),
  };

  const names = Object.keys(headers)
    .map((name) => name.toLowerCase())
    .sort();
  const canonicalHeaders = names.map((name) => `${name}:${String(headers[name]).trim()}\n`).join('');
  const signedHeaders = names.join(';');
  const canonicalRequest = [method, url.pathname, url.searchParams.toString(), canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${dateStamp}/${b.region}/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonicalRequest)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${b.secretKey}`, dateStamp), b.region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', signingKey).update(stringToSign).digest('hex');

  headers.authorization = `AWS4-HMAC-SHA256 Credential=${b.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return { url: url.toString(), headers };
}

const bucketDriver = {
  name: 'bucket',

  save({ bytes, originalName, mimeType }) {
    const key = `${Date.now()}-${crypto.randomUUID()}${extensionFor(mimeType, originalName)}`;
    const { url, headers } = signBucketRequest({ method: 'PUT', key, body: bytes, contentType: mimeType });
    return fetch(url, { method: 'PUT', headers, body: bytes }).then((res) => {
      if (!res.ok) {
        return res.text().then((text) => {
          throw new Error(`Bucket refused the upload: ${res.status} ${text.slice(0, 200)}`);
        });
      }
      return { key, url: absoluteUrl(`/uploads/${key}`), size: bytes.length };
    });
  },

  remove(key) {
    const { url, headers } = signBucketRequest({ method: 'DELETE', key });
    return fetch(url, { method: 'DELETE', headers }).then((res) => {
      if (res.status === 404) return false;
      if (!res.ok) throw new Error(`Bucket refused the delete: ${res.status}`);
      return true;
    });
  },

  urlFor(key) {
    return absoluteUrl(`/uploads/${key}`);
  },

  exists(key) {
    const { url, headers } = signBucketRequest({ method: 'HEAD', key });
    return fetch(url, { method: 'HEAD', headers }).then((res) => res.ok);
  },

  /**
   * Bytes for GET /uploads/<key>. The server streams them, so the client keeps
   * asking this host and never sees a bucket URL.
   */
  read(key, range) {
    const extraHeaders = range ? { range } : undefined;
    const { url, headers } = signBucketRequest({ method: 'GET', key, extraHeaders });
    return fetch(url, { headers }).then(async (res) => {
      if (res.status === 404) return { missing: true };
      if (!res.ok) throw new Error(`Bucket refused the read: ${res.status}`);
      return {
        stream: Readable.fromWeb(res.body),
        size: Number(res.headers.get('content-length')) || null,
        contentType: res.headers.get('content-type') || null,
        range: res.headers.get('content-range') || null,
        status: res.status,
      };
    });
  },
};

const DRIVERS = {
  local: localDriver,
  bucket: bucketDriver,
};

function driver() {
  const name = config.storage.driver;
  const found = DRIVERS[name];
  if (!found) {
    throw new Error(
      `STORAGE_DRIVER is set to "${name}", which this build does not have. Available: ${Object.keys(DRIVERS).join(', ')}.`
    );
  }
  return found;
}

/**
 * Store bytes and return { key, url, size }.
 * key is what remove() and urlFor() take; url is what goes in a response.
 */
async function save(input) {
  if (!input || !input.bytes) throw new Error('storage.save needs bytes');
  return driver().save(input);
}

async function remove(key) {
  return driver().remove(key);
}

function urlFor(key) {
  return driver().urlFor(key);
}

async function exists(key) {
  return driver().exists(key);
}

/** Bytes for GET /uploads/<key>: { stream, size, contentType, status } or { missing }. */
async function read(key, range) {
  return driver().read(key, range);
}

/**
 * Boot-time check. A driver that cannot work must stop the server instead of
 * starting and failing on the first upload: on a host, a server that comes up
 * and then loses the first photo is worse than one that refuses to start and
 * says why.
 */
function assertConfigured() {
  const active = driver();
  if (active.name === 'bucket') bucketSettings();
  return active.name;
}

function driverName() {
  return driver().name;
}

function availableDrivers() {
  return Object.keys(DRIVERS);
}

module.exports = { save, remove, urlFor, exists, read, driverName, availableDrivers, bucketSettings, assertConfigured };
