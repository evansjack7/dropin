// dropin: a small "I'm thinking of you" app for a group of friends.
//
// A post (photo, 10-second video, voice note, note or song) goes to a circle:
// a group the admin sets up. Most people are in one circle; someone in
// several picks one when sending. Until the admin makes the first circle,
// everything goes to everyone. Admins can send to any circle.
// Each person sees it once, full screen, and can react or comment; everyone
// sees the reactions and comments. Once everyone it went to has seen it, it
// stays a day for comments, then it's gone. Anything 10 days old goes anyway.
//
// Cloudflare Access is the sign-in (anyone can sign in with an emailed code);
// this Worker checks the Access token itself, then lets in only people the
// admin has put in a circle, plus admins. Before any circle exists, people
// who already use dropin still get in. Everyone else gets 403 "not invited"
// and is noted, so the admin can add them.
//
// API (JSON unless noted), all under /api/:
//   GET    feed                      -> { me, members, circles, circlesOn, posts }
//   PUT    me            { name }    -> { me }
//   POST   posts         multipart: kind, text, link, file, circle  -> { post }
//   DELETE posts/<id>                (yours, or any if admin)
//   POST   posts/<id>/seen
//   POST   posts/<id>/react   { emoji }   toggles yours
//   POST   posts/<id>/comments { text }
//   GET    media/<key>               the file, with Range support
//   GET    push/key                  -> { key }  (VAPID public key)
//   Admins only (ADMIN_EMAILS):
//   GET    admin                     -> { posts, members }  every live post
//   DELETE admin/comments/<id>
//   DELETE admin/members/<email>     (also remove them in Access)
//   POST   admin/circles   { name }  -> { circle }
//   PATCH  admin/circles/<id> { name }
//   DELETE admin/circles/<id>        (sent drops keep their recipients)
//   PUT    admin/circles/<id>/members/<email>   add someone (even before they've signed in)
//   DELETE admin/circles/<id>/members/<email>
//   DELETE admin/knocks/<email>       forget someone who was turned away
//   POST   push          { subscription }
//   DELETE push          { endpoint }

import { DurableObject } from "cloudflare:workers";

const KINDS = ["photo", "video", "voice", "note", "song"];
const MIME = {
  photo: /^image\/(jpeg|png|webp)$/,
  video: /^video\/(mp4|webm|quicktime)$/,
  voice: /^audio\/(mp4|webm|ogg|mpeg|aac|x-m4a)$/,
};
const MAX_BYTES = 12 * 1024 * 1024;
const LINGER = 24 * 3600 * 1000;          // after everyone has seen it
const BACKSTOP = 10 * 24 * 3600 * 1000;   // no matter what
// Any single emoji (one grapheme with a pictograph or flag in it).
function isEmoji(s) {
  if (typeof s !== "string" || !s || s.length > 32) return false;
  const parts = [...new Intl.Segmenter("en", { granularity: "grapheme" }).segment(s)];
  return parts.length === 1 && /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s);
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    const email = await accessIdentity(request, env);
    if (!email) return json({ error: "not signed in" }, 401);
    try {
      return await api(request, env, ctx, url, email);
    } catch (e) {
      // Errors thrown inside the Durable Object lose their status on the way out.
      const msg = String(e.message || e);
      return json({ error: msg }, e.status || { gone: 404, "not yours": 403 }[msg] || 500);
    }
  },
  async scheduled(event, env, ctx) {
    const keys = await drops(env).sweep();
    if (keys.length) await env.MEDIA.delete(keys);
  },
};

const drops = (env) => env.DROPS.get(env.DROPS.idFromName("dropin"));

