# dropin

A small app for a group of friends, after Robin Sloan's
[BoopSnoop](https://www.robinsloan.com/notes/home-cooked-app/) and the
Tapstack before it. The camera is the home screen:

- **tap** for a photo, **hold** for up to 10 seconds of video;
- **tap the mic** to send videos without sound (tap again for sound; it resets
  when the app reopens), **hold the mic** for a voice note (up to a minute);
- **note** for a few lines of text, **song** for a Spotify link (it also goes
  into this year's SpotBot playlist, through [spot](https://github.com/evansjack7/spot)).
  You can say where it should start ("1:23"). If Spotify gives a 30-second
  preview clip, that plays for everyone; otherwise Spotify's player plays from
  the start time (the whole song if you're signed in to Spotify);
- **photo** to send one from your library;
- **pinch** to zoom (or tap **1×** for 2×), and the **lightning** button for
  flash. On Android the phone's own zoom and light are used; on iPhone zoom
  is a crop of the 1080p camera frame, and flash works with the front camera
  (the screen lights up), since iPhones don't give web apps the back light.
- **tap** the viewfinder to focus there (Android; iPhones keep their own
  autofocus, which web apps can't aim).

Nothing is reviewed or edited: lift your finger and it's sent, with a few
seconds to undo. Every drop goes to your **circle** (its name is at the top of the
camera; if you're in more than one, tap it to pick). The green badge counts new ones;
tap it for the stack, one drop at a time, full screen; videos loop (tap right for the next,
left to go back). Everyone can react (with any emoji: **+** opens the
phone's emoji keyboard) and comment, and everyone sees the reactions and
comments. A line at the top says what's happening: sending, sent (with Undo),
or what went wrong (with Retry).

**Drops disappear**: a day after everyone it went to has seen it (time for
comments), or after 10 days no matter what. Its photo or video is deleted too.
Someone who joins later doesn't see earlier drops.

Files are kept small at the source: photos at most 1600 px (JPEG), video
recorded at about 720p and 1.2 Mbit/s (10 s ≈ 1.5 MB), voice at 32 kbit/s.

## How it runs

A Cloudflare Worker at **dropin.unionunion.org**:
- static app in `public/` (installable; works as a home-screen app);
- `/api/*` in `src/worker.js`, checked against Cloudflare Access;
- posts, members, seen/reactions/comments and push subscriptions in one SQLite
  Durable Object (`Drops`); photos, videos and voice notes in the R2 bucket
  `dropin-media`;
- songs through the `spot` Worker (service binding to its `SpotAPI`);
- an hourly cron clears out finished drops;
- notifications: Web Push with VAPID. The push carries no data; the service
  worker asks `/api/feed` what's new and shows "Ana sent a photo".

## Set up (once)

1. **Deploy spot first** (dropin binds to it).
2. **Make the R2 bucket**: R2 → Create bucket → `dropin-media`.
3. **Connect this repo**: Workers & Pages → Create → Import a repository →
   `dropin`, production branch `main`.
4. **Cloudflare Access** (Zero Trust → Access → Applications → Add → Self-hosted):
   - Application: `dropin.unionunion.org`, whole host, login method
     **One-time PIN** (an emailed code). Policy *Allow*, include **Everyone**:
     Access is only the sign-in; dropin itself decides who gets in (the
     circles on `/admin`, plus admins). Session duration: 1 month, so phones
     don't keep asking.
   - Its **Application Audience (AUD) tag** goes in `ACCESS_AUD` in
     `wrangler.jsonc` (done).
   - A second application, so phones can fetch the icon and manifest when
     installing (they ask without your sign-in): Add → Self-hosted, domain
     `dropin.unionunion.org`, **path `pwa`**; one policy, action **Bypass**,
     include **Everyone**. It only holds the icons. The service worker and
     everything else stay behind the first application; they don't need a
     bypass.
5. **Notifications**: make a key pair once with
   ```bash
   npx web-push generate-vapid-keys
   ```
   Put the **public** key in `VAPID_PUBLIC_KEY` in `wrangler.jsonc`, and the
   **private** key in a Worker secret `VAPID_PRIVATE_KEY`.
6. **Admins**: a Worker secret `ADMIN_EMAILS` (Settings → Variables and
   Secrets → Add → type *Secret*), comma-separated, exactly as Access shows
   them. A secret keeps the emails out of the repo and isn't reset on deploy.
   Admins get **admin** in the settings sheet (tap "dropin"), which opens
   `/admin`: every live drop with who sent it, and delete for drops and
   comments; members, with remove (it takes them out of every circle, so
   they're out at once).
7. **Circles = the guest list**: on `/admin`, make a circle and add people
   by email. Only people in a circle, and admins, get in; anyone else who
   signs in sees "this email hasn't been added yet" (no camera, no drops,
   no names) and shows up under **Turned away** on `/admin`, where one tap
   adds them. Taking someone out of every circle locks them out at once.
   Before the first circle exists, people who already use dropin still get
   in (and drops go to everyone), so add everyone to a circle as soon as you
   make the first one.

## On a phone

- **iPhone**: open dropin.unionunion.org in Safari, sign in, then Share → Add
  to Home Screen. Open it from the home screen, tap **dropin** (top left) →
  Notifications → turn on. iPhones only allow notifications for apps added to
  the home screen.
- **Android**: Chrome → menu → Install app, then the same.

## Local development

```bash
npx wrangler dev -c wrangler.jsonc -c ../spot/wrangler.jsonc
```

with `.dev.vars` (gitignored) holding `DEV_NO_AUTH=1`, and `../spot/.dev.vars`
holding `DEV_FAKE_SPOTIFY=1`. With `DEV_NO_AUTH`, the header `X-Dev-User:
someone@example.com` plays a different friend.
