#!/usr/bin/env node
'use strict';

/**
 * Proof for the PROVISIONAL feature batch: groups, pages, marketplace, plus the
 * storage seam that uploads now go through.
 *
 * Runs its own server on a throwaway database, so it never touches dev data.
 *
 *   node test/features.mjs
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');

let passed = 0;
let failed = 0;
const failures = [];

function log(line = '') {
  process.stdout.write(`${line}\n`);
}

function trim(value, max = 320) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text && text.length > max ? `${text.slice(0, max)}...` : String(text);
}

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    log(`  PASS  ${name}`);
  } else {
    failed += 1;
    failures.push(name);
    log(`  FAIL  ${name}${detail !== undefined ? ` -> ${trim(detail)}` : ''}`);
  }
}

function section(name) {
  log(`\n### ${name}`);
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orbis-feat-'));
  process.env.NODE_ENV = 'test';
  process.env.DB_PATH = path.join(tmp, 'feat.db');
  process.env.UPLOAD_DIR = path.join(tmp, 'uploads');
  process.env.JWT_ACCESS_SECRET = 'feat-test-secret-0123456789abcdef0123456';
  process.env.AUTH_RATE_LIMIT_MAX = '1000';
  process.env.API_RATE_LIMIT_MAX = '20000';

  const app = require('../src/app');
  const storage = require('../src/services/storage');
  const server = http.createServer(app);
  const port = await listen(server);
  const BASE = `http://127.0.0.1:${port}`;

  async function call(method, urlPath, { token, body, form } = {}) {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    let payload;
    if (form) {
      payload = form;
    } else if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${BASE}${urlPath}`, { method, headers, body: payload });
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (err) {
      data = text;
    }
    return { status: res.status, data };
  }

  const stamp = Date.now().toString(36);

  async function register(name) {
    const res = await call('POST', '/auth/register', {
      body: {
        email: `${name}.${stamp}@orbis.test`,
        username: `${name}_${stamp}`,
        password: 'Str0ngPassw0rd!',
        displayName: `${name} Tester`,
      },
    });
    if (res.status !== 201) throw new Error(`register ${name}: ${trim(res.data)}`);
    return { token: res.data.accessToken, id: res.data.user.id, username: res.data.user.username };
  }

  section('setup');
  const A = await register('amal');
  const B = await register('basel');
  const C = await register('carmen');
  check('three accounts registered', Boolean(A.token && B.token && C.token));

  // ---------------------------------------------------------------- groups
  section('GROUPS');
  const noAuthCreate = await call('POST', '/groups', { body: { name: 'Anyone' } });
  check('POST /groups without a token is 401', noAuthCreate.status === 401, noAuthCreate.data);

  const pub = await call('POST', '/groups', { token: A.token, body: { name: `Cairo Runners ${stamp}`, description: 'Weekend runs' } });
  check('POST /groups creates a public group', pub.status === 201, pub.data);
  const pubId = pub.data && pub.data.group && pub.data.group.id;
  check('creator is the admin', pub.data.group.adminId === A.id, pub.data.group);
  check('creator is an active member', pub.data.group.myStatus === 'active', pub.data.group);
  check('memberCount counts the creator', pub.data.group.memberCount === 1, pub.data.group);

  const listAsB = await call('GET', '/groups', { token: B.token });
  check('GET /groups lists it for a non-member', listAsB.status === 200 && listAsB.data.items.some((g) => g.id === pubId), listAsB.data);
  check('myStatus is null for a non-member', listAsB.data.items.find((g) => g.id === pubId).myStatus === null);

  const search = await call('GET', `/groups?q=Runners%20${stamp}`, { token: B.token });
  check('GET /groups?q= filters by name', search.data.items.length === 1, search.data);

  const mine = await call('GET', '/groups?mine=1', { token: B.token });
  check('mine=1 excludes groups I am not in', !mine.data.items.some((g) => g.id === pubId), mine.data);
  const mineA = await call('GET', '/groups?mine=1', { token: A.token });
  check('mine=1 includes my own group', mineA.data.items.some((g) => g.id === pubId), mineA.data);

  const notMemberPost = await call('POST', `/groups/${pubId}/posts`, { token: B.token, body: { content: 'Not a member yet' } });
  check('a non-member cannot post in a group', notMemberPost.status === 403, notMemberPost.data);

  const joinPublic = await call('POST', `/groups/${pubId}/join`, { token: B.token });
  check('joining a public group is immediate', joinPublic.status === 200 && joinPublic.data.status === 'active', joinPublic.data);
  const joinAgain = await call('POST', `/groups/${pubId}/join`, { token: B.token });
  check('joining twice is idempotent', joinAgain.status === 200 && joinAgain.data.alreadyMember === true, joinAgain.data);

  const groupPost = await call('POST', `/groups/${pubId}/posts`, { token: B.token, body: { content: 'First group post about the Nile run' } });
  check('a member can post in the group', groupPost.status === 201, groupPost.data);
  check('the post carries the groupId', groupPost.data.post && groupPost.data.post.groupId === pubId, groupPost.data.post);

  const groupFeed = await call('GET', `/groups/${pubId}/posts`, { token: C.token });
  check('a non-member can read a public group feed', groupFeed.status === 200, groupFeed.data);
  check('the group feed contains the post', groupFeed.data.items.some((p) => p.content.includes('Nile run')), groupFeed.data);

  const priv = await call('POST', '/groups', { token: A.token, body: { name: `Private Circle ${stamp}`, private: true } });
  const privId = priv.data.group.id;
  check('a private group is created private', priv.data.group.private === true, priv.data.group);

  const privRead = await call('GET', `/groups/${privId}`, { token: C.token });
  check('a non-member gets 403 on a private group', privRead.status === 403 && privRead.data.error.code === 'GROUP_PRIVATE', privRead.data);

  const privJoin = await call('POST', `/groups/${privId}/join`, { token: C.token });
  check('joining a private group is pending', privJoin.data.status === 'pending', privJoin.data);

  const pendingRead = await call('GET', `/groups/${privId}/posts`, { token: C.token });
  check('a pending member cannot read the private feed', pendingRead.status === 403, pendingRead.data);

  const membersPending = await call('GET', `/groups/${privId}/members?status=pending`, { token: A.token });
  check('the admin sees the pending request', membersPending.status === 200 && membersPending.data.items.some((m) => m.user.id === C.id), membersPending.data);

  const membersByNonMember = await call('GET', `/groups/${privId}/members`, { token: B.token });
  check('a non-member cannot list members', membersByNonMember.status === 403, membersByNonMember.data);

  const approveByNonAdmin = await call('POST', `/groups/${privId}/members/${C.id}/approve`, { token: B.token });
  check('only the admin can approve', approveByNonAdmin.status === 403 && approveByNonAdmin.data.error.code === 'NOT_GROUP_ADMIN', approveByNonAdmin.data);

  const approve = await call('POST', `/groups/${privId}/members/${C.id}/approve`, { token: A.token });
  check('the admin approves the request', approve.status === 200 && approve.data.status === 'active', approve.data);

  const afterApprove = await call('GET', `/groups/${privId}/posts`, { token: C.token });
  check('an approved member can read the private feed', afterApprove.status === 200, afterApprove.data);

  const approveUnknown = await call('POST', `/groups/${privId}/members/${B.id}/approve`, { token: A.token });
  check('approving someone who never asked is 404', approveUnknown.status === 404, approveUnknown.data);

  const ban = await call('POST', `/groups/${privId}/members/${C.id}/ban`, { token: A.token });
  check('the admin can ban a member', ban.status === 200 && ban.data.status === 'banned', ban.data);

  const bannedRead = await call('GET', `/groups/${privId}/posts`, { token: C.token });
  check('a banned user cannot read the feed', bannedRead.status === 403, bannedRead.data);

  const bannedJoin = await call('POST', `/groups/${privId}/join`, { token: C.token });
  check('a banned user cannot re-join', bannedJoin.status === 403 && bannedJoin.data.error.code === 'GROUP_BANNED', bannedJoin.data);

  const selfBan = await call('POST', `/groups/${privId}/members/${A.id}/ban`, { token: A.token });
  check('the admin cannot ban themselves', selfBan.status === 400, selfBan.data);

  const unban = await call('DELETE', `/groups/${privId}/members/${C.id}/ban`, { token: A.token });
  check('the admin can unban', unban.status === 200 && unban.data.status === 'active', unban.data);

  const unbanAgain = await call('DELETE', `/groups/${privId}/members/${C.id}/ban`, { token: A.token });
  check('unbanning a non-banned user is 404', unbanAgain.status === 404, unbanAgain.data);

  const adminLeave = await call('POST', `/groups/${privId}/leave`, { token: A.token });
  check('the admin cannot leave their own group', adminLeave.status === 403 && adminLeave.data.error.code === 'ADMIN_CANNOT_LEAVE', adminLeave.data);

  const memberLeave = await call('POST', `/groups/${pubId}/leave`, { token: B.token });
  check('a member can leave', memberLeave.status === 200 && memberLeave.data.left === true, memberLeave.data);

  const patchByNonAdmin = await call('PATCH', `/groups/${pubId}`, { token: B.token, body: { name: 'Hijacked' } });
  check('a non-admin cannot edit the group', patchByNonAdmin.status === 403, patchByNonAdmin.data);

  const patch = await call('PATCH', `/groups/${pubId}`, { token: A.token, body: { name: `Cairo Runners Club ${stamp}`, private: false } });
  check('the admin can edit the group', patch.status === 200 && patch.data.group.name.includes('Club'), patch.data);

  const missingGroup = await call('GET', '/groups/does-not-exist', { token: A.token });
  check('an unknown group is 404', missingGroup.status === 404, missingGroup.data);

  const delByNonAdmin = await call('DELETE', `/groups/${pubId}`, { token: B.token });
  check('a non-admin cannot delete the group', delByNonAdmin.status === 403, delByNonAdmin.data);

  const del = await call('DELETE', `/groups/${pubId}`, { token: A.token });
  check('the admin can delete the group', del.status === 200 && del.data.deleted === true, del.data);
  check('deleting the group removes its posts', del.data.postsDeleted >= 1, del.data);

  // ----------------------------------------------------------------- pages
  section('PAGES');
  const pageNoAuth = await call('POST', '/pages', { body: { name: 'Nobody' } });
  check('POST /pages without a token is 401', pageNoAuth.status === 401, pageNoAuth.data);

  const page = await call('POST', '/pages', { token: A.token, body: { name: `Nile Coffee ${stamp}`, category: 'cafe' } });
  check('POST /pages creates a page', page.status === 201, page.data);
  const pageId = page.data.page.id;
  check('a new page has no followers', page.data.page.followerCount === 0, page.data.page);
  check('a new page is not verified', page.data.page.verified === false, page.data.page);
  check('the action button defaults to Contact', page.data.page.actionButton === 'Contact', page.data.page);

  const pageSearch = await call('GET', `/pages?q=Nile%20Coffee%20${stamp}`, { token: B.token });
  check('GET /pages?q= finds it', pageSearch.data.items.length === 1, pageSearch.data);

  const pageView1 = await call('GET', `/pages/${pageId}`, { token: B.token });
  check('a visitor reads the page', pageView1.status === 200, pageView1.data);
  check('the first view is counted', pageView1.data.page.viewsToday === 1, pageView1.data.page);

  const pageView2 = await call('GET', `/pages/${pageId}`, { token: B.token });
  check('a second view the same day increments the counter', pageView2.data.page.viewsToday === 2, pageView2.data.page);

  const ownerView = await call('GET', `/pages/${pageId}`, { token: A.token });
  check("the owner's own view is not counted", ownerView.data.page.viewsToday === 2, ownerView.data.page);

  const follow = await call('POST', `/pages/${pageId}/follow`, { token: B.token });
  check('following a page works', follow.status === 200 && follow.data.following === true, follow.data);
  check('the follower count goes up', follow.data.followerCount === 1, follow.data);
  const followAgain = await call('POST', `/pages/${pageId}/follow`, { token: B.token });
  check('following twice is idempotent', followAgain.data.created === false && followAgain.data.followerCount === 1, followAgain.data);

  const pagePostByNonOwner = await call('POST', `/pages/${pageId}/posts`, { token: B.token, body: { content: 'I am not the page' } });
  check('only the owner can post as the page', pagePostByNonOwner.status === 403 && pagePostByNonOwner.data.error.code === 'NOT_PAGE_OWNER', pagePostByNonOwner.data);

  const pagePost = await call('POST', `/pages/${pageId}/posts`, { token: A.token, body: { content: 'Opening at 8am on the corniche' } });
  check('the owner posts as the page', pagePost.status === 201, pagePost.data);
  check('the post carries the pageId', pagePost.data.post.pageId === pageId, pagePost.data.post);

  const pageFeed = await call('GET', `/pages/${pageId}/posts`, { token: B.token });
  check('the page feed shows its posts', pageFeed.status === 200 && pageFeed.data.items.some((p) => p.content.includes('corniche')), pageFeed.data);

  const insightsByOther = await call('GET', `/pages/${pageId}/insights`, { token: B.token });
  check('insights are owner-only', insightsByOther.status === 403 && insightsByOther.data.error.code === 'NOT_PAGE_OWNER', insightsByOther.data);

  const insights = await call('GET', `/pages/${pageId}/insights`, { token: A.token });
  check('the owner reads insights', insights.status === 200, insights.data);
  check('insights report followers', insights.data.followers === 1, insights.data);
  check('insights report posts', insights.data.posts === 1, insights.data);
  check('insights report views by day', Array.isArray(insights.data.views) && insights.data.views[0].count === 2, insights.data);
  check('insights say they cannot identify a viewer', typeof insights.data.note === 'string' && insights.data.note.includes('cannot identify'), insights.data.note);
  check(
    'no viewer identity anywhere in insights',
    !JSON.stringify(insights.data).includes(B.id) && !JSON.stringify(insights.data).includes(B.username),
    insights.data
  );

  const patchPageByOther = await call('PATCH', `/pages/${pageId}`, { token: B.token, body: { name: 'Hijack' } });
  check('only the owner can edit the page', patchPageByOther.status === 403, patchPageByOther.data);
  const patchPage = await call('PATCH', `/pages/${pageId}`, { token: A.token, body: { name: `Nile Coffee Roasters ${stamp}`, actionButton: 'Order' } });
  check('the owner edits the page', patchPage.status === 200 && patchPage.data.page.actionButton === 'Order', patchPage.data);

  const unfollow = await call('DELETE', `/pages/${pageId}/follow`, { token: B.token });
  check('unfollowing works', unfollow.data.following === false && unfollow.data.followerCount === 0, unfollow.data);

  const delPageByOther = await call('DELETE', `/pages/${pageId}`, { token: B.token });
  check('only the owner can delete the page', delPageByOther.status === 403, delPageByOther.data);
  const delPage = await call('DELETE', `/pages/${pageId}`, { token: A.token });
  check('the owner deletes the page', delPage.status === 200 && delPage.data.deleted === true, delPage.data);

  const missingPage = await call('GET', '/pages/does-not-exist');
  check('an unknown page is 404', missingPage.status === 404, missingPage.data);

  // ----------------------------------------------------------- marketplace
  section('MARKETPLACE');
  const listingNoAuth = await call('POST', '/listings', { body: { title: 'x', price: 1 } });
  check('POST /listings without a token is 401', listingNoAuth.status === 401, listingNoAuth.data);

  const badCondition = await call('POST', '/listings', { token: A.token, body: { title: 'Bike', price: 100, condition: 'broken' } });
  check('an unknown condition is rejected', badCondition.status === 400, badCondition.data);

  const badPrice = await call('POST', '/listings', { token: A.token, body: { title: 'Bike', price: -5 } });
  check('a negative price is rejected', badPrice.status === 400, badPrice.data);

  const listing = await call('POST', '/listings', { token: A.token, body: { title: `Vintage bicycle ${stamp}`, price: 1500.456, city: 'Giza', condition: 'used' } });
  check('POST /listings creates a listing', listing.status === 201, listing.data);
  const listingId = listing.data.listing.id;
  check('the price is rounded to two decimals', listing.data.listing.price === 1500.46, listing.data.listing);
  check('a new listing is not sold', listing.data.listing.sold === false, listing.data.listing);

  const second = await call('POST', '/listings', { token: B.token, body: { title: `Desk lamp ${stamp}`, price: 200, city: 'Cairo', condition: 'new' } });
  check('a second seller can list', second.status === 201, second.data);

  const allListings = await call('GET', '/listings', { token: C.token });
  check('GET /listings returns both', allListings.data.items.length >= 2, allListings.data);

  const cityFilter = await call('GET', '/listings?city=Giza', { token: C.token });
  check('city filter works', cityFilter.data.items.every((l) => l.city === 'Giza') && cityFilter.data.items.length >= 1, cityFilter.data);

  const priceFilter = await call('GET', '/listings?minPrice=1000&maxPrice=2000', { token: C.token });
  check('price range filter works', priceFilter.data.items.every((l) => l.price >= 1000 && l.price <= 2000), priceFilter.data);

  const titleFilter = await call('GET', `/listings?q=Vintage%20bicycle%20${stamp}`, { token: C.token });
  check('title search works', titleFilter.data.items.length === 1, titleFilter.data);

  const one = await call('GET', `/listings/${listingId}`, { token: C.token });
  check('GET /listings/:id returns the listing', one.status === 200 && one.data.listing.id === listingId, one.data);
  check('the seller is summarised', one.data.listing.seller && one.data.listing.seller.username === A.username, one.data.listing.seller);
  check('no contact details leak', !JSON.stringify(one.data).includes('@orbis.test') && !JSON.stringify(one.data).includes('phone'), one.data);

  const patchByOther = await call('PATCH', `/listings/${listingId}`, { token: B.token, body: { price: 1 } });
  check('only the seller can edit a listing', patchByOther.status === 403 && patchByOther.data.error.code === 'NOT_LISTING_SELLER', patchByOther.data);

  const patchListing = await call('PATCH', `/listings/${listingId}`, { token: A.token, body: { price: 1200 } });
  check('the seller edits the price', patchListing.status === 200 && patchListing.data.listing.price === 1200, patchListing.data);

  const soldByOther = await call('POST', `/listings/${listingId}/sold`, { token: B.token });
  check('only the seller can mark sold', soldByOther.status === 403, soldByOther.data);

  const sold = await call('POST', `/listings/${listingId}/sold`, { token: A.token });
  check('the seller marks it sold', sold.status === 200 && sold.data.listing.sold === true, sold.data);
  const soldAgain = await call('POST', `/listings/${listingId}/sold`, { token: A.token });
  check('marking sold twice changes nothing', soldAgain.data.changed === false, soldAgain.data);

  const defaultList = await call('GET', '/listings', { token: C.token });
  check('sold listings are hidden by default', !defaultList.data.items.some((l) => l.id === listingId), defaultList.data);
  const soldList = await call('GET', '/listings?sold=1', { token: C.token });
  check('sold=1 shows sold listings', soldList.data.items.some((l) => l.id === listingId), soldList.data);

  const block = await call('POST', `/users/${A.id}/block`, { token: C.token });
  check('C blocks A', block.status === 200, block.data);
  const blockedList = await call('GET', '/listings', { token: C.token });
  check("a blocked seller's listings are hidden", !blockedList.data.items.some((l) => l.sellerId === A.id), blockedList.data);
  await call('DELETE', `/users/${A.id}/block`, { token: C.token });

  const delByOther = await call('DELETE', `/listings/${listingId}`, { token: B.token });
  check('only the seller can delete', delByOther.status === 403, delByOther.data);
  const delListing = await call('DELETE', `/listings/${listingId}`, { token: A.token });
  check('the seller deletes the listing', delListing.status === 200 && delListing.data.deleted === true, delListing.data);
  const goneListing = await call('GET', `/listings/${listingId}`, { token: C.token });
  check('a deleted listing is 404', goneListing.status === 404, goneListing.data);

  // ------------------------------------------------- delete impact + events
  section('DELETE IMPACT (the count the client confirms with)');
  const grp = await call('POST', '/groups', { token: A.token, body: { name: `Impact Group ${stamp}` } });
  const grpId = grp.data.group.id;
  await call('POST', `/groups/${grpId}/join`, { token: B.token });
  const impactPost = await call('POST', `/groups/${grpId}/posts`, { token: B.token, body: { content: 'A post that would be deleted' } });
  await call('POST', `/posts/${impactPost.data.post.id}/comments`, { token: A.token, body: { content: 'and a comment' } });

  const impactByNonAdmin = await call('GET', `/groups/${grpId}/delete-impact`, { token: B.token });
  check('delete-impact is admin-only', impactByNonAdmin.status === 403, impactByNonAdmin.data);

  const impact = await call('GET', `/groups/${grpId}/delete-impact`, { token: A.token });
  check('delete-impact counts the posts that would go', impact.status === 200 && impact.data.posts === 1, impact.data);
  check('delete-impact counts the comments that would go', impact.data.comments === 1, impact.data);
  check('delete-impact counts the members', impact.data.members === 2, impact.data);
  check('delete-impact carries a sentence the app can show', typeof impact.data.warning === 'string' && impact.data.warning.includes('cannot be undone'), impact.data.warning);

  // A post added AFTER the impact call must still be counted by the delete. If
  // the delete just echoed the earlier impact number, this catches it.
  const latePost = await call('POST', `/groups/${grpId}/posts`, { token: B.token, body: { content: 'A post added after the impact call' } });
  check('a second post is added after the impact call', latePost.status === 201, latePost.data);
  const grpDelete = await call('DELETE', `/groups/${grpId}`, { token: A.token });
  check('the delete counts posts at delete time, not at impact time', grpDelete.data.postsDeleted === 2 && impact.data.posts === 1, grpDelete.data);

  const impPage = await call('POST', '/pages', { token: A.token, body: { name: `Impact Page ${stamp}` } });
  const impPageId = impPage.data.page.id;
  await call('POST', `/pages/${impPageId}/posts`, { token: A.token, body: { content: 'Page post that would be deleted' } });
  const pageImpactByOther = await call('GET', `/pages/${impPageId}/delete-impact`, { token: B.token });
  check('page delete-impact is owner-only', pageImpactByOther.status === 403, pageImpactByOther.data);
  const pageImpact = await call('GET', `/pages/${impPageId}/delete-impact`, { token: A.token });
  check('page delete-impact counts posts', pageImpact.data.posts === 1, pageImpact.data);
  check('page delete-impact carries a warning', pageImpact.data.warning.includes('cannot be undone'), pageImpact.data.warning);

  section('EVENTS');
  const eventNoAuth = await call('POST', '/events', { body: { title: 'x', eventTime: '2027-01-01T10:00:00Z' } });
  check('POST /events without a token is 401', eventNoAuth.status === 401, eventNoAuth.data);

  const badTime = await call('POST', '/events', { token: A.token, body: { title: 'Bad', eventTime: 'not-a-date' } });
  check('an invalid eventTime is rejected', badTime.status === 400, badTime.data);

  const event = await call('POST', '/events', {
    token: A.token,
    body: { title: `Nile Cleanup ${stamp}`, eventTime: '2027-03-14T18:30:00+02:00', location: 'Corniche, Cairo', isOnline: false },
  });
  check('POST /events creates an event', event.status === 201, event.data);
  const eventId = event.data.event.id;
  check('the time is stored as UTC', event.data.event.eventTime === '2027-03-14T16:30:00.000Z', event.data.event);
  check('the location is kept', event.data.event.location === 'Corniche, Cairo', event.data.event);
  check('a new event has no attendees', event.data.event.counts.going === 0, event.data.event);
  check('the host has not RSVPed', event.data.event.myRsvp === null, event.data.event);

  const upcoming = await call('GET', '/events?upcoming=1', { token: B.token });
  check('GET /events?upcoming=1 lists it', upcoming.data.items.some((e) => e.id === eventId), upcoming.data);

  const past = await call('POST', '/events', { token: A.token, body: { title: `Past Event ${stamp}`, eventTime: '2020-01-01T10:00:00Z' } });
  const upcomingOnly = await call('GET', '/events?upcoming=1', { token: B.token });
  check('a past event is not upcoming', !upcomingOnly.data.items.some((e) => e.id === past.data.event.id), upcomingOnly.data);

  const rsvp = await call('POST', `/events/${eventId}/rsvp`, { token: B.token, body: { status: 'going' } });
  check('B RSVPs going', rsvp.status === 200 && rsvp.data.myRsvp === 'going', rsvp.data);
  check('the going count goes up', rsvp.data.counts.going === 1, rsvp.data);

  const badStatus = await call('POST', `/events/${eventId}/rsvp`, { token: C.token, body: { status: 'maybe' } });
  check('an unknown RSVP status is rejected', badStatus.status === 400, badStatus.data);

  const changeRsvp = await call('POST', `/events/${eventId}/rsvp`, { token: B.token, body: { status: 'interested' } });
  check('changing an RSVP moves the count', changeRsvp.data.counts.going === 0 && changeRsvp.data.counts.interested === 1, changeRsvp.data);

  const attendees = await call('GET', `/events/${eventId}/attendees?status=interested`, { token: A.token });
  check('attendees lists the interested', attendees.status === 200 && attendees.data.items.some((i) => i.user.id === B.id), attendees.data);

  const attendeesGoing = await call('GET', `/events/${eventId}/attendees`, { token: A.token });
  check('attendees defaults to going', attendeesGoing.data.status === 'going' && attendeesGoing.data.items.length === 0, attendeesGoing.data);

  const mineEvents = await call('GET', '/events?mine=1', { token: B.token });
  check('mine=1 includes events I answered', mineEvents.data.items.some((e) => e.id === eventId), mineEvents.data);

  const unrsvp = await call('DELETE', `/events/${eventId}/rsvp`, { token: B.token });
  check('deleting an RSVP clears it', unrsvp.data.myRsvp === null && unrsvp.data.counts.interested === 0, unrsvp.data);
  const unrsvpAgain = await call('DELETE', `/events/${eventId}/rsvp`, { token: B.token });
  check('deleting an RSVP twice is idempotent', unrsvpAgain.data.removed === false, unrsvpAgain.data);

  const patchEventByOther = await call('PATCH', `/events/${eventId}`, { token: B.token, body: { title: 'Hijack' } });
  check('only the host can edit an event', patchEventByOther.status === 403 && patchEventByOther.data.error.code === 'NOT_EVENT_HOST', patchEventByOther.data);

  const patchEvent = await call('PATCH', `/events/${eventId}`, { token: A.token, body: { title: `Nile Cleanup Day ${stamp}` } });
  check('the host edits the event', patchEvent.status === 200 && patchEvent.data.event.title.includes('Day'), patchEvent.data);

  const missingEvent = await call('GET', '/events/does-not-exist');
  check('an unknown event is 404', missingEvent.status === 404, missingEvent.data);

  await call('POST', `/events/${eventId}/rsvp`, { token: C.token, body: { status: 'going' } });
  const delEventByOther = await call('DELETE', `/events/${eventId}`, { token: B.token });
  check('only the host can delete an event', delEventByOther.status === 403, delEventByOther.data);
  const delEvent = await call('DELETE', `/events/${eventId}`, { token: A.token });
  check('the host deletes the event', delEvent.status === 200 && delEvent.data.deleted === true, delEvent.data);
  check('the delete reports the RSVPs removed', delEvent.data.rsvpsDeleted === 1, delEvent.data);

  section('WATCH AND LIVE (metadata only)');
  const videoPost = await call('POST', '/posts', { token: A.token, body: { content: 'A long video about the Nile', kind: 'video', mediaUrl: '/uploads/example.mp4' } });
  check('a video post is created', videoPost.status === 201 && videoPost.data.post.kind === 'video', videoPost.data);
  const plainPost = await call('POST', '/posts', { token: A.token, body: { content: 'Just a text post' } });

  const watch = await call('GET', '/watch', { token: B.token });
  check('GET /watch returns 200', watch.status === 200, watch.data);
  check('watch includes the video post', watch.data.items.some((p) => p.id === videoPost.data.post.id), watch.data.items.length);
  check('watch excludes plain text posts', !watch.data.items.some((p) => p.id === plainPost.data.post.id), watch.data.items.length);
  check('watch states there is no live transport', watch.data.transport === 'none', watch.data.transport);

  const liveNoAuth = await call('POST', '/lives', { body: { title: 'x' } });
  check('POST /lives without a token is 401', liveNoAuth.status === 401, liveNoAuth.data);

  const live = await call('POST', '/lives', { token: A.token, body: { title: `Cooking with Amal ${stamp}` } });
  check('POST /lives starts a room', live.status === 201 && live.data.live.status === 'live', live.data);
  const liveId = live.data.live.id;
  check('a live reports transport none in the payload', live.data.live.transport === 'none', live.data.live);
  check('a new live has no guests or comments', live.data.live.guestCount === 0 && live.data.live.commentCount === 0, live.data.live);

  const liveList = await call('GET', '/lives?status=live', { token: B.token });
  check('GET /lives lists the live room', liveList.data.items.some((l) => l.id === liveId), liveList.data);

  const comment1 = await call('POST', `/lives/${liveId}/comments`, { token: B.token, body: { text: 'First!' } });
  check('a viewer comments in the room', comment1.status === 201, comment1.data);
  const comment2 = await call('POST', `/lives/${liveId}/comments`, { token: C.token, body: { text: 'Second' } });
  check('a second viewer comments', comment2.status === 201, comment2.data);

  const afterOne = await call('GET', `/lives/${liveId}/comments?after=${comment1.data.comment.id}`, { token: B.token });
  check('after= returns only newer comments', afterOne.data.items.length === 1 && afterOne.data.items[0].id === comment2.data.comment.id, afterOne.data);

  const guestByOther = await call('POST', `/lives/${liveId}/guests/${B.id}`, { token: B.token });
  check('only the host adds guests', guestByOther.status === 403 && guestByOther.data.error.code === 'NOT_LIVE_HOST', guestByOther.data);

  const guest = await call('POST', `/lives/${liveId}/guests/${B.id}`, { token: A.token });
  check('the host adds a guest', guest.status === 200 && guest.data.guests.length === 1, guest.data);

  const guestRemove = await call('DELETE', `/lives/${liveId}/guests/${B.id}`, { token: A.token });
  check('the host removes a guest', guestRemove.data.removed === true && guestRemove.data.guests.length === 0, guestRemove.data);

  const endByOther = await call('POST', `/lives/${liveId}/end`, { token: B.token });
  check('only the host ends the room', endByOther.status === 403, endByOther.data);

  const ended = await call('POST', `/lives/${liveId}/end`, { token: A.token });
  check('the host ends the room', ended.status === 200 && ended.data.live.status === 'ended', ended.data);
  check('the end time is recorded', Boolean(ended.data.live.endedAt), ended.data.live);
  const endedAgain = await call('POST', `/lives/${liveId}/end`, { token: A.token });
  check('ending twice is idempotent', endedAgain.status === 200 && endedAgain.data.live.endedAt === ended.data.live.endedAt, endedAgain.data);

  const commentAfterEnd = await call('POST', `/lives/${liveId}/comments`, { token: C.token, body: { text: 'Too late' } });
  check('comments are closed once the room ends', commentAfterEnd.status === 400, commentAfterEnd.data);

  const liveDetail = await call('GET', `/lives/${liveId}`, { token: B.token });
  check('the room detail carries its comments', liveDetail.data.live.comments.length === 2, liveDetail.data.live.comments.length);

  const missingLive = await call('GET', '/lives/does-not-exist');
  check('an unknown live is 404', missingLive.status === 404, missingLive.data);

  section('SHOPPING (no payment)');
  const product = await call('POST', '/products', { token: A.token, body: { name: `طقم أكواب ${stamp}`, price: 249.999, stock: 5 } });
  check('POST /products creates a product', product.status === 201, product.data);
  check('the price is rounded to two decimals', product.data.product.price === 250, product.data.product);
  check('stock is reported', product.data.product.stock === 5 && product.data.product.inStock === true, product.data.product);

  const cheap = await call('POST', '/products', { token: B.token, body: { name: `كوباية ${stamp}`, price: 30, stock: 1 } });
  const cheapId = cheap.data.product.id;

  const productSearch = await call('GET', `/products?q=أكواب%20${stamp}`, { token: C.token });
  check('GET /products?q= searches by name', productSearch.data.items.length === 1, productSearch.data);

  const productPatchByOther = await call('PATCH', `/products/${product.data.product.id}`, { token: B.token, body: { price: 1 } });
  check('only the seller edits a product', productPatchByOther.status === 403 && productPatchByOther.data.error.code === 'NOT_PRODUCT_SELLER', productPatchByOther.data);

  const cartAdd = await call('POST', '/cart/items', { token: C.token, body: { productId: product.data.product.id, qty: 2 } });
  check('adding to the cart works', cartAdd.status === 201 && cartAdd.data.cart.itemCount === 2, cartAdd.data);
  check('the cart total is computed', cartAdd.data.cart.total === 500, cartAdd.data.cart);

  const cartIncrement = await call('POST', '/cart/items', { token: C.token, body: { productId: product.data.product.id, qty: 1 } });
  check('adding again increments the line', cartIncrement.data.cart.itemCount === 3 && cartIncrement.data.cart.total === 750, cartIncrement.data.cart);

  const cartSet = await call('PATCH', `/cart/items/${product.data.product.id}`, { token: C.token, body: { qty: 1 } });
  check('setting the quantity works', cartSet.data.cart.itemCount === 1, cartSet.data.cart);

  const cartRemove = await call('DELETE', `/cart/items/${product.data.product.id}`, { token: C.token });
  check('removing a cart line works', cartRemove.data.removed === true && cartRemove.data.cart.itemCount === 0, cartRemove.data);

  const emptyOrder = await call('POST', '/orders', { token: C.token });
  check('ordering an empty cart is 400', emptyOrder.status === 400, emptyOrder.data);

  // Out of stock: ask for more than exists, and prove nothing was written.
  await call('POST', '/cart/items', { token: C.token, body: { productId: cheapId, qty: 2 } });
  const outOfStock = await call('POST', '/orders', { token: C.token });
  check('ordering more than stock is 409', outOfStock.status === 409 && outOfStock.data.error.code === 'OUT_OF_STOCK', outOfStock.data);
  const afterFail = await call('GET', `/products/${cheapId}`, { token: C.token });
  check('a failed order does not decrement stock', afterFail.data.product.stock === 1, afterFail.data.product);
  const cartAfterFail = await call('GET', '/cart', { token: C.token });
  check('a failed order keeps the cart', cartAfterFail.data.cart.itemCount === 2, cartAfterFail.data.cart);
  await call('DELETE', `/cart/items/${cheapId}`, { token: C.token });

  // A real order.
  await call('POST', '/cart/items', { token: C.token, body: { productId: cheapId, qty: 1 } });
  const order = await call('POST', '/orders', { token: C.token });
  check('POST /orders places the order', order.status === 201, order.data);
  check('the order total is right', order.data.order.total === 30, order.data.order);
  check('the order records what was bought', order.data.order.items.length === 1 && order.data.order.items[0].qty === 1, order.data.order);
  check('the order line snapshots the unit price', order.data.order.items[0].unitPrice === 30, order.data.order);
  check('the order says no payment was taken', typeof order.data.order.note === 'string' && order.data.order.note.includes('No payment'), order.data.order);
  const afterOrder = await call('GET', `/products/${cheapId}`, { token: C.token });
  check('a placed order decrements stock', afterOrder.data.product.stock === 0, afterOrder.data.product);
  const cartAfterOrder = await call('GET', '/cart', { token: C.token });
  check('a placed order clears the cart', cartAfterOrder.data.cart.itemCount === 0, cartAfterOrder.data.cart);

  const myOrders = await call('GET', '/orders', { token: C.token });
  check('GET /orders lists my orders', myOrders.data.items.some((o) => o.id === order.data.order.id), myOrders.data);
  const orderByOther = await call('GET', `/orders/${order.data.order.id}`, { token: B.token });
  check("another user cannot read my order", orderByOther.status === 403 && orderByOther.data.error.code === 'NOT_ORDER_OWNER', orderByOther.data);

  const blockSeller = await call('POST', `/users/${B.id}/block`, { token: C.token });
  const blockedCart = await call('POST', '/cart/items', { token: C.token, body: { productId: cheapId } });
  check("a blocked seller's product cannot be added to the cart", blockedCart.status === 404, blockedCart.data);
  await call('DELETE', `/users/${B.id}/block`, { token: C.token });

  section('SHOP PRICING, STOCK AND TOTALS');
  // Prices chosen so float accumulation would show: 0.10 + 0.20 is the classic.
  const p1 = await call('POST', '/products', { token: A.token, body: { name: `صنف أ ${stamp}`, price: 0.1, stock: 10 } });
  const p2 = await call('POST', '/products', { token: B.token, body: { name: `صنف ب ${stamp}`, price: 0.2, stock: 10 } });
  const p3 = await call('POST', '/products', { token: A.token, body: { name: `صنف ج ${stamp}`, price: 199.99, stock: 2 } });

  await call('POST', '/cart/items', { token: C.token, body: { productId: p1.data.product.id, qty: 3 } });
  await call('POST', '/cart/items', { token: C.token, body: { productId: p2.data.product.id, qty: 1 } });
  await call('POST', '/cart/items', { token: C.token, body: { productId: p3.data.product.id, qty: 2 } });

  const cart = await call('GET', '/cart', { token: C.token });
  // 0.10*3 + 0.20*1 + 199.99*2 = 400.48. Accumulating floats gives 400.48000000000002.
  check('the cart totals three lines in cents, not floats', cart.data.cart.total === 400.48, cart.data.cart);
  check('each line total is right', cart.data.cart.items.every((item) => item.lineTotal === Math.round(item.unitPrice * 100) * item.qty / 100), cart.data.cart.items);
  check('the cart currency is EGP', cart.data.cart.currency === 'EGP', cart.data.cart);

  const pricedOrder = await call('POST', '/orders', { token: C.token });
  check('the order total matches the cart total', pricedOrder.data.order.total === cart.data.cart.total, { order: pricedOrder.data.order.total, cart: cart.data.cart.total });
  check('the order total equals the sum of its lines', pricedOrder.data.order.items.reduce((sum, item) => sum + Math.round(item.lineTotal * 100), 0) === Math.round(pricedOrder.data.order.total * 100), pricedOrder.data.order);
  check('the order carries the currency', pricedOrder.data.order.currency === 'EGP', pricedOrder.data.order);

  const stockAfter = await Promise.all([
    call('GET', `/products/${p1.data.product.id}`, { token: A.token }),
    call('GET', `/products/${p3.data.product.id}`, { token: A.token }),
  ]);
  check('stock is decremented per line', stockAfter[0].data.product.stock === 7 && stockAfter[1].data.product.stock === 0, stockAfter.map((r) => r.data.product.stock));

  // A price change after the order must not rewrite what was bought.
  await call('PATCH', `/products/${p1.data.product.id}`, { token: A.token, body: { price: 9.99 } });
  const orderAfterPriceChange = await call('GET', `/orders/${pricedOrder.data.order.id}`, { token: C.token });
  check(
    'an order keeps the price it was bought at after the seller edits it',
    orderAfterPriceChange.data.order.items.find((item) => item.productId === p1.data.product.id).unitPrice === 0.1,
    orderAfterPriceChange.data.order
  );
  check(
    'the stored total still equals its lines after the edit',
    Math.round(orderAfterPriceChange.data.order.total * 100) === orderAfterPriceChange.data.order.items.reduce((sum, item) => sum + Math.round(item.lineTotal * 100), 0),
    orderAfterPriceChange.data.order
  );

  // A cart line follows the current price, so the cart can never show a stale total.
  const p4 = await call('POST', '/products', { token: A.token, body: { name: `سعر متغير ${stamp}`, price: 100, stock: 5 } });
  await call('POST', '/cart/items', { token: B.token, body: { productId: p4.data.product.id, qty: 1 } });
  const before = await call('GET', '/cart', { token: B.token });
  await call('PATCH', `/products/${p4.data.product.id}`, { token: A.token, body: { price: 80 } });
  const after = await call('GET', '/cart', { token: B.token });
  check('a cart re-prices when the seller changes the price', before.data.cart.total === 100 && after.data.cart.total === 80, { before: before.data.cart.total, after: after.data.cart.total });

  // A product already ordered cannot be deleted out from under the buyer.
  const deleteOrdered = await call('DELETE', `/products/${p1.data.product.id}`, { token: A.token });
  check('an ordered product cannot be deleted', deleteOrdered.status === 409 && deleteOrdered.data.error.code === 'PRODUCT_HAS_ORDERS', deleteOrdered.data);
  const stillListed = await call('GET', `/products/${p1.data.product.id}`, { token: A.token });
  check('the refused delete leaves the product in place', stillListed.status === 200, stillListed.data);

  // Two buyers, one unit left: the second order must fail whole, not half.
  const lastUnit = await call('POST', '/products', { token: A.token, body: { name: `آخر قطعة ${stamp}`, price: 50, stock: 1 } });
  await call('POST', '/cart/items', { token: B.token, body: { productId: lastUnit.data.product.id, qty: 1 } });
  await call('POST', '/cart/items', { token: C.token, body: { productId: lastUnit.data.product.id, qty: 1 } });
  const firstBuyer = await call('POST', '/orders', { token: B.token });
  check('the first buyer gets the last unit', firstBuyer.status === 201, firstBuyer.data);
  const secondBuyer = await call('POST', '/orders', { token: C.token });
  check('the second buyer is refused, not oversold', secondBuyer.status === 409 && secondBuyer.data.error.code === 'OUT_OF_STOCK', secondBuyer.data);
  const afterRace = await call('GET', `/products/${lastUnit.data.product.id}`, { token: A.token });
  check('stock never goes negative', afterRace.data.product.stock === 0, afterRace.data.product);

  // --------------------------------------------------------- storage seam
  section('STORAGE SEAM');
  check(
    'both storage drivers are registered and local is the default',
    storage.availableDrivers().sort().join(',') === 'bucket,local' && storage.driverName() === 'local',
    { drivers: storage.availableDrivers(), active: storage.driverName() }
  );

  const png = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100ffff03000006000557bfabd40000000049454e44ae426082',
    'hex'
  );
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'pixel.png');
  const upload = await call('POST', '/media', { token: A.token, form });
  check('POST /media accepts an image through the seam', upload.status === 201, upload.data);
  const mediaUrl = upload.data.media.url;
  const mediaKey = upload.data.media.filename;
  check('the response carries a /uploads URL', mediaUrl.startsWith('/uploads/'), mediaUrl);
  check('the bytes exist where the seam said', (await storage.exists(mediaKey)) === true, mediaKey);
  check('the file is on disk in the upload dir', fs.existsSync(path.join(process.env.UPLOAD_DIR, mediaKey)), mediaKey);

  const mediaList = await call('GET', '/media', { token: A.token });
  check('GET /media lists it', mediaList.status === 200 && mediaList.data.items.some((m) => m.id === upload.data.media.id), mediaList.data);

  // Ownership first: B must not be able to delete A's upload, and the file must
  // still be there afterwards. Then the owner deletes, and it is gone.
  const mediaDelByOther = await call('DELETE', `/media/${upload.data.media.id}`, { token: B.token });
  check("someone else cannot delete another user's media", mediaDelByOther.status === 403 && mediaDelByOther.data.error.code === 'NOT_MEDIA_OWNER', mediaDelByOther.data);
  check('the refused delete leaves the file in place', (await storage.exists(mediaKey)) === true, mediaKey);

  const delMissing = await call('DELETE', '/media/does-not-exist', { token: A.token });
  check('deleting an unknown media id is 404', delMissing.status === 404, delMissing.data);

  const delMedia = await call('DELETE', `/media/${upload.data.media.id}`, { token: A.token });
  check('the owner can delete their media', delMedia.status === 204, delMedia.data);
  check('the file is gone from storage', (await storage.exists(mediaKey)) === false, mediaKey);

  await new Promise((resolve) => server.close(resolve));

  log('');
  log(`RESULT: ${passed} passed, ${failed} failed`);
  if (failed > 0) {
    log(`FAILED: ${failures.join('; ')}`);
    process.exit(1);
  }
}

main().catch((err) => {
  log(`ERROR: ${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
