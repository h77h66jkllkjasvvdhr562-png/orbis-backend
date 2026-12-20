'use strict';

/**
 * One interface to the language model.
 *
 * Everything above this file calls complete({ messages, ... }) and nothing else.
 * No route knows a vendor URL, a header name or a response shape. Swapping the
 * model means adding a driver to DRIVERS and setting AI_PROVIDER: routes,
 * validation and error mapping stay untouched.
 *
 * A driver returns { text, model, finishReason, usage, provider }. A driver
 * throws an ApiError for every failure it can name, and never returns an empty
 * answer as if it were a real one.
 */

const config = require('../config');
const { ApiError } = require('../utils/errors');

/** OpenAI-compatible chat completions: OpenAI, Groq, Together, Ollama, vLLM... */
async function openaiCompatible({ messages, model, temperature, maxTokens }) {
  const payload = { model, messages };
  if (temperature !== undefined) payload.temperature = temperature;
  if (maxTokens !== undefined) payload.max_tokens = maxTokens;

  let response;
  try {
    response = await fetch(`${config.ai.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.ai.apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(config.ai.timeoutMs),
    });
  } catch (err) {
    const timedOut = err && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new ApiError(
      502,
      timedOut ? 'AI_UPSTREAM_TIMEOUT' : 'AI_UPSTREAM_UNREACHABLE',
      timedOut
        ? `The AI provider did not answer within ${config.ai.timeoutMs} ms.`
        : `Could not reach the AI provider at ${config.ai.baseUrl}. Check AI_BASE_URL and outbound network access.`
    );
  }

  const raw = await response.text();
  let data = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch (err) {
    data = null;
  }

  if (!response.ok) {
    const upstreamMessage =
      (data && data.error && (data.error.message || data.error.type)) ||
      (raw ? raw.slice(0, 300) : `HTTP ${response.status}`);
    throw new ApiError(
      502,
      'AI_UPSTREAM_ERROR',
      `The AI provider rejected the request (HTTP ${response.status}): ${upstreamMessage}`
    );
  }

  const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
  const text = choice && choice.message ? choice.message.content : null;

  if (typeof text !== 'string' || text.length === 0) {
    throw new ApiError(
      502,
      'AI_EMPTY_RESPONSE',
      'The AI provider returned no text for this request. Nothing was generated.'
    );
  }

  return {
    text,
    model: (data && data.model) || model,
    finishReason: (choice && choice.finish_reason) || null,
    usage: (data && data.usage) || null,
    provider: config.ai.baseUrl,
  };
}

const DRIVERS = {
  'openai-compatible': openaiCompatible,
};

function isConfigured() {
  return Boolean(config.ai.enabled);
}

function driverName() {
  return config.ai.provider;
}

function availableDrivers() {
  return Object.keys(DRIVERS);
}

async function complete(options = {}) {
  if (!isConfigured()) {
    throw new ApiError(
      503,
      'AI_NOT_CONFIGURED',
      'AI is not configured on this server. Set the AI_API_KEY environment variable to enable POST /ai/chat. No answer was generated.'
    );
  }
  const name = driverName();
  const driver = DRIVERS[name];
  if (!driver) {
    throw new ApiError(
      500,
      'AI_DRIVER_UNKNOWN',
      `AI_PROVIDER is set to "${name}", which this build does not have. Available: ${availableDrivers().join(', ')}.`
    );
  }
  const model = options.model || config.ai.model;
  const result = await driver({ ...options, model });
  return { ...result, driver: name };
}

module.exports = { complete, isConfigured, availableDrivers, driverName };
