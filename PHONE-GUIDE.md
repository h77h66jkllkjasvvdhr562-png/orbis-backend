# Getting Orbis online from your phone

Three free accounts: **GitHub** holds the code, **Render** runs the server,
**Backblaze** keeps the data. None of them asks for a card, and nothing here
needs a terminal.

Two rungs, on purpose:

- **Rung 1 (GitHub + Render)** gets you a working link today. The site forgets
  everything each time the server restarts.
- **Rung 2 (Backblaze)** makes it remember. Do this before anyone else uses it.

Instinct does the building, the pushing and the deploying. Your part is the
signups and four copies.

## Part 1: GitHub, which holds the code

1. Open **github.com** in your phone browser and tap **Sign up**.
2. Type your email, a password and a username, then tap **Create account**.
3. Open the email GitHub sends and type the code it gives you.
4. Answer or skip the questions it asks about your experience. It does not matter.
5. Tap your picture in the top right corner, then **Settings**.
6. Scroll to the bottom of that page and tap **Developer settings**.
7. Tap **Personal access tokens**, then **Tokens (classic)**.
8. Tap **Generate new token**, then **Generate new token (classic)**.
9. Name it `orbis`, and in the list of scopes tick the box marked **repo**.
10. Scroll to the bottom, tap **Generate token**, and copy the line that starts with `ghp_`. It is shown once.
11. Send that token to Instinct when it asks. It will send you a private link to paste it into. Do not paste it into a chat.

## Part 2: Render, which runs the server

12. Open **dashboard.render.com** and tap **Sign up**.
13. Use the same email, or tap **Sign up with GitHub**. Either is fine. There is no card step.
14. Tap your name in the top right corner, then **Account Settings**.
15. Tap **API Keys**, then **Create API Key**.
16. Name it `orbis`, tap **Generate**, and copy the long line of letters and numbers it shows you.
17. Send that key to Instinct the same way, through the private link, not the chat.

## Part 3: the link, which needs nothing from you

18. Instinct creates the repository, pushes the code and creates the service. This takes about five minutes.
19. When Instinct sends you the address, open it and add **/health** to the end. You should see `"status":"ok"` and `"database":"ok"`.

The site works from here. It also forgets everything every time the server
restarts, which on a free plan is often. Part 4 is what fixes that.

## Part 4: Backblaze, which keeps the data

20. Open **backblaze.com/cloud-storage/pricing** and tap **Sign Up**.
21. Enter your email and a password, then tap the link in the email they send.
22. If it asks for a region, pick the one closest to you (for Egypt: **EU Central**).
23. In the left menu tap **B2 Cloud Storage**, then **Buckets**, then **Create a Bucket**.
24. Name it `orbis-` and then your name, like `orbis-ahmed`. Set **Files in Bucket** to **Private**, leave the rest, tap **Create Bucket**.
25. Open the bucket and copy the line starting with **Endpoint**. It looks like `s3.us-west-004.backblazeb2.com`.
26. In the left menu tap **Application Keys**, then **Add a New Application Key**.
27. Name it `orbis`, choose your bucket under **Allow access to Bucket(s)**, and tap **Create New Key**.
28. Copy the **keyID** and the **applicationKey**. The second one is shown only once.
29. Send Instinct four things through the private link: the bucket name, the Endpoint line, the keyID and the applicationKey.
30. Instinct adds them and restarts the service. From then on the data stays.

## Four things to know afterwards

- **The first visit after an hour of nobody using it takes about a minute.** Free servers sleep and wake when someone knocks. It is not broken.
- **After Part 4, the data stays.** Every write is copied to the storage box within a second.
- **Nothing costs money.** Free plan, free storage, no card. If you pass the free limits, Render pauses the site instead of charging you.
- **If any of these pages asks for a card, stop and tell Instinct.** None of the three needs one.
