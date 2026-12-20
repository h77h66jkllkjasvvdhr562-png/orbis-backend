#!/usr/bin/env bash
# Manual curl walkthrough of the Orbis API. Run against a fresh server:
#   BASE_URL=http://127.0.0.1:4000 bash test/curl-demo.sh
set -uo pipefail

BASE="${BASE_URL:-http://127.0.0.1:4000}"
STAMP="$(date +%s)"
EMAIL="curl.${STAMP}@orbis.test"
PASS="CurlDemo123!"
EMAIL2="curl2.${STAMP}@orbis.test"

say() { printf '\n### %s\n' "$1"; }
req() { printf '$ curl %s\n' "$*"; }

say "GET /health"
req "GET $BASE/health"
curl -s "$BASE/health"; echo

say "POST /auth/register (user A)"
req "POST $BASE/auth/register"
REG=$(curl -s -X POST "$BASE/auth/register" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL\",\"password\":\"$PASS\",\"displayName\":\"Curl User\"}")
echo "$REG"
TOKEN=$(printf '%s' "$REG" | python3 -c 'import sys,json;print(json.load(sys.stdin)["accessToken"])')
REFRESH=$(printf '%s' "$REG" | python3 -c 'import sys,json;print(json.load(sys.stdin)["refreshToken"])')
UID_A=$(printf '%s' "$REG" | python3 -c 'import sys,json;print(json.load(sys.stdin)["user"]["id"])')

say "POST /auth/register (user B)"
REG2=$(curl -s -X POST "$BASE/auth/register" -H 'Content-Type: application/json' \
  -d "{\"email\":\"$EMAIL2\",\"password\":\"$PASS\",\"displayName\":\"Curl User Two\"}")
echo "$REG2"
TOKEN2=$(printf '%s' "$REG2" | python3 -c 'import sys,json;print(json.load(sys.stdin)["accessToken"])')
UID_B=$(printf '%s' "$REG2" | python3 -c 'import sys,json;print(json.load(sys.stdin)["user"]["id"])')

say "POST /auth/login"
req "POST $BASE/auth/login"
curl -s -X POST "$BASE/auth/login" -H 'Content-Type: application/json' \
  -d "{\"identifier\":\"$EMAIL\",\"password\":\"$PASS\"}"; echo

say "GET /auth/me"
req "GET $BASE/auth/me -H 'Authorization: Bearer \$TOKEN'"
curl -s "$BASE/auth/me" -H "Authorization: Bearer $TOKEN"; echo

say "PATCH /users/:id (own profile)"
req "PATCH $BASE/users/$UID_A"
curl -s -X PATCH "$BASE/users/$UID_A" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"bio":"Testing Orbis with curl."}'; echo

say "POST /users/:id/follow (A follows B)"
req "POST $BASE/users/$UID_B/follow"
curl -s -X POST "$BASE/users/$UID_B/follow" -H "Authorization: Bearer $TOKEN"; echo

say "POST /posts"
req "POST $BASE/posts"
POST=$(curl -s -X POST "$BASE/posts" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d "{\"content\":\"First post from curl $STAMP\"}")
echo "$POST"
POST_ID=$(printf '%s' "$POST" | python3 -c 'import sys,json;print(json.load(sys.stdin)["post"]["id"])')

say "GET /posts/:id"
req "GET $BASE/posts/$POST_ID"
curl -s "$BASE/posts/$POST_ID" -H "Authorization: Bearer $TOKEN"; echo

say "POST /posts/:id/like (as B)"
req "POST $BASE/posts/$POST_ID/like"
curl -s -X POST "$BASE/posts/$POST_ID/like" -H "Authorization: Bearer $TOKEN2"; echo

say "POST /posts/:id/comments (as B)"
req "POST $BASE/posts/$POST_ID/comments"
curl -s -X POST "$BASE/posts/$POST_ID/comments" -H "Authorization: Bearer $TOKEN2" \
  -H 'Content-Type: application/json' -d '{"content":"Nice one!"}'; echo

say "GET /posts/:id/comments"
req "GET $BASE/posts/$POST_ID/comments"
curl -s "$BASE/posts/$POST_ID/comments" -H "Authorization: Bearer $TOKEN"; echo

say "GET /feed"
req "GET $BASE/feed?limit=5"
curl -s "$BASE/feed?limit=5" -H "Authorization: Bearer $TOKEN"; echo

say "GET /reels"
req "GET $BASE/reels?limit=5"
curl -s "$BASE/reels?limit=5" -H "Authorization: Bearer $TOKEN"; echo

