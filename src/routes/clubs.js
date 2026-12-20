'use strict';

/**
 * Club pages.
 *
 * Five routes, and the contract the app builds against:
 *
 *   GET    /clubs              every club: name, initials, two colours, counts
 *   GET    /clubs/:id          the club plus its items, newest first
 *   GET    /clubs/:id/feed     the same items alone, cursor paginated
 *   POST   /clubs/:id/follow   follow it
 *   DELETE /clubs/:id/follow   stop
 *
 * `:id` accepts the slug (`ahly`) or the id, which is the same string.
 *
 * There is no crest anywhere in these responses and there never will be: a club
 * badge is a trademark, and the page is built to be complete without one. The
 * initials come from the server because deriving them in the app from an Arabic
 * name that starts with "ال" gives "ال" for half the clubs.
 */

const express = require('express');

const { ApiError, asyncHandler } = require('../utils/errors');
const { requireAuth, optionalAuth } = require('../middleware/auth');
const { parseLimit, decodeCursor } = require('../utils/pagination');
const clubstore = require('../worker/clubstore');

const router = express.Router();

/** GET /clubs */
router.get(
  '/clubs',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const viewerId = req.user ? req.user.id : null;
    const includeCandidates = req.query.include === 'candidates';
    const includeSeeds = req.query.include === 'seeds';
    const result = clubstore.list({ viewerId, limit: Number(req.query.limit) || 50, includeCandidates, includeSeeds });
    res.json({
      items: result.items,
      nextCursor: result.nextCursor,
      bar: result.bar,
      note: 'Clubs are discovered from what the desk ingests, not from a fixed list. A club becomes a page at 3 items from 2 outlets; it stops being one after 14 quiet days. A seed name nobody has written about is not listed as a candidate: it is the recognition dictionary, and ?include=seeds shows it as that. No crest, no image URL.',
    });
  })
);

/** GET /clubs/:id/feed */
router.get(
  '/clubs/:id/feed',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const club = clubstore.resolve(req.params.id, { includeCandidates: req.query.include === 'candidates' });
    if (!club) throw ApiError.notFound('No such club page', 'CLUB_NOT_FOUND');
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const viewerId = req.user ? req.user.id : null;
    // Past the first page this is the club's own items, cursor paginated. The
    // first page is the whole page: its own items, then the top-ups, each one
    // labelled with what it is.
    const result = cursor
      ? clubstore.feed(club.id, { viewerId, limit, cursor })
      : await clubstore.page(club, { viewerId, limit });
    res.json({
      club: clubstore.clubJson(club, viewerId),
      items: result.items,
      page: result.counts,
      filled: result.filled || null,
      nextCursor: result.nextCursor,
    });
  })
);

/** GET /clubs/:id */
router.get(
  '/clubs/:id',
  optionalAuth,
  asyncHandler(async (req, res) => {
    const club = clubstore.resolve(req.params.id);
    if (!club) throw ApiError.notFound('No such club page', 'CLUB_NOT_FOUND');
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const viewerId = req.user ? req.user.id : null;
    const result = cursor
      ? clubstore.feed(club.id, { viewerId, limit, cursor })
      : await clubstore.page(club, { viewerId, limit });
    res.json({
      club: clubstore.clubJson(club, viewerId),
      items: result.items,
      page: result.counts,
      filled: result.filled || null,
      nextCursor: result.nextCursor,
    });
  })
);

/** POST /clubs/:id/follow */
router.post(
  '/clubs/:id/follow',
  requireAuth,
  asyncHandler(async (req, res) => {
    const club = clubstore.resolve(req.params.id);
    if (!club) throw ApiError.notFound('No such club page', 'CLUB_NOT_FOUND');
    res.json(clubstore.follow(club.id, req.user.id, true));
  })
);

/** DELETE /clubs/:id/follow */
router.delete(
  '/clubs/:id/follow',
  requireAuth,
  asyncHandler(async (req, res) => {
    const club = clubstore.resolve(req.params.id);
    if (!club) throw ApiError.notFound('No such club page', 'CLUB_NOT_FOUND');
    res.json(clubstore.follow(club.id, req.user.id, false));
  })
);

module.exports = router;
