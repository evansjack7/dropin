// dropin: the camera is the home screen. Tap for a photo, hold for up to 10 s
// of video, hold the mic for a voice note; note and song are one tap away.
// Nothing is reviewed or edited: lift your finger and it's sent (with a
// moment to undo). The green badge opens the stack of new drops.

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const VIDEO_MAX = 10_000, VOICE_MAX = 60_000, HOLD = 280;
const PHOTO_SIDE = 1600, PHOTO_Q = 0.82;
const VIDEO_BPS = 1_200_000, AUDIO_BPS = 64_000, VOICE_BPS = 32_000;
const EMOJI = ["❤️", "😂", "😮", "😢", "🔥", "👏"];

let feed = { me: {}, members: [], posts: [], admin: false };
let stream = null, facing = "environment";

// ---------- api ----------

async function api(path, opts = {}) {
  const r = await fetch(`/api/${path}`, { credentials: "same-origin", ...opts });
  if (r.status === 401) { location.reload(); throw new Error("signed out"); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `error ${r.status}`);
  return data;
}
const postJSON = (path, body, method = "POST") => api(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function refresh() {
  try { feed = await api("feed"); } catch { return; }
  const n = feed.posts.filter((p) => p.unseen).length;
  $("#badgeN").textContent = n;
  $("#badge").classList.toggle("has", n > 0);
  $("#badge").setAttribute("aria-label", n ? `${n} new drop${n === 1 ? "" : "s"}` : "Recent drops");
  if ("setAppBadge" in navigator) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

// ---------- camera ----------

async function startCamera() {
  stopCamera();
  const video = { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30, max: 30 } };
  try { stream = await navigator.mediaDevices.getUserMedia({ video, audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch {
    try { stream = await navigator.mediaDevices.getUserMedia({ video }); }
    catch { $("#camOff").hidden = false; return; }
  }
  $("#camOff").hidden = true;
  const v = $("#viewfinder");
  v.srcObject = stream;
  v.classList.toggle("mirror", facing === "user");
  v.play().catch(() => {});
}
function stopCamera() { stream?.getTracks().forEach((t) => t.stop()); stream = null; }

function pickType(list) { return list.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || ""; }

// Shutter: tap = photo, hold = video (up to 10 s).
const shutter = $("#shutter");
let holdTimer = null, recorder = null;
shutter.addEventListener("pointerdown", (e) => {
  if (!stream) return startCamera();
  shutter.setPointerCapture(e.pointerId);
  holdTimer = setTimeout(startVideo, HOLD);
});
const release = () => {
  if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; if (!recorder) takePhoto(); }
  if (recorder?.state === "recording") recorder.stop();
};
shutter.addEventListener("pointerup", release);
shutter.addEventListener("pointercancel", release);
shutter.addEventListener("contextmenu", (e) => e.preventDefault());

async function takePhoto() {
  const v = $("#viewfinder");
  if (!v.videoWidth) return;
  const flash = document.createElement("div"); flash.className = "flash"; $("#cam").append(flash); setTimeout(() => flash.remove(), 400);
  const blob = await toJpeg(v, v.videoWidth, v.videoHeight, facing === "user");
  send("photo", blob);
}

async function toJpeg(src, w, h, mirror = false) {
  const s = Math.min(1, PHOTO_SIDE / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * s); c.height = Math.round(h * s);
  const g = c.getContext("2d");
  if (mirror) { g.translate(c.width, 0); g.scale(-1, 1); }
  g.drawImage(src, 0, 0, c.width, c.height);
  return new Promise((res) => c.toBlob(res, "image/jpeg", PHOTO_Q));
}

function startVideo() {
  holdTimer = null;
  const type = pickType(["video/mp4;codecs=avc1,mp4a", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]);
  try { recorder = new MediaRecorder(stream, { mimeType: type || undefined, videoBitsPerSecond: VIDEO_BPS, audioBitsPerSecond: AUDIO_BPS }); }
  catch { recorder = null; toast("This browser can't record video."); return; }
  record(recorder, VIDEO_MAX, shutter, (blob) => send("video", blob));
}

// Voice: hold the mic.
const voiceBtn = $("#voiceBtn");
let voiceRec = null, voiceAt = 0;
voiceBtn.addEventListener("pointerdown", async (e) => {
  voiceBtn.setPointerCapture(e.pointerId);
  voiceAt = Date.now();
  let audio = stream?.getAudioTracks()[0];
  if (!audio) {
    try { audio = (await navigator.mediaDevices.getUserMedia({ audio: true })).getAudioTracks()[0]; }
    catch { toast("The microphone is off."); return; }
  }
  const type = pickType(["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"]);
  voiceRec = new MediaRecorder(new MediaStream([audio]), { mimeType: type || undefined, audioBitsPerSecond: VOICE_BPS });
  record(voiceRec, VOICE_MAX, voiceBtn, (blob) => {
    if (Date.now() - voiceAt < 700) return toast("Hold the mic to talk.");
    send("voice", blob);
  });
});
const voiceUp = () => { if (voiceRec?.state === "recording") voiceRec.stop(); };
voiceBtn.addEventListener("pointerup", voiceUp);
voiceBtn.addEventListener("pointercancel", voiceUp);
voiceBtn.addEventListener("contextmenu", (e) => e.preventDefault());

function record(rec, max, button, done) {
  const chunks = [];
  const started = Date.now();
  const time = $("#recTime");
  const prog = $(".prog", shutter);
  button.classList.add(button === shutter ? "rec" : "on");
  time.hidden = false;
  const tick = setInterval(() => {
    const ms = Date.now() - started;
    time.textContent = `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s`;
    if (button === shutter) prog.style.strokeDashoffset = String(289 * (1 - Math.min(1, ms / max)));
  }, 100);
  const stopAt = setTimeout(() => rec.state === "recording" && rec.stop(), max);
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
    clearInterval(tick); clearTimeout(stopAt);
    button.classList.remove("rec", "on");
    time.hidden = true;
    prog.style.strokeDashoffset = "289";
    if (rec === recorder) recorder = null;
    const type = (rec.mimeType || chunks[0]?.type || "").split(";")[0];
    if (chunks.length) done(new Blob(chunks, { type }));
  };
  rec.start(250);
}

$("#flipBtn").addEventListener("click", () => { facing = facing === "user" ? "environment" : "user"; startCamera(); });
$("#camStart").addEventListener("click", startCamera);

$("#pickPhoto").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  try {
    const bmp = await createImageBitmap(f, { imageOrientation: "from-image" });
    send("photo", await toJpeg(bmp, bmp.width, bmp.height));
  } catch { toast("Couldn't read that picture."); }
});