async function api(request, env, ctx, url, email) {
  const store = drops(env);
  const p = url.pathname.slice(5).replace(/\/+$/, "");
  const m = request.method;
  const admin = list(env.ADMIN_EMAILS).includes(email);
  if (!(await store.admit(email, admin))) return json({ error: "not invited", invited: false, email }, 403);
  await store.touch(email);

  if (p === "feed" && m === "GET") return json({ ...(await store.feed(email, admin)), admin });
  if (p === "me" && m === "PUT") {
    const b = await body(request);
    return json({ me: await store.setName(email, str(b.name, 40)) });
  }

  if (p === "posts" && m === "POST") {
    const form = await request.formData().catch(() => { throw httpError(400, "bad form"); });
    const kind = String(form.get("kind") || "");
    if (!KINDS.includes(kind)) throw httpError(400, "unknown kind");
    const text = str(form.get("text"), kind === "note" ? 1000 : 300);
    const circle = await store.sendTo(email, String(form.get("circle") || ""), admin);
    const id = newId();
    const post = { id, kind, text, media: null, mime: "", song: null };

    if (MIME[kind]) {
      const file = form.get("file");
      if (!file || typeof file === "string") throw httpError(400, "no file");
      const mime = (file.type || "").split(";")[0].toLowerCase();
      if (!MIME[kind].test(mime)) throw httpError(415, `can't take ${mime || "that file"}`);
      if (file.size > MAX_BYTES) throw httpError(413, "too big");
      post.media = `${id}.${mime.split("/")[1].replace("quicktime", "mov").replace("x-m4a", "m4a")}`;
      post.mime = mime;
      await env.MEDIA.put(post.media, file.stream(), { httpMetadata: { contentType: mime } });
    } else if (kind === "note") {
      if (!text) throw httpError(400, "empty note");
    } else if (kind === "song") {
      post.song = await song(env, String(form.get("link") || ""), email, await store.nameOf(email));
      // Optional: where to start playing, in seconds (the good part).
      const start = Math.round(Number(form.get("start")) || 0);
      if (start > 0 && start < 1800) post.song.start = start;
    }

    const saved = await store.addPost(email, post, circle);
    ctx.waitUntil(notify(env, store, saved.recipients));
    return json({ post: await store.postFor(email, id) });
  }

  let r = p.match(/^posts\/([a-z0-9]{8,40})$/);
  if (r && m === "DELETE") {
    const key = await store.removePost(r[1], email, admin);
    if (key) await env.MEDIA.delete(key);
    return json({ ok: true });
  }
  r = p.match(/^posts\/([a-z0-9]{8,40})\/(seen|react|comments)$/);
  if (r && m === "POST") {
    const [, id, what] = r;
    if (what === "seen") await store.markSeen(id, email);
    else if (what === "react") {
      const b = await body(request);
      if (!isEmoji(b.emoji)) throw httpError(400, "that's not an emoji");
      await store.react(id, email, b.emoji);
    } else {
      const b = await body(request);
      const t = str(b.text, 500);
      if (!t) throw httpError(400, "empty comment");
      await store.comment(id, email, t);
    }
    return json({ post: await store.postFor(email, id) });
  }

  r = p.match(/^media\/([a-z0-9]{8,40}\.[a-z0-9]{2,5})$/);
  if (r && m === "GET") {
    if (!(await store.canSeeMedia(r[1], email, admin))) return json({ error: "not found" }, 404);
    return media(request, env, r[1]);
  }

  if (p === "admin" || p.startsWith("admin/")) {
    if (!admin) return json({ error: "not found" }, 404);
    if (p === "admin" && m === "GET") return json({ ...(await store.adminView()), admins: list(env.ADMIN_EMAILS) });
    let a = p.match(/^admin\/comments\/(\d+)$/);
    if (a && m === "DELETE") { await store.removeComment(Number(a[1])); return json({ ok: true }); }
    if (p === "admin/circles" && m === "POST") {
      const name = str((await body(request)).name, 40);
      if (!name) throw httpError(400, "name it");
      return json({ circle: await store.addCircle(name) });
    }
    a = p.match(/^admin\/circles\/([a-z0-9]{8,40})$/);
    if (a && m === "PATCH") {
      const name = str((await body(request)).name, 40);
      if (!name) throw httpError(400, "name it");
      await store.renameCircle(a[1], name); return json({ ok: true });
    }
    if (a && m === "DELETE") { await store.removeCircle(a[1]); return json({ ok: true }); }
    a = p.match(/^admin\/circles\/([a-z0-9]{8,40})\/members\/([^/]+)$/);
    if (a && (m === "PUT" || m === "DELETE")) {
      const who = decodeURIComponent(a[2]).trim().toLowerCase();
      if (!/^[^\s@/]+@[^\s@/]+$/.test(who)) throw httpError(400, "that's not an email");
      await store.setInCircle(a[1], who, m === "PUT");
      return json({ ok: true });
    }
    a = p.match(/^admin\/knocks\/([^/]+)$/);
    if (a && m === "DELETE") { await store.forgetKnock(decodeURIComponent(a[1]).toLowerCase()); return json({ ok: true }); }
    a = p.match(/^admin\/members\/([^/]+)$/);
    if (a && m === "DELETE") {
      const who = decodeURIComponent(a[1]).toLowerCase();
      if (who === email) throw httpError(400, "that's you");
      await store.removeMember(who);
      return json({ ok: true });
    }
    return json({ error: "not found" }, 404);
  }

  if (p === "push/key" && m === "GET") return json({ key: env.VAPID_PUBLIC_KEY || "" });
  if (p === "push" && m === "POST") {
    const b = await body(request);
    const s = b.subscription;
    if (!s || !/^https:\/\//.test(s.endpoint || "")) throw httpError(400, "bad subscription");
    await store.subscribe(email, s.endpoint);
    return json({ ok: true });
  }
  if (p === "push" && m === "DELETE") {
    const b = await body(request);
    await store.unsubscribe(email, String(b.endpoint || ""));
    return json({ ok: true });
  }
  return json({ error: "not found" }, 404);
}

// A song post: into the SpotBot playlist through the spot API. If that fails
// (Spotify down, not set up yet) the post still goes out, just not added.
async function song(env, link, email, name) {
  const direct = link.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})/);
  if (env.SPOT) {
    try {
      const r = await env.SPOT.addSong({ link, poster: { id: email, name: name || email.split("@")[0] }, source: "dropin" });
      const s = r.song;
      return { track: s.track, link: s.link, title: s.title, artists: s.artists, image: s.image, preview: s.preview || "", playlist: r.playlist, added: r.added, duplicate: r.duplicate };
    } catch (e) {
      if (!direct && !/spotify\.link/.test(link)) throw httpError(400, "no Spotify song link in that");
      if (!direct) throw httpError(502, "couldn't read that Spotify link");
      return { track: direct[1], link: `https://open.spotify.com/track/${direct[1]}`, title: "", artists: [], image: "", playlist: "", added: false, error: String(e.message || e).slice(0, 120) };
    }
  }
  if (!direct) throw httpError(400, "no Spotify song link in that");
  return { track: direct[1], link: `https://open.spotify.com/track/${direct[1]}`, title: "", artists: [], image: "", playlist: "", added: false };
}

