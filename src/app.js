'use strict';

const path = require('path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');

const config = require('./config');
const { requestId, requestLogger } = require('./middleware/logging');
const { apiLimiter } = require('./middleware/rateLimit');
const { notFoundHandler, errorHandler } = require('./utils/errors');

const storage = require('./services/storage');
const healthRoutes = require('./routes/health');
const authRoutes = require('./routes/auth');
const userRoutes = require('./routes/users');
const postRoutes = require('./routes/posts');
const mediaRoutes = require('./routes/media');
const backupRoutes = require('./routes/backup');
const adminRoutes = require('./routes/admin');
const notificationRoutes = require('./routes/notifications');
const friendRoutes = require('./routes/friends');
const searchRoutes = require('./routes/search');
const blockRoutes = require('./routes/blocks');
const messageRoutes = require('./routes/messages');
const discoveryRoutes = require('./routes/discovery');
const feedRoutes = require('./routes/feeds');
const listRoutes = require('./routes/lists');
const storyRoutes = require('./routes/stories');
const noteRoutes = require('./routes/notes');
const aiRoutes = require('./routes/ai');
const groupRoutes = require('./routes/groups');
const pageRoutes = require('./routes/pages');
const marketplaceRoutes = require('./routes/marketplace');
const eventRoutes = require('./routes/events');
const liveRoutes = require('./routes/live');
const shopRoutes = require('./routes/shop');
const accountRoutes = require('./routes/account');
const spaceRoutes = require('./routes/spaces');
const communityRoutes = require('./routes/communities');
const channelRoutes = require('./routes/channels');
const guideRoutes = require('./routes/guides');
const placeRoutes = require('./routes/places');
const datingRoutes = require('./routes/dating');
const trendsRoutes = require('./routes/trends');
const clubRoutes = require('./routes/clubs');
const subjectRoutes = require('./routes/subjects');

const search = require('./services/search');

const app = express();

// Upgrade path: fill the search index for a database created before it existed.
try {
  const backfilled = search.ensureIndexPopulated();
  if (backfilled) {
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({ level: 'info', msg: 'search_index_backfilled', ...backfilled }));
  }
} catch (err) {
  // eslint-disable-next-line no-console
  console.error(JSON.stringify({ level: 'error', msg: 'search_index_backfill_failed', error: String(err && err.message) }));
}

app.disable('x-powered-by');
// Behind Railway/Render/nginx set TRUST_PROXY=1 so req.ip is the real client.
if (process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true') {
  app.set('trust proxy', 1);
}

app.use(
  helmet({
    // Media is served to the Android client from this same origin.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: false,
  })
);

app.use(
  cors({
    origin: config.cors.origin,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset'],
    maxAge: 86400,
  })
);

app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

app.use(requestId);
app.use(requestLogger);

// Bundled static assets (demo avatars, the demo reel). Stable across database
// resets, unlike UPLOAD_DIR which holds user uploads.
app.use(
  '/static',
  express.static(path.join(__dirname, '..', 'assets'), {
    maxAge: '7d',
    index: false,
    dotfiles: 'deny',
  })
);

// Media (no auth: the Android client loads images directly). The URL shape is
// /uploads/<file> whether the bytes sit on the volume or in an object store:
// the handler asks services/storage.js for the bytes and streams them back, so
// switching drivers changes nothing a client can see. Range is honoured, which
// is what makes video seeking work.
app.get('/uploads/:key', async (req, res, next) => {
  try {
    const key = path.basename(req.params.key);
    const found = await storage.read(key, req.headers.range);
    if (!found || found.missing) {
      return res.status(404).json({ error: { code: 'MEDIA_NOT_FOUND', message: 'File not found' } });
    }
    if (found.unsatisfiable) {
      res.setHeader('Content-Range', `bytes */${found.size}`);
      return res.status(416).end();
    }
    res.setHeader('Content-Type', found.contentType || 'application/octet-stream');
    res.setHeader('Cache-Control', 'public, max-age=604800');
    res.setHeader('Accept-Ranges', 'bytes');
    if (found.range) res.setHeader('Content-Range', found.range);
    if (found.size !== null && found.size !== undefined) res.setHeader('Content-Length', String(found.size));
    res.status(found.status || 200);
    found.stream.on('error', next);
    found.stream.pipe(res);
  } catch (err) {
    next(err);
  }
});

// Health and index are not rate limited, so uptime probes stay cheap.
app.use(healthRoutes);

// Everything else is rate limited.
app.use(apiLimiter);

app.use('/auth', authRoutes);
app.use('/users', userRoutes);
app.use(friendRoutes); // /friends, /friends/requests
app.use(searchRoutes); // /search
app.use(blockRoutes); // /blocks
app.use(messageRoutes); // /messages
app.use(discoveryRoutes); // /close-friends, /people/suggestions
app.use(feedRoutes); // /feed/following, /feed/for-you, /explore, /trending
app.use(listRoutes); // /lists
app.use(storyRoutes); // /stories
app.use(noteRoutes); // /notes
app.use(notificationRoutes); // /notifications
app.use(aiRoutes); // /ai/chat, /ai/status
app.use(groupRoutes); // /groups (PROVISIONAL)
app.use(pageRoutes); // /pages (PROVISIONAL)
app.use(marketplaceRoutes); // /listings (PROVISIONAL)
app.use(eventRoutes); // /events (PROVISIONAL)
app.use(liveRoutes); // /watch, /lives (PROVISIONAL, metadata only)
app.use(shopRoutes); // /products, /cart, /orders (PROVISIONAL, no payment)
app.use(accountRoutes); // DELETE /me
app.use(spaceRoutes); // /spaces (PROVISIONAL, metadata only, no audio)
app.use(communityRoutes); // /communities (PROVISIONAL)
app.use(channelRoutes); // /channels (PROVISIONAL)
app.use(guideRoutes); // /guides (PROVISIONAL)
app.use(placeRoutes); // /places (PROVISIONAL)
app.use(datingRoutes); // /dating (PROVISIONAL)
app.use(trendsRoutes); // /trends (operator: status, log, run, kill, reports)
app.use(clubRoutes); // /clubs, /clubs/:id, /clubs/:id/feed, follow
app.use(subjectRoutes); // /subjects, /subjects/:slug — one page per type
app.use(postRoutes); // /posts, /feed, /reels, /comments
app.use(mediaRoutes); // /media
app.use(backupRoutes); // /admin/backup
app.use(adminRoutes); // /admin/repair

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