// ---------- sending ----------

async function send(kind, blob, fields = {}) {
  const fd = new FormData();
  fd.set("kind", kind);
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  if (blob) fd.set("file", blob, `drop.${(blob.type.split("/")[1] || "bin").replace("quicktime", "mov")}`);
  toast("sending…");
  try {
    const { post } = await api("posts", { method: "POST", body: fd });
    const extra = post.song?.added ? " · added to the playlist" : post.song?.duplicate ? " · already in the playlist" : "";
    toast(`sent${extra}`, { label: "undo", run: async () => { await api(`posts/${post.id}`, { method: "DELETE" }).catch(() => {}); toast("taken back"); refresh(); } }, 6000);
    refresh();
    return post;
  } catch (e) {
    toast(`didn't send: ${e.message}`, { label: "retry", run: () => send(kind, blob, fields) }, 10000);
    throw e;
  }
}

let toastTimer = null;
function toast(text, action = null, ms = 2500) {
  const t = $("#toast");
  t.innerHTML = `<span>${esc(text)}</span>`;
  if (action) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = action.label;
    b.onclick = () => { t.classList.remove("show"); action.run(); };
    t.append(b);
  }
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), ms);
}

// ---------- sheets ----------

function sheet(html, onOpen) {
  const s = $("#sheet");
  s.innerHTML = html;
  s.hidden = false; $("#scrim").hidden = false;
  onOpen?.(s);
  return s;
}
function closeSheet() { $("#sheet").hidden = true; $("#scrim").hidden = true; $("#sheet").innerHTML = ""; }
$("#scrim").addEventListener("click", closeSheet);

$("#noteBtn").addEventListener("click", () => sheet(`
  <h2>A note</h2>
  <textarea maxlength="1000" placeholder="thinking of you…" aria-label="Note"></textarea>
  <div class="btns"><button type="button" class="primary" data-go>send</button><button type="button" data-x>cancel</button></div>`, (s) => {
  const ta = $("textarea", s); ta.focus();
  $("[data-x]", s).onclick = closeSheet;
  $("[data-go]", s).onclick = () => { const text = ta.value.trim(); if (!text) return; closeSheet(); send("note", null, { text }); };
}));