// Media straight from R2; Safari needs Range answers to play video.
async function media(request, env, key) {
  const range = request.headers.get("range");
  let opts = {};
  const m = range && range.match(/^bytes=(\d*)-(\d*)$/);
  if (m) {
    if (m[1] === "") opts = { range: { suffix: Number(m[2]) } };
    else opts = { range: m[2] === "" ? { offset: Number(m[1]) } : { offset: Number(m[1]), length: Number(m[2]) - Number(m[1]) + 1 } };
  }
  const obj = await env.MEDIA.get(key, opts);
  if (!obj) return json({ error: "gone" }, 404);
  const h = new Headers({
    "content-type": obj.httpMetadata?.contentType || "application/octet-stream",
    "accept-ranges": "bytes", "cache-control": "private, max-age=864000, immutable", etag: obj.httpEtag,
  });
  if (m && obj.range) {
    const start = obj.range.offset ?? (obj.size - obj.range.suffix);
    const len = obj.range.length ?? (obj.size - start);
    h.set("content-range", `bytes ${start}-${start + len - 1}/${obj.size}`);
    h.set("content-length", String(len));
    return new Response(obj.body, { status: 206, headers: h });
  }
  h.set("content-length", String(obj.size));
  return new Response(obj.body, { headers: h });
}

// ---------- the store ----------

