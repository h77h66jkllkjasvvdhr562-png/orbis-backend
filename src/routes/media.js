'use strict';

const express = require('express');
const crypto = require('crypto');
const multer = require('multer');

const config = require('../config');
const db = require('../db');
const storage = require('../services/storage');
const cast = require('../../scripts/content/cast');
const { ApiError, asyncHandler } = require('../utils/errors');
const { requireAuth } = require('../middleware/auth');

const router = express.Router();

// Bytes are held in memory and handed to services/storage.js, which owns where
// they land. The route never touches the filesystem, so moving uploads to a
// bucket later changes that module and nothing here.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.maxUploadBytes, files: 1 },
  fileFilter(req, file, cb) {
    if (!config.allowedMimeTypes.includes(file.mimetype)) {
      return cb(
        ApiError.unsupportedMedia(
          `Unsupported file type "${file.mimetype}". Allowed: ${config.allowedMimeTypes.join(', ')}`
        )
      );
    }
    return cb(null, true);
  },
});

/** POST /media - multipart/form-data with the file in the "file" field. */
router.post(
  '/media',
  requireAuth,
  (req, res, next) => {
    upload.single('file')(req, res, (err) => {
      if (!err) return next();
      if (err instanceof ApiError) return next(err);
      if (err.code === 'LIMIT_FILE_SIZE') {
        return next(
          ApiError.payloadTooLarge(
            `File is too large. Max size is ${Math.round(config.maxUploadBytes / (1024 * 1024))} MB`,
            'FILE_TOO_LARGE'
          )
        );
      }
      if (err.code === 'LIMIT_UNEXPECTED_FILE') {
        return next(
          ApiError.badRequest('Send the file in the "file" form field (multipart/form-data)', 'UNEXPECTED_FILE_FIELD')
        );
      }
      return next(err);
    });
  },
  asyncHandler(async (req, res) => {
    if (!req.file) {
      throw ApiError.badRequest('No file received. Send multipart/form-data with a "file" field.', 'NO_FILE');
    }

    const id = crypto.randomUUID();
    const stored = await storage.save({
      bytes: req.file.buffer,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
    });
    const url = stored.url;
    const now = new Date().toISOString();

    db.prepare(
      `INSERT INTO media (id, user_id, filename, original_name, mime_type, size, url, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      req.user.id,
      stored.key,
      req.file.originalname || null,
      req.file.mimetype,
      req.file.size,
      url,
      now
    );

    res.status(201).json({
      media: {
        id,
        url,
        filename: stored.key,
        mimeType: req.file.mimetype,
        size: req.file.size,
        createdAt: now,
      },
    });
  })
);

/**
 * GET /media/faces?size=96
 *
 * Answers "can these photographs carry this size" before the client renders
 * them. A face is a fixed source; a 128x128 file is sharp at 48 dp and soft when
 * shown large, so the client asks with the size it intends to draw and gets a
 * straight answer per face. No auth: the manifest describes public cast photos.
 */
router.get(
  '/media/faces',
  asyncHandler(async (req, res) => {
    const requested = Number(req.query.size);
    const size = Number.isFinite(requested) && requested > 0 ? Math.min(Math.round(requested), 4096) : null;
    const manifest = cast.readManifest(config.uploadDir);

    if (!manifest) {
      return res.json({
        requestedSize: size,
        count: 0,
        items: [],
        note: 'No face manifest yet. Run the content generator to record the cast and its native sizes.',
      });
    }

    res.json({
      requestedSize: size,
      count: manifest.count,
      generatedAt: manifest.generatedAt,
      items: manifest.faces.map((face) => ({
        file: face.file,
        url: config.publicBaseUrl ? `${config.publicBaseUrl}/uploads/${face.file}` : `/uploads/${face.file}`,
        width: face.width,
        height: face.height,
        sharpAtPx: face.sharpAtPx,
        canCarry: size === null ? null : face.sharpAtPx >= size,
        person: face.person,
      })),
      note: 'canCarry is false when the source is smaller than the requested size: it will render soft, not broken.',
    });
  })
);

/** GET /media - the caller's uploads, newest first. */
router.get(
  '/media',
  requireAuth,
  asyncHandler(async (req, res) => {
    const rows = db
      .prepare('SELECT * FROM media WHERE user_id = ? ORDER BY created_at DESC LIMIT 100')
      .all(req.user.id);
    res.json({
      items: rows.map((row) => ({
        id: row.id,
        url: row.url,
        filename: row.filename,
        originalName: row.original_name,
        mimeType: row.mime_type,
        size: row.size,
        createdAt: row.created_at,
      })),
    });
  })
);

/** DELETE /media/:id - owner only; removes the row and the file on disk. */
router.delete(
  '/media/:id',
  requireAuth,
  asyncHandler(async (req, res) => {
    const row = db.prepare('SELECT * FROM media WHERE id = ?').get(req.params.id);
    if (!row) throw ApiError.notFound('Media not found', 'MEDIA_NOT_FOUND');
    if (row.user_id !== req.user.id) throw ApiError.forbidden('Not your upload', 'NOT_MEDIA_OWNER');

    db.prepare('DELETE FROM media WHERE id = ?').run(row.id);
    // Removal goes through the same seam as the write: this route does not know
    // whether the bytes are on a volume or in a bucket.
    try {
      await storage.remove(row.filename);
    } catch (err) {
      // The row is already gone; a missing file is not worth failing the request.
    }

    res.status(204).end();
  })
);

module.exports = router;
