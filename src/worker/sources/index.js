'use strict';

/**
 * One adapter per platform, and a written reason for every adapter that cannot
 * be switched on yet.
 *
 * An adapter answers one question: what is popular in these countries right
 * now, with enough metadata to credit the creator and link the original. Each
 * one declares what it can and cannot do before it fetches anything:
 *
 *   hostingAllowed  may we keep a copy of the bytes ourselves? (Backblaze)
 *   playback        'hosted' = the app streams our file; 'embed' = the app plays
 *                   the platform's own player, bytes never leave the platform
 *   requires        the key or approval a person has to obtain first
 *   blocked         why it cannot be turned on today, and what would unblock it
 *
 * A blocked adapter is not a stub that pretends: calling it throws, the status
 * endpoint lists it with its reason, and no scraper is hidden behind it. Getting
 * around a closed API is what puts a developer account at risk, and this app has
 * one account to lose.
 */

const mock = require('./mock');
const youtube = require('./youtube');

const SourceError = youtube.SourceError;

function blockedAdapter(spec) {
  return {
    name: spec.name,
    label: spec.label,
    regions: Boolean(spec.regions),
    hostingAllowed: false,
    playback: 'embed',
    unitsPerCall: 0,
    requires: spec.requires || { env: [], approval: null },
    docs: spec.docs || [],
    note: spec.note || '',
    blocked: spec.blocked,
    isConfigured() {
      return false;
    },
    async fetchTrends() {
      throw new SourceError(
        'ADAPTER_BLOCKED',
        `${spec.label} cannot be used yet: ${spec.blocked.reason} What would unblock it: ${spec.blocked.requirement}`
      );
    },
  };
}

const ADAPTERS = {
  mock,
  youtube,

  tiktok: blockedAdapter({
    name: 'tiktok',
    label: 'TikTok',
    regions: true,
    note: 'TikTok has official APIs, but none of them answers "what is trending in Egypt".',
    blocked: {
      reason:
        'The Display API returns only the videos of a creator who has authorized your app (video.list), and the Content Posting API is for posting to a creator account, not for discovery. There is no public trending or chart endpoint. The Research API, which does offer query access, is limited to approved academic and non-profit researchers.',
      requirement:
        'Either a signed agreement with TikTok for content access, or creators who authorize the app so their own clips can be shown. Both are a product decision, not a key.',
    },
    docs: [
      'https://developers.tiktok.com/doc/display-api-overview',
      'https://developers.tiktok.com/doc/content-posting-api-get-started',
    ],
  }),

  instagram: blockedAdapter({
    name: 'instagram',
    label: 'Instagram',
    regions: true,
    note: 'Instagram publishes through the Graph API for professional accounts; it does not publish a trend chart.',
    blocked: {
      reason:
        'The Instagram Platform API publishes to professional accounts and reads the media of accounts you manage or discover by username (Business Discovery). It has no trending endpoint, and access needs a Meta app with advanced access granted through app review plus a professional account.',
      requirement: 'A Meta app that passes app review, plus a list of accounts to follow rather than a chart to read.',
    },
    docs: ['https://developers.facebook.com/docs/instagram-platform/content-publishing'],
  }),

  facebook: blockedAdapter({
    name: 'facebook',
    label: 'Facebook',
    regions: true,
    note: 'Page and video data through the Graph API, gated by app review and business verification.',
    blocked: {
      reason:
        'Reading Page content and video metrics needs a Meta app with Page permissions granted through app review, and business verification for the app. There is no public trending-video endpoint.',
      requirement: 'A verified Meta business, an app that passes review, and a set of Pages to watch.',
    },
    docs: ['https://developers.facebook.com/docs/graph-api'],
  }),

  x: blockedAdapter({
    name: 'x',
    label: 'X',
    regions: true,
    note: 'Trends exist as an endpoint, behind a paid API plan.',
    blocked: {
      reason:
        'The X API is sold in paid tiers and the trends endpoints are not part of the free tier. Which paid tier includes them is a question for their current pricing page, and it is a recurring cost before it is a technical one.',
      requirement: 'A paid X API plan, and a decision that the monthly cost is worth it.',
    },
    docs: ['https://docs.x.com/'],
  }),

  dailymotion: blockedAdapter({
    name: 'dailymotion',
    label: 'Dailymotion',
    regions: true,
    note: 'API v2 requires an access token for every call and is organised around managing your own content.',
    blocked: {
      reason:
        'Every Dailymotion API v2 call must be authenticated, and the documented surface is content management, players and reporting for your own account rather than a public trending feed.',
      requirement: 'A Dailymotion partner account with the access that includes discovery, or skip this platform.',
    },
    docs: ['https://developers.dailymotion.com/api/'],
  }),

  vimeo: blockedAdapter({
    name: 'vimeo',
    label: 'Vimeo',
    regions: false,
    note: 'No country charts; the API is about your own library and the accounts that authorize you.',
    blocked: {
      reason:
        'Vimeo has no trending-by-country endpoint: its API covers your own videos and the accounts that authorize your app.',
      requirement: 'A curated list of Vimeo creators who authorize the app.',
    },
    docs: ['https://developer.vimeo.com/api/reference'],
  }),
};

function get(name) {
  const adapter = ADAPTERS[name];
  if (!adapter) {
    throw new SourceError(
      'ADAPTER_UNKNOWN',
      `WORKER_SOURCE is "${name}", which this build does not have. Available: ${Object.keys(ADAPTERS).join(', ')}.`
    );
  }
  return adapter;
}

/** What the operator sees: every adapter, and the truth about each one. */
function catalogue() {
  return Object.values(ADAPTERS).map((adapter) => ({
    name: adapter.name,
    label: adapter.label,
    status: adapter.blocked ? 'blocked' : adapter.isConfigured() ? 'ready' : 'needs_key',
    hostingAllowed: adapter.hostingAllowed,
    playback: adapter.playback,
    regions: adapter.regions,
    requires: adapter.requires,
    note: adapter.note || '',
    blocked: adapter.blocked || null,
    docs: adapter.docs || [],
  }));
}

module.exports = { get, catalogue, ADAPTERS, SourceError };