export class Drops extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS members (email TEXT PRIMARY KEY, name TEXT, joined INTEGER, last INTEGER)");
    sql.exec(`CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, author TEXT NOT NULL, kind TEXT NOT NULL, text TEXT,
      media TEXT, mime TEXT, song TEXT, audience TEXT NOT NULL DEFAULT 'everyone', recipients TEXT NOT NULL,
      created INTEGER NOT NULL, expires INTEGER)`);
    sql.exec("CREATE TABLE IF NOT EXISTS seen (post TEXT, email TEXT, at INTEGER, PRIMARY KEY (post, email))");
    sql.exec("CREATE TABLE IF NOT EXISTS reactions (post TEXT, email TEXT, emoji TEXT, at INTEGER, PRIMARY KEY (post, email, emoji))");
    sql.exec("CREATE TABLE IF NOT EXISTS comments (id INTEGER PRIMARY KEY AUTOINCREMENT, post TEXT, email TEXT, text TEXT, at INTEGER)");
    sql.exec("CREATE TABLE IF NOT EXISTS subs (endpoint TEXT PRIMARY KEY, email TEXT, at INTEGER)");
    sql.exec("CREATE TABLE IF NOT EXISTS circles (id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER)");
    sql.exec("CREATE TABLE IF NOT EXISTS circle_members (circle TEXT, email TEXT, PRIMARY KEY (circle, email))");
    sql.exec("CREATE TABLE IF NOT EXISTS knocks (email TEXT PRIMARY KEY, first INTEGER, last INTEGER, tries INTEGER)");
  }
  rows(q, ...a) { return this.ctx.storage.sql.exec(q, ...a).toArray(); }
  row(q, ...a) { return this.rows(q, ...a)[0] || null; }
  run(q, ...a) { this.ctx.storage.sql.exec(q, ...a); }

  touch(email) {
    const now = Date.now();
    this.run("INSERT INTO members (email, name, joined, last) VALUES (?, '', ?, ?) ON CONFLICT(email) DO UPDATE SET last = excluded.last", email, now, now);
  }
  nameOf(email) { return this.row("SELECT name FROM members WHERE email = ?", email)?.name || ""; }
  setName(email, name) {
    this.run("UPDATE members SET name = ? WHERE email = ?", name, email);
    return { email, name };
  }
  names() {
    const map = {};
    for (const r of this.rows("SELECT email, name FROM members")) map[r.email] = r.name || r.email.split("@")[0];
    return map;
  }

  // ----- who gets in -----
  // Admins always; otherwise anyone in a circle. Before the first circle
  // exists, people already in members (they got in under the old email
  // list) keep getting in, so making circles is what closes the door.
  admit(email, admin) {
    if (admin) return true;
    const ok = this.circlesOn()
      ? !!this.row("SELECT 1 AS x FROM circle_members WHERE email = ?", email)
      : !!this.row("SELECT 1 AS x FROM members WHERE email = ?", email);
    if (ok) { this.run("DELETE FROM knocks WHERE email = ?", email); return true; }
    const now = Date.now();
    this.run("DELETE FROM knocks WHERE last < ?", now - 30 * 24 * 3600 * 1000);   // a month
    this.run("INSERT INTO knocks (email, first, last, tries) VALUES (?, ?, ?, 1) ON CONFLICT(email) DO UPDATE SET last = excluded.last, tries = tries + 1", email, now, now);
    return false;
  }
  forgetKnock(email) { this.run("DELETE FROM knocks WHERE email = ?", email); }

  // ----- circles -----
  circlesOn() { return !!this.row("SELECT 1 AS x FROM circles LIMIT 1"); }
  circleRows() { return this.rows("SELECT id, name FROM circles ORDER BY name COLLATE NOCASE"); }
  circleEmails(id) { return this.rows("SELECT email FROM circle_members WHERE circle = ?", id).map((r) => r.email); }
  // Circles someone can send to: their own, or every circle for an admin.
  sendable(email, admin) {
    return this.circleRows().filter((c) => admin || this.circleEmails(c.id).includes(email))
      .map((c) => ({ ...c, mine: this.circleEmails(c.id).includes(email) }));
  }
  // Which circle a new post goes to ("" = everyone, before circles exist).
  sendTo(email, wanted, admin) {
    if (!this.circlesOn()) return "";
    const ok = this.sendable(email, admin);
    if (!ok.length) throw httpError(403, "you're not in a circle yet; ask whoever runs dropin to add you");
    if (!wanted) { if (ok.length === 1) return ok[0].id; throw httpError(400, "pick a circle"); }
    if (!ok.some((c) => c.id === wanted)) throw httpError(403, "you can't send to that circle");
    return wanted;
  }
  addCircle(name) {
    const id = newId();
    this.run("INSERT INTO circles (id, name, created) VALUES (?, ?, ?)", id, name, Date.now());
    return { id, name };
  }
  renameCircle(id, name) { this.run("UPDATE circles SET name = ? WHERE id = ?", name, id); }
  removeCircle(id) {
    this.run("DELETE FROM circles WHERE id = ?", id);
    this.run("DELETE FROM circle_members WHERE circle = ?", id);
  }
  setInCircle(id, email, on) {
    if (!this.row("SELECT 1 AS x FROM circles WHERE id = ?", id)) throw httpError(404, "no such circle");
    if (on) this.run("INSERT OR IGNORE INTO circle_members (circle, email) VALUES (?, ?)", id, email);
    else this.run("DELETE FROM circle_members WHERE circle = ? AND email = ?", id, email);
  }

  addPost(author, post, circle = "") {
    // Recipients are fixed when sent. People added to a circle before they
    // first sign in get drops from then on (nothing waits on them before).
    const everyone = this.rows("SELECT email FROM members WHERE email != ?", author).map((r) => r.email);
    const recipients = circle ? everyone.filter((e) => this.circleEmails(circle).includes(e)) : everyone;
    const now = Date.now();
    this.run(`INSERT INTO posts (id, author, kind, text, media, mime, song, audience, recipients, created, expires) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      post.id, author, post.kind, post.text, post.media, post.mime, post.song ? JSON.stringify(post.song) : null,
      circle || "everyone", JSON.stringify(recipients), now, recipients.length ? null : now + LINGER);
    return { recipients };
  }

  visible(email) {
    const now = Date.now();
    return this.rows("SELECT * FROM posts WHERE (expires IS NULL OR expires > ?) AND created > ? ORDER BY created ASC", now, now - BACKSTOP)
      .filter((p) => p.author === email || JSON.parse(p.recipients).includes(email));
  }

  shape(p, email, names, circles = {}) {
    const recipients = JSON.parse(p.recipients);
    const seen = this.rows("SELECT email FROM seen WHERE post = ?", p.id).map((r) => r.email);
    const reactions = {};
    for (const r of this.rows("SELECT emoji, email FROM reactions WHERE post = ? ORDER BY at", p.id)) {
      (reactions[r.emoji] ||= []).push({ name: names[r.email] || r.email, mine: r.email === email });
    }
    return {
      id: p.id, kind: p.kind, text: p.text || "", mime: p.mime || "",
      media: p.media ? `/api/media/${p.media}` : null, song: p.song ? JSON.parse(p.song) : null,
      by: { name: names[p.author] || p.author, mine: p.author === email }, created: p.created, expires: p.expires,
      circle: p.audience === "everyone" ? "" : (circles[p.audience] || "a circle that's gone"),
      unseen: p.author !== email && !seen.includes(email),
      seenBy: seen.map((e) => names[e] || e), waitingOn: recipients.filter((e) => !seen.includes(e)).map((e) => names[e] || e),
      reactions,
      comments: this.rows("SELECT id, email, text, at FROM comments WHERE post = ? ORDER BY at", p.id)
        .map((c) => ({ id: c.id, name: names[c.email] || c.email, mine: c.email === email, text: c.text, at: c.at })),
    };
  }

  circleNames() { return Object.fromEntries(this.circleRows().map((c) => [c.id, c.name])); }
  feed(email, admin = false) {
    const names = this.names(), on = this.circlesOn(), cn = this.circleNames();
    const circles = on ? this.sendable(email, admin).map((c) => ({ id: c.id, name: c.name, mine: c.mine,
      members: this.circleEmails(c.id).filter((e) => e in names).map((e) => names[e]).sort() })) : [];
    return {
      me: { email, name: this.nameOf(email) },
      members: Object.values(names).sort(),
      circlesOn: on, circles,
      posts: this.visible(email).map((p) => this.shape(p, email, names, cn)),
    };
  }
  postFor(email, id) {
    const p = this.visible(email).find((x) => x.id === id);
    if (!p) throw httpError(404, "gone");
    return this.shape(p, email, this.names(), this.circleNames());
  }
  canSeeMedia(key, email, admin = false) {
    if (admin) return !!this.row("SELECT 1 AS x FROM posts WHERE media = ?", key);
    return this.visible(email).some((p) => p.media === key);
  }

  // ----- moderation -----
  adminView() {
    const names = this.names();
    const now = Date.now();
    const posts = this.rows("SELECT * FROM posts WHERE (expires IS NULL OR expires > ?) AND created > ? ORDER BY created DESC", now, now - BACKSTOP)
      .map((p) => ({ ...this.shape(p, "", names, this.circleNames()), author: p.author }));
    const members = this.rows("SELECT email, name, joined, last FROM members ORDER BY last DESC")
      .map((r) => ({ email: r.email, name: r.name || "", joined: r.joined, last: r.last }));
    const circles = this.circleRows().map((c) => ({ ...c,
      members: this.circleEmails(c.id).sort().map((e) => ({ email: e, name: names[e] || "", joined: e in names })) }));
    const knocks = this.rows("SELECT email, first, last, tries FROM knocks ORDER BY last DESC LIMIT 50");
    return { posts, members, circles, knocks };
  }
  removeComment(id) { this.run("DELETE FROM comments WHERE id = ?", id); }
  // Out of the group: their drops stay until they expire; nothing waits on them.
  removeMember(email) {
    this.run("DELETE FROM members WHERE email = ?", email);
    this.run("DELETE FROM subs WHERE email = ?", email);
    this.run("DELETE FROM circle_members WHERE email = ?", email);
    for (const p of this.rows("SELECT * FROM posts WHERE expires IS NULL")) {
      const rec = JSON.parse(p.recipients);
      if (!rec.includes(email)) continue;
      const left = rec.filter((e) => e !== email);
      this.run("UPDATE posts SET recipients = ? WHERE id = ?", JSON.stringify(left), p.id);
      const seen = new Set(this.rows("SELECT email FROM seen WHERE post = ?", p.id).map((r) => r.email));
      if (left.every((e) => seen.has(e))) this.run("UPDATE posts SET expires = ? WHERE id = ?", Date.now() + LINGER, p.id);
    }
  }

  markSeen(id, email) {
    const p = this.visible(email).find((x) => x.id === id);
    if (!p) throw httpError(404, "gone");
    if (p.author === email) return;
    this.run("INSERT OR IGNORE INTO seen (post, email, at) VALUES (?, ?, ?)", id, email, Date.now());
    const seen = new Set(this.rows("SELECT email FROM seen WHERE post = ?", id).map((r) => r.email));
    if (p.expires == null && JSON.parse(p.recipients).every((e) => seen.has(e))) {
      this.run("UPDATE posts SET expires = ? WHERE id = ?", Date.now() + LINGER, id);
    }
  }
  react(id, email, emoji) {
    if (!this.visible(email).some((x) => x.id === id)) throw httpError(404, "gone");
    const had = this.row("SELECT 1 AS x FROM reactions WHERE post = ? AND email = ? AND emoji = ?", id, email, emoji);
    if (had) this.run("DELETE FROM reactions WHERE post = ? AND email = ? AND emoji = ?", id, email, emoji);
    else this.run("INSERT INTO reactions (post, email, emoji, at) VALUES (?, ?, ?, ?)", id, email, emoji, Date.now());
  }
  comment(id, email, text) {
    if (!this.visible(email).some((x) => x.id === id)) throw httpError(404, "gone");
    this.run("INSERT INTO comments (post, email, text, at) VALUES (?, ?, ?, ?)", id, email, text, Date.now());
  }
  removePost(id, email, admin) {
    const p = this.row("SELECT * FROM posts WHERE id = ?", id);
    if (!p) return null;
    if (p.author !== email && !admin) throw httpError(403, "not yours");
    this.drop([p]);
    return p.media;
  }

  // Hourly: posts everyone has seen (a day ago) and anything 10 days old.
  sweep() {
    const now = Date.now();
    const old = this.rows("SELECT * FROM posts WHERE (expires IS NOT NULL AND expires <= ?) OR created <= ?", now, now - BACKSTOP);
    this.drop(old);
    return old.map((p) => p.media).filter(Boolean);
  }
  drop(posts) {
    for (const p of posts) {
      for (const t of ["seen", "reactions", "comments"]) this.run(`DELETE FROM ${t} WHERE post = ?`, p.id);
      this.run("DELETE FROM posts WHERE id = ?", p.id);
    }
  }

  subscribe(email, endpoint) {
    this.run("INSERT INTO subs (endpoint, email, at) VALUES (?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET email = excluded.email, at = excluded.at", endpoint, email, Date.now());
  }
  unsubscribe(email, endpoint) { this.run("DELETE FROM subs WHERE endpoint = ? AND email = ?", endpoint, email); }
  subsFor(emails) {
    const set = new Set(emails);
    return this.rows("SELECT endpoint, email FROM subs").filter((s) => set.has(s.email)).map((s) => s.endpoint);
  }
  dropSub(endpoint) { this.run("DELETE FROM subs WHERE endpoint = ?", endpoint); }
}

// ---------- web push ----------
// No payload: the push just wakes the service worker, which asks /api/feed
// what's new and shows the notification. That skips payload encryption; only
// the VAPID signature is needed.

async function notify(env, store, recipients) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !recipients.length) return;
  const endpoints = await store.subsFor(recipients);
  await Promise.all(endpoints.map(async (endpoint) => {
    try {
      const aud = new URL(endpoint).origin;
      const r = await fetch(endpoint, {
        method: "POST",
        headers: { authorization: `vapid t=${await vapidJWT(env, aud)}, k=${env.VAPID_PUBLIC_KEY}`, ttl: "86400", urgency: "normal", "content-length": "0" },
      });
      if (r.status === 404 || r.status === 410) await store.dropSub(endpoint);
    } catch { /* one bad endpoint shouldn't stop the rest */ }
  }));
}

let vapidKey = null;
async function vapidJWT(env, aud) {
  if (!vapidKey) {
    const pub = b64bytes(env.VAPID_PUBLIC_KEY);
    vapidKey = await crypto.subtle.importKey("jwk", {
      kty: "EC", crv: "P-256", d: env.VAPID_PRIVATE_KEY.trim(),
      x: b64url(pub.slice(1, 33)), y: b64url(pub.slice(33, 65)),
    }, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  }
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const head = enc({ typ: "JWT", alg: "ES256" });
  const claims = enc({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT || "mailto:dropin@unionunion.org" });
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, vapidKey, new TextEncoder().encode(`${head}.${claims}`));
  return `${head}.${claims}.${b64url(new Uint8Array(sig))}`;
}

// ---------- Cloudflare Access token check ----------

let certs = { at: 0, team: "", keys: [] };

async function accessIdentity(request, env) {
  if (env.DEV_NO_AUTH === "1") {
    // Local testing only (.dev.vars). X-Dev-User plays a different friend.
    const who = request.headers.get("x-dev-user") || new URL(request.url).searchParams.get("as");
    return who && /^[a-z0-9.+-]+@[a-z0-9.-]+$/i.test(who) ? who.toLowerCase() : "dev@localhost";
  }
  const team = String(env.ACCESS_TEAM_DOMAIN || "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const aud = env.ACCESS_AUD;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!team || !aud || !token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header, payload;
  try {
    header = JSON.parse(new TextDecoder().decode(b64bytes(parts[0])));
    payload = JSON.parse(new TextDecoder().decode(b64bytes(parts[1])));
  } catch { return null; }
  if (header.alg !== "RS256") return null;
  const jwk = (await accessKeys(team)).find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64bytes(parts[2]), new TextEncoder().encode(parts[0] + "." + parts[1]));
  if (!ok) return null;
  if (!payload.exp || payload.exp < Date.now() / 1000) return null;
  const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!auds.includes(aud)) return null;
  if (payload.iss && payload.iss !== `https://${team}`) return null;
  return payload.email ? String(payload.email).toLowerCase() : null;
}
async function accessKeys(team) {
  if (certs.team === team && Date.now() - certs.at < 3600_000) return certs.keys;
  const res = await fetch(`https://${team}/cdn-cgi/access/certs`);
  if (!res.ok) return certs.team === team ? certs.keys : [];
  const { keys = [] } = await res.json();
  certs = { at: Date.now(), team, keys };
  return keys;
}

// ---------- small helpers ----------

function b64bytes(s) {
  const bin = atob(String(s).replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(String(s).length / 4) * 4, "="));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function b64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const newId = () => Date.now().toString(36) + [...crypto.getRandomValues(new Uint8Array(6))].map((b) => b.toString(36).padStart(2, "0")).join("");
const list = (s) => String(s || "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
const str = (v, n) => (typeof v === "string" ? v.trim().slice(0, n) : "");
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
async function body(request) { try { return await request.json(); } catch { throw httpError(400, "bad json"); } }
function httpError(status, message) { const e = new Error(message); e.status = status; return e; }