$("#songBtn").addEventListener("click", () => sheet(`
  <h2>A song</h2>
  <p>Paste a Spotify link. It goes to everyone and into this year's SpotBot playlist.</p>
  <input type="url" inputmode="url" placeholder="https://open.spotify.com/track/…" aria-label="Spotify link">
  <div class="btns"><button type="button" class="primary" data-go>send</button><button type="button" data-paste>paste</button><button type="button" data-x>cancel</button></div>`, (s) => {
  const inp = $("input", s); inp.focus();
  $("[data-x]", s).onclick = closeSheet;
  const paste = $("[data-paste]", s);
  if (!navigator.clipboard?.readText) paste.remove();
  else paste.onclick = async () => { try { inp.value = (await navigator.clipboard.readText()).trim(); } catch { /* blocked */ } };
  $("[data-go]", s).onclick = () => {
    const link = inp.value.trim();
    if (!/spotify\.(com|link)|spotify:track:/.test(link)) { inp.focus(); return; }
    closeSheet(); send("song", null, { link });
  };
}));

function nameSheet(first = false) {
  sheet(`
    <h2>${first ? "Welcome to dropin" : "Your name"}</h2>
    <p>${first ? "What should your friends see next to your drops?" : "Shown next to your drops and comments."}</p>
    <input type="text" maxlength="40" value="${esc(feed.me.name || "")}" aria-label="Your name" autocomplete="nickname">
    <div class="btns"><button type="button" class="primary" data-go>save</button></div>`, (s) => {
    const inp = $("input", s); inp.focus();
    const go = async () => { const name = inp.value.trim(); if (!name) return; await postJSON("me", { name }, "PUT"); closeSheet(); refresh(); };
    $("[data-go]", s).onclick = go;
    inp.onkeydown = (e) => e.key === "Enter" && go();
  });
}

$(".mark").addEventListener("click", settings);
async function settings() {
  const pushOn = await pushState();
  sheet(`
    <h2>dropin</h2>
    <div class="rows">
      <div><span>Your name: <b>${esc(feed.me.name || "")}</b></span><button type="button" data-name>change</button></div>
      <div><span>Notifications</span>${pushOn === "unsupported" ? `<span class="msg">add dropin to your home screen first</span>` : `<button type="button" data-push>${pushOn ? "turn off" : "turn on"}</button>`}</div>
      <div><span>Here: ${feed.members.map(esc).join(", ")}</span></div>
      <div><span>Drops go to everyone and disappear a day after everyone has seen them, or after 10 days.</span></div>
      <div><span></span><a href="/cdn-cgi/access/logout">sign out</a></div>
    </div>`, (s) => {
    $("[data-name]", s).onclick = () => nameSheet();
    const pb = $("[data-push]", s);
    if (pb) pb.onclick = async () => { pb.disabled = true; try { pushOn ? await pushOff() : await pushOnNow(); } catch (e) { toast(e.message); } closeSheet(); };
  });
}

// ---------- the stack ----------

let queue = [], at = 0, browsing = false, current = null;

$("#badge").addEventListener("click", () => openStack());
$("#closeStack").addEventListener("click", closeStack);

function openStack(single = null) {
  browsing = !!single;
  queue = single ? [single] : feed.posts.filter((p) => p.unseen);
  at = 0;
  $("#stack").hidden = false;
  show();
}
function closeStack() {
  stopPlaying();
  $("#stack").hidden = true;
  refresh();
}

function show() {
  stopPlaying();
  const stage = $("#stage");
  stage.innerHTML = "";
  if (at >= queue.length) return showDone();
  const p = current = queue[at];
  $("#talk").hidden = false;
  $("#who").innerHTML = `${esc(p.by.mine ? "you" : p.by.name)}<small>${ago(p.created)}</small>`;
  $("#count").textContent = browsing ? "" : `${at + 1} / ${queue.length}`;

  if (p.kind === "photo") stage.innerHTML = `<img src="${esc(p.media)}" alt="">`;
  else if (p.kind === "video") {
    const v = document.createElement("video");
    Object.assign(v, { src: p.media, playsInline: true, autoplay: true, controls: false, preload: "auto" });
    v.setAttribute("playsinline", "");
    stage.append(v);
    v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
  } else if (p.kind === "voice") stage.append(voiceCard(p));
  else if (p.kind === "note") stage.innerHTML = `<div class="note-card">${esc(p.text)}</div>`;
  else if (p.kind === "song") stage.append(songCard(p));
  if (p.text && p.kind !== "note") stage.insertAdjacentHTML("beforeend", `<div class="caption">${esc(p.text)}</div>`);
  stage.insertAdjacentHTML("beforeend", `<button class="tapzone prev" aria-label="Previous"></button><button class="tapzone next" aria-label="Next"></button>`);
  $(".tapzone.prev", stage).onclick = () => { if (at > 0) { at--; show(); } };
  $(".tapzone.next", stage).onclick = () => { at++; show(); };
  talk(p);
  if (p.unseen) postJSON(`posts/${p.id}/seen`, {}).then(({ post }) => { p.unseen = false; Object.assign(p, post); }).catch(() => {});
}

