# dropin — notes for Claude

Serves **dropin.unionunion.org**: a BoopSnoop-style app for a group of
friends. Hub: the `unionunion` repo (`REGISTRY.md`, `CONVENTIONS.md`).
Read README.md for what it does and how it's set up.

## Rules

- **Ruthlessly simple.** One gesture to send, no editing or review, no
  threads, no profiles, no contact lists. Say no to features that add a
  screen; the camera is the home screen.
- **Who gets in.** Access (one-time PIN, policy Everyone) only signs people
  in; `admit()` in the store decides: admins, anyone in a circle, or (only
  while no circle exists) anyone already in `members`. Everyone else gets
  403 `{ invited: false }` on every `/api` route and a `knocks` row (pruned
  after a month) that `/admin` lists. The app shows the "not added yet"
  screen and never starts the camera. Keep the check before `touch()`, or a
  turned-away person becomes a member.
- **Circles.** The admin makes circles on `/admin` (`circles`,
  `circle_members`; members are by email and can be added before they first
  sign in). A post's `audience` is its circle id, or "everyone" for posts
  made before any circle existed; `recipients` is the circle's signed-in
  members other than the author, fixed at posting. Until the first circle
  exists, everything goes to everyone. People send only to their own
  circles (the worker checks `sendTo`); admins can send to any. Most people
  are in one circle, so the camera just shows its name; picking is only for
  people in several. Don't add per-post recipient picking.
- **No waiting.** `warm()` in `app.js` starts loading every waiting drop as
  soon as the feed arrives (photos and videos as ready elements, at most 15;
  voice, song covers and previews into the HTTP cache), and the next three
  while flipping. Media is served `immutable`, so cached copies are reused.
- **Drops disappear.** Once every recipient has seen a post, `expires` is set
  to a day later; the hourly cron (`sweep`) deletes it, its reactions,
  comments and its R2 file. Anything older than 10 days goes regardless. Don't
  add an archive without the owner asking.
- **Access is the login.** Cloudflare Access covers the whole host (except
  `/pwa/`, icons only); `src/worker.js` verifies the Access token itself before
  any data. Never weaken `accessIdentity()`. `DEV_NO_AUTH` (and the
  `X-Dev-User` header it enables) is only for a local `.dev.vars`.
- **Small files at the source**: photos ≤ 1600 px JPEG, video ~720p at
  1.2 Mbit/s and 10 s max, voice 32 kbit/s, uploads ≤ 12 MB. Keep it that way
  rather than adding server-side transcoding.
- **Camera stills**: `bestStill()` uses `ImageCapture.takePhoto()` where the
  browser has it (Android; the camera's own still pipeline), else the
  sharpest of four video frames (iPhone). `keepFocused()` asks for continuous
  focus, exposure and white balance where allowed. Dark camera shots get a
  gentle shadow lift (`liftIfDark`); photos picked from the library never do.
- **Songs go through spot** (service binding `SPOT` → `SpotAPI`). If spot
  fails, the post still goes out without being added to the playlist.
- **Push** is VAPID with no payload: the service worker fetches `/api/feed`
  to write the notification. `VAPID_PRIVATE_KEY` is a secret, never in the
  repo. iPhones need the app on the home screen for push.
- Look: camera and stack are black glass; sheets are unionunion paper and ink
  (tokens copied into app.css so it works offline). The badge is a calm green.
- Reactions are any single emoji (checked server-side with `isEmoji`).
- Moderation is `/admin` (`public/admin.*`), only for `ADMIN_EMAILS`; the API
  answers 404 to everyone else. It's the one extra screen, and it's not in the
  app's own flow.
- Bump `CACHE` in `public/sw.js` when the shell files change.
- Durable Object class renames or deletions need a new `migrations` entry in
  `wrangler.jsonc`, or stored data is lost.
