'use strict';

/**
 * Tiny dependency-free validator. Every route describes its body/query with
 * these rules; validate() returns either the cleaned value or a list of
 * field errors that the API returns as VALIDATION_ERROR details.
 *
 * Unknown object keys are dropped, so clients cannot inject columns.
 */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[1-9]\d{6,14}$/;
const USERNAME_RE = /^[a-zA-Z0-9_.]{3,30}$/;

function schema(check, { optional = false } = {}) {
  return { __schema: true, optional, check };
}

function describeType(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function apply(s, value, path, errors) {
  const missing = value === undefined || value === null || value === '';
  if (missing) {
    if (s.optional) return undefined;
    errors.push({ path, message: 'is required' });
    return undefined;
  }
  return s.check(value, path, errors);
}

const s = {
  string({ min = 0, max = 10000, trim = true, pattern, patternMessage, lowercase = false } = {}) {
    return schema((value, path, errors) => {
      if (typeof value !== 'string') {
        errors.push({ path, message: `must be a string (received ${describeType(value)})` });
        return undefined;
      }
      let out = trim ? value.trim() : value;
      if (lowercase) out = out.toLowerCase();
      if (out.length < min) {
        errors.push({ path, message: `must be at least ${min} character(s)` });
        return undefined;
      }
      if (out.length > max) {
        errors.push({ path, message: `must be at most ${max} character(s)` });
        return undefined;
      }
      if (pattern && !pattern.test(out)) {
        errors.push({ path, message: patternMessage || 'has an invalid format' });
        return undefined;
      }
      return out;
    });
  },

  email() {
    return schema((value, path, errors) => {
      if (typeof value !== 'string') {
        errors.push({ path, message: 'must be a string' });
        return undefined;
      }
      const out = value.trim().toLowerCase();
      if (out.length > 254 || !EMAIL_RE.test(out)) {
        errors.push({ path, message: 'must be a valid email address' });
        return undefined;
      }
      return out;
    });
  },

  phone() {
    return schema((value, path, errors) => {
      if (typeof value !== 'string' && typeof value !== 'number') {
        errors.push({ path, message: 'must be a string' });
        return undefined;
      }
      const out = String(value).trim().replace(/[\s()-]/g, '');
      if (!PHONE_RE.test(out)) {
        errors.push({ path, message: 'must be a valid phone number in international format, e.g. +201234567890' });
        return undefined;
      }
      return out;
    });
  },

  username() {
    return s.string({ min: 3, max: 30, pattern: USERNAME_RE, patternMessage: 'must be 3-30 characters: letters, numbers, dot or underscore' });
  },

  int({ min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
    return schema((value, path, errors) => {
      const n = typeof value === 'string' ? Number(value) : value;
      if (!Number.isInteger(n)) {
        errors.push({ path, message: 'must be an integer' });
        return undefined;
      }
      if (n < min || n > max) {
        errors.push({ path, message: `must be between ${min} and ${max}` });
        return undefined;
      }
      return n;
    });
  },

  number({ min = -Infinity, max = Infinity } = {}) {
    return schema((value, path, errors) => {
      const n = typeof value === 'string' ? Number(value) : value;
      if (typeof n !== 'number' || !Number.isFinite(n)) {
        errors.push({ path, message: 'must be a number' });
        return undefined;
      }
      if (n < min || n > max) {
        errors.push({ path, message: `must be between ${min} and ${max}` });
        return undefined;
      }
      return n;
    });
  },

  boolean() {
    return schema((value, path, errors) => {
      if (typeof value === 'boolean') return value;
      if (value === 'true' || value === '1' || value === 1) return true;
      if (value === 'false' || value === '0' || value === 0) return false;
      errors.push({ path, message: 'must be a boolean' });
      return undefined;
    });
  },

  oneOf(values) {
    return schema((value, path, errors) => {
      if (!values.includes(value)) {
        errors.push({ path, message: `must be one of: ${values.join(', ')}` });
        return undefined;
      }
      return value;
    });
  },

  array(itemSchema, { min = 0, max = 100 } = {}) {
    return schema((value, path, errors) => {
      if (!Array.isArray(value)) {
        errors.push({ path, message: 'must be an array' });
        return undefined;
      }
      if (value.length < min) {
        errors.push({ path, message: `must contain at least ${min} item(s)` });
        return undefined;
      }
      if (value.length > max) {
        errors.push({ path, message: `must contain at most ${max} item(s)` });
        return undefined;
      }
      const out = [];
      value.forEach((item, i) => {
        const parsed = apply(itemSchema, item, `${path}[${i}]`, errors);
        if (parsed !== undefined) out.push(parsed);
      });
      return out;
    });
  },

  object(shape) {
    return schema((value, path, errors) => {
      if (typeof value !== 'object' || Array.isArray(value)) {
        errors.push({ path, message: 'must be an object' });
        return undefined;
      }
      const out = {};
      for (const [key, fieldSchema] of Object.entries(shape)) {
        const fieldPath = path ? `${path}.${key}` : key;
        const parsed = apply(fieldSchema, value[key], fieldPath, errors);
        if (parsed !== undefined) out[key] = parsed;
      }
      return out;
    });
  },

  any() {
    return schema((value) => value);
  },

  optional(fieldSchema) {
    return schema(fieldSchema.check, { optional: true });
  },
};

/**
 * @returns {{ok: boolean, value: any, errors: {path: string, message: string}[]}}
 */
function validate(fieldSchema, input) {
  const errors = [];
  const value = apply(fieldSchema, input, '', errors);
  return { ok: errors.length === 0, value, errors };
}

/** Throw a 400 VALIDATION_ERROR if the payload does not match. */
function assertValid(fieldSchema, input) {
  const result = validate(fieldSchema, input);
  if (!result.ok) {
    const { ApiError } = require('./errors');
    throw ApiError.validation('Validation failed', result.errors);
  }
  return result.value;
}

module.exports = { s, validate, assertValid, EMAIL_RE, PHONE_RE, USERNAME_RE };