say "GET /feed item reason (why is this post here?)"
req "GET $BASE/feed?scope=global&limit=1"
curl -s "$BASE/feed?scope=global&limit=1" -H "Authorization: Bearer $TOKEN"; echo

say "GET /search?q= (Arabic: query القاهره must find القاهرة)"
AR=$(curl -s -X POST "$BASE/posts" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"content":"ذهبت إلى القاهرة اليوم"}')
AR_ID=$(printf '%s' "$AR" | python3 -c 'import sys,json;print(json.load(sys.stdin)["post"]["id"])')
curl -s -X POST "$BASE/posts/$AR_ID/comments" -H "Authorization: Bearer $TOKEN2" \
  -H 'Content-Type: application/json' -d '{"content":"أفضل مطعم في الجيزه"}' > /dev/null
req "GET $BASE/search?q=القاهره"
curl -s "$BASE/search?q=%D8%A7%D9%84%D9%82%D8%A7%D9%87%D8%B1%D9%87" -H "Authorization: Bearer $TOKEN"; echo
req "GET $BASE/search?q=الجيزة  (matches the comment, spelled with ه there)"
curl -s "$BASE/search?q=%D8%A7%D9%84%D8%AC%D9%8A%D8%B2%D8%A9" -H "Authorization: Bearer $TOKEN"; echo

say "POST /posts/:id/repost + bookmark (spec routes)"
req "POST $BASE/posts/$POST_ID/repost"
curl -s -X POST "$BASE/posts/$POST_ID/repost" -H "Authorization: Bearer $TOKEN2"; echo
req "POST $BASE/posts/$POST_ID/bookmark"
curl -s -X POST "$BASE/posts/$POST_ID/bookmark" -H "Authorization: Bearer $TOKEN"; echo
req "GET $BASE/me/bookmarks"
curl -s "$BASE/me/bookmarks" -H "Authorization: Bearer $TOKEN" | cut -c1-260; echo

say "GET /feed/for-you (ranked, reels and videos included)"
req "GET $BASE/feed/for-you?limit=3"
curl -s "$BASE/feed/for-you?limit=3" -H "Authorization: Bearer $TOKEN" | cut -c1-520; echo

say "POST /posts with hashtags (feeds trending and hashtag search)"
curl -s -X POST "$BASE/posts" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"content":"Sunset over the Nile #Cairo #city","category":"travel","city":"Cairo"}' > /dev/null

say "GET /trending (public)"
req "GET $BASE/trending"
curl -s "$BASE/trending"; echo

say "GET /search?q=#Cairo (hashtag mode)"
req "GET $BASE/search?q=%23Cairo"
curl -s "$BASE/search?q=%23Cairo" -H "Authorization: Bearer $TOKEN" | cut -c1-300; echo

say "B follows A, so stories and suggestions have something to show"
curl -s -X POST "$BASE/users/$UID_A/follow" -H "Authorization: Bearer $TOKEN2" > /dev/null
curl -s -X POST "$BASE/users/stranger.$STAMP/follow" -H "Authorization: Bearer $TOKEN2" > /dev/null
curl -s -X POST "$BASE/users/$UID_B/follow" -H "Authorization: Bearer $TOKEN" > /dev/null

say "POST /stories + GET /stories"
req "POST $BASE/stories"
curl -s -X POST "$BASE/stories" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"content":"Morning walk by the Nile"}'; echo
req "GET $BASE/stories (as B, who follows A)"
curl -s "$BASE/stories" -H "Authorization: Bearer $TOKEN2" | cut -c1-220; echo

say "POST /notes + GET /notes"
req "POST $BASE/notes"
curl -s -X POST "$BASE/notes" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"text":"shipping today"}'; echo

say "GET /people/suggestions"
req "GET $BASE/people/suggestions"
curl -s "$BASE/people/suggestions" -H "Authorization: Bearer $TOKEN" | cut -c1-300; echo

say "POST /media (multipart upload)"
printf '\x89PNG\r\n\x1a\n' > /tmp/orbis-curl.png
python3 - <<'PY'
import base64
png = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')
open('/tmp/orbis-curl.png','wb').write(png)
PY
req "POST $BASE/media -F file=@/tmp/orbis-curl.png"
curl -s -X POST "$BASE/media" -H "Authorization: Bearer $TOKEN" -F "file=@/tmp/orbis-curl.png;type=image/png"; echo