function talk(p) {
  const r = $("#reacts");
  r.innerHTML = EMOJI.map((e) => {
    const who = p.reactions[e] || [];
    return `<button type="button" data-e="${e}" class="${who.some((x) => x.mine) ? "mine" : ""}" title="${esc(who.map((x) => x.name).join(", "))}">${e}${who.length ? `<b>${who.length}</b>` : ""}</button>`;
  }).join("");
  r.onclick = async (e) => {
    const b = e.target.closest("[data-e]");
    if (!b) return;
    try { const { post } = await postJSON(`posts/${p.id}/react`, { emoji: b.dataset.e }); Object.assign(p, post); talk(p); } catch (err) { toast(err.message); }
  };
  const n = p.comments.length;
  $("#commentsBtn").textContent = n ? `${n} comment${n === 1 ? "" : "s"}` : "comment";
  $("#commentsBtn").onclick = () => commentsSheet(p);
}

function commentsSheet(p) {
  const line = p.by.mine
    ? (p.waitingOn.length ? `waiting on ${p.waitingOn.join(", ")}` : "everyone has seen it")
    : (p.seenBy.length ? `seen by ${p.seenBy.join(", ")}` : "");
  sheet(`
    <h2>${esc(p.by.mine ? "Your drop" : `${p.by.name}'s drop`)}</h2>
    ${line ? `<p class="seen-line">${esc(line)}</p>` : ""}
    <ul class="comments">${p.comments.map((c) => `<li><b>${esc(c.name)}</b>${esc(c.text)}<time>${ago(c.at)}</time></li>`).join("") || `<li class="seen-line">No comments yet.</li>`}</ul>
    <form class="comment-form"><input type="text" maxlength="500" placeholder="say something" aria-label="Comment" enterkeyhint="send"><button type="submit">send</button></form>
    ${p.by.mine || feed.admin ? `<div class="btns"><button type="button" class="danger" data-del>delete this drop</button></div>` : ""}`, (s) => {
    const inp = $("input", s);
    $("form", s).onsubmit = async (e) => {
      e.preventDefault();
      const text = inp.value.trim();
      if (!text) return;
      try { const { post } = await postJSON(`posts/${p.id}/comments`, { text }); Object.assign(p, post); talk(p); commentsSheet(p); } catch (err) { toast(err.message); }
    };
    const del = $("[data-del]", s);
    if (del) del.onclick = async () => {
      if (!confirm("Delete this drop for everyone?")) return;
      await api(`posts/${p.id}`, { method: "DELETE" }).catch(() => {});
      closeSheet(); queue.splice(at, 1); show(); refresh();
    };
  });
}

function showDone() {
  current = null;
  $("#talk").hidden = true;
  $("#who").textContent = ""; $("#count").textContent = "";
  const recent = feed.posts.filter((p) => !p.unseen).sort((a, b) => b.created - a.created);
  const stage = $("#stage");
  stage.innerHTML = `
    <div class="done">
      <h2>${queue.length && !browsing ? "That's everything" : "Nothing new"}</h2>
      ${recent.length ? `<p>Still around for comments:</p><div class="recent">${recent.map(thumb).join("")}</div>` : `<p>Drops show up here when friends send them.</p>`}
      <button type="button" class="pill" data-cam>back to the camera</button>
    </div>`;
  $("[data-cam]", stage).onclick = closeStack;
  stage.querySelectorAll("[data-open]").forEach((b) => b.onclick = () => openStack(feed.posts.find((p) => p.id === b.dataset.open)));
}

function thumb(p) {
  const inner = p.kind === "photo" ? `<img src="${esc(p.media)}" alt="" loading="lazy">`
    : p.kind === "video" ? `<video src="${esc(p.media)}#t=0.1" muted playsinline preload="metadata"></video>`
    : p.kind === "song" ? (p.song?.image ? `<img src="${esc(p.song.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : `♪ ${esc(p.song?.title || "a song")}`)
    : p.kind === "voice" ? "voice note" : esc(p.text.slice(0, 60));
  const n = p.comments.length;
  return `<button type="button" data-open="${p.id}">${inner}<small>${esc(p.by.mine ? "you" : p.by.name)}</small>${n ? `<span class="n">${n} 💬</span>` : ""}</button>`;
}

// Voice notes: play straight away, with simple bars for progress.
function voiceCard(p) {
  const el = document.createElement("div");
  el.className = "voice-card";
  const bars = Array.from({ length: 36 }, (_, i) => 14 + Math.round(46 * Math.abs(Math.sin(i * 1.7 + p.id.length))));
  el.innerHTML = `<div class="wave">${bars.map((h) => `<i style="height:${h}px"></i>`).join("")}</div><span class="t">voice note</span><button type="button">play again</button>`;
  const a = new Audio(p.media);
  a.preload = "auto";
  el._media = a;
  const is = el.querySelectorAll("i");
  a.ontimeupdate = () => { const k = a.duration ? a.currentTime / a.duration : 0; is.forEach((x, i) => x.classList.toggle("on", i / is.length <= k)); $(".t", el).textContent = `${Math.floor(a.currentTime)}s`; };
  $("button", el).onclick = (e) => { e.stopPropagation(); a.currentTime = 0; a.play(); };
  a.play().catch(() => {});
  return el;
}

// Songs: Spotify's embedded player, started right away (your tap counts).
let spotifyApi = null;
function loadSpotify() {
  if (spotifyApi) return spotifyApi;
  spotifyApi = new Promise((res, rej) => {
    window.onSpotifyIframeApiReady = res;
    const s = document.createElement("script");
    s.src = "https://open.spotify.com/embed/iframe-api/v1";
    s.async = true; s.onerror = rej;
    document.head.append(s);
    setTimeout(() => rej(new Error("slow")), 8000);
  });
  spotifyApi.catch(() => { spotifyApi = null; });
  return spotifyApi;
}
function songCard(p) {
  const s = p.song || {};
  const el = document.createElement("div");
  el.className = "song-card";
  el.innerHTML = `<div class="embed"><div></div></div>
    ${s.title ? `<div class="meta">${esc(s.title)}${s.artists?.length ? `<br><small>${esc(s.artists.join(", "))}</small>` : ""}</div>` : ""}
    <a href="${esc(s.link)}" target="_blank" rel="noopener">open in Spotify</a>`;
  loadSpotify().then((IFrameAPI) => {
    if (current !== p) return;
    IFrameAPI.createController($(".embed > div", el), { uri: `spotify:track:${s.track}`, width: "100%", height: 152 }, (c) => {
      el._spotify = c;
      if (current !== p) return c.destroy();
      c.addListener("ready", () => c.play());
    });
  }).catch(() => {
    $(".embed", el).innerHTML = `<iframe src="https://open.spotify.com/embed/track/${esc(s.track)}" height="152" allow="autoplay; encrypted-media" loading="lazy"></iframe>`;
  });
  return el;
}

function stopPlaying() {
  const stage = $("#stage");
  stage.querySelectorAll("video, audio").forEach((m) => m.pause());
  stage.querySelectorAll(".voice-card").forEach((v) => v._media?.pause());
  stage.querySelectorAll(".song-card").forEach((v) => { try { v._spotify?.destroy(); } catch { /* gone */ } });
}

function ago(t) {
  const s = Math.max(1, Math.round((Date.now() - t) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60); if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60); if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24); return `${d} day${d === 1 ? "" : "s"} ago`;
}

// ---------- notifications ----------

async function pushState() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  const reg = await navigator.serviceWorker.ready;
  return !!(await reg.pushManager.getSubscription());
}
async function pushOnNow() {
  const { key } = await api("push/key");
  if (!key) throw new Error("Notifications aren't set up on the server yet.");
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for dropin in your settings.");
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64bytes(key) });
  await postJSON("push", { subscription: sub.toJSON() });
  toast("notifications on");
}
async function pushOff() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) { await postJSON("push", { endpoint: sub.endpoint }, "DELETE").catch(() => {}); await sub.unsubscribe(); }
  toast("notifications off");
}
function b64bytes(s) {
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// ---------- start ----------

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
  navigator.serviceWorker.addEventListener("message", (e) => { if (e.data === "refresh") refresh(); });
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { stopCamera(); return; }
  refresh();
  if ($("#stack").hidden) startCamera();
});
setInterval(() => { if (!document.hidden) refresh(); }, 30_000);

(async () => {
  await refresh();
  if (!feed.me.name) nameSheet(true);
  startCamera();
  if (location.hash === "#stack" && feed.posts.some((p) => p.unseen)) { history.replaceState(null, "", "/"); openStack(); }
})();
