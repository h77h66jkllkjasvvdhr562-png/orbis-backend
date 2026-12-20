'use strict';

/**
 * POST /ai/chat - the assistant.
 *
 * The route owns no model code: it validates the request, builds the server-side
 * context, and calls services/aiProvider.complete(). Swapping the model is a
 * driver change, not a route change.
 *
 * Context rule: the assistant may only be told what the signed-in caller can
 * already see. The context is assembled server-side from req.user.id, and no
 * field in the request can name a different user. Asking for context: "feed"
 * gives the model the caller's own profile and the posts already visible in
 * their feed, never another account's rows.
 */

const express = require('express');
const { ApiError, asyncHandler } = require('../utils/errors');
const { s, assertValid } = require('../utils/validate');
const { requireAuth } = require('../middleware/auth');
const aiProvider = require('../services/aiProvider');
const aiContext = require('../services/aiContext');

const router = express.Router();

const messageSchema = s.object({
  role: s.oneOf(['system', 'user', 'assistant']),
  content: s.string({ min: 1, max: 8000, trim: false }),
});

const chatSchema = s.object({
  message: s.optional(s.string({ min: 1, max: 8000, trim: false })),
  messages: s.optional(s.array(messageSchema, { min: 1, max: 40 })),
  model: s.optional(s.string({ min: 1, max: 100 })),
  temperature: s.optional(s.number({ min: 0, max: 2 })),
  maxTokens: s.optional(s.int({ min: 1, max: 4096 })),
  // Server-built context. "none" sends only the caller's own words.
  context: s.optional(s.oneOf(aiContext.KINDS)),
  contextPosts: s.optional(s.int({ min: 1, max: 25 })),
});

router.get('/ai/status', (req, res) => {
  res.json({
    configured: aiProvider.isConfigured(),
    driver: aiProvider.driverName(),
    drivers: aiProvider.availableDrivers(),
    contextKinds: aiContext.KINDS,
  });
});

router.post(
  '/ai/chat',
  requireAuth,
  asyncHandler(async (req, res) => {
    const body = assertValid(chatSchema, req.body || {});

    if (!body.message && !body.messages) {
      throw ApiError.validation('Nothing to send to the model', [
        { path: 'message', message: 'provide "message" (string) or "messages" (array)' },
      ]);
    }

    // Built from the authenticated caller only. req.user.id is the single source
    // of the subject; nothing in the body or query can change it.
    const context = aiContext.build({
      kind: body.context || 'none',
      subjectId: req.user.id,
      maxPosts: body.contextPosts,
    });

    const messages = body.messages ? [...body.messages] : [{ role: 'user', content: body.message }];
    if (context.text) {
      messages.unshift({ role: 'system', content: context.text });
    }

    const result = await aiProvider.complete({
      messages,
      model: body.model,
      temperature: body.temperature,
      maxTokens: body.maxTokens,
    });

    res.json({
      reply: result.text,
      model: result.model,
      finishReason: result.finishReason,
      usage: result.usage,
      provider: result.provider,
      driver: result.driver,
      context: { kind: context.kind, itemCount: context.itemCount },
    });
  })
);

module.exports = router;