say "GET /notifications (as A)"
req "GET $BASE/notifications"
curl -s "$BASE/notifications" -H "Authorization: Bearer $TOKEN"; echo

say "POST /friends/requests (A -> B by username)"
req "POST $BASE/friends/requests"
FR=$(curl -s -X POST "$BASE/friends/requests" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d "{\"username\":\"curl2.$STAMP\"}")
echo "$FR"
FR_ID=$(printf '%s' "$FR" | python3 -c 'import sys,json;print(json.load(sys.stdin)["request"]["id"])')

say "GET /friends/requests (as B)"
req "GET $BASE/friends/requests"
curl -s "$BASE/friends/requests" -H "Authorization: Bearer $TOKEN2"; echo

say "POST /friends/requests/:id/accept (as B)"
req "POST $BASE/friends/requests/$FR_ID/accept"
curl -s -X POST "$BASE/friends/requests/$FR_ID/accept" -H "Authorization: Bearer $TOKEN2"; echo

say "GET /friends (as A)"
req "GET $BASE/friends"
curl -s "$BASE/friends" -H "Authorization: Bearer $TOKEN"; echo

say "GET /users/search?q= (A searches for a stranger)"
REG3=$(curl -s -X POST "$BASE/auth/register" -H 'Content-Type: application/json' \
  -d "{\"email\":\"stranger.$STAMP@orbis.test\",\"password\":\"$PASS\",\"displayName\":\"Curl Stranger\"}")
req "GET $BASE/users/search?q=Curl"
curl -s "$BASE/users/search?q=Curl" -H "Authorization: Bearer $TOKEN"; echo

say "GET /feed?scope=friends (as B)"
req "GET $BASE/feed?scope=friends&limit=5"
curl -s "$BASE/feed?scope=friends&limit=5" -H "Authorization: Bearer $TOKEN2"; echo

say "DELETE /friends/:userId (A unfriends B)"
req "DELETE $BASE/friends/$UID_B"
curl -s -X DELETE "$BASE/friends/$UID_B" -H "Authorization: Bearer $TOKEN"; echo

say "PATCH /users/me/settings (postVisibility=friends)"
req "PATCH $BASE/users/me/settings"
curl -s -X PATCH "$BASE/users/me/settings" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"postVisibility":"friends","friendRequestPolicy":"everyone","messagePolicy":"everyone"}'; echo

say "GET /auth/me (settings come back with the account)"
req "GET $BASE/auth/me"
curl -s "$BASE/auth/me" -H "Authorization: Bearer $TOKEN" | python3 -c 'import sys,json; d=json.load(sys.stdin); print(json.dumps({"settings": d["settings"], "notificationPreferences": d["notificationPreferences"]}, ensure_ascii=False))'

say "POST /users/:id/block (A blocks B)"
req "POST $BASE/users/$UID_B/block"
curl -s -X POST "$BASE/users/$UID_B/block" -H "Authorization: Bearer $TOKEN"; echo

say "GET /blocks"
req "GET $BASE/blocks"
curl -s "$BASE/blocks" -H "Authorization: Bearer $TOKEN"; echo

say "blocked user cannot send a friend request (as B)"
req "POST $BASE/friends/requests"
curl -s -X POST "$BASE/friends/requests" -H "Authorization: Bearer $TOKEN2" \
  -H 'Content-Type: application/json' -d "{\"userId\":\"$UID_A\"}"; echo

say "DELETE /users/:id/block (unblock)"
req "DELETE $BASE/users/$UID_B/block"
curl -s -X DELETE "$BASE/users/$UID_B/block" -H "Authorization: Bearer $TOKEN"; echo

say "PATCH /auth/password"
req "PATCH $BASE/auth/password"
curl -s -X PATCH "$BASE/auth/password" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d "{\"currentPassword\":\"$PASS\",\"newPassword\":\"NewCurlPass456!\"}" | cut -c1-220; echo

say "POST /ai/chat (no AI_API_KEY configured)"
req "POST $BASE/ai/chat"
curl -s -X POST "$BASE/ai/chat" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d '{"message":"Hello Orbis"}'; echo

say "DELETE /posts/:id"
req "DELETE $BASE/posts/$POST_ID"
curl -s -o /dev/null -w 'HTTP %{http_code}\n' -X DELETE "$BASE/posts/$POST_ID" -H "Authorization: Bearer $TOKEN"

say "POST /auth/logout"
req "POST $BASE/auth/logout"
curl -s -X POST "$BASE/auth/logout" -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' -d "{\"refreshToken\":\"$REFRESH\"}"; echo
