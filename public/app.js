// dropin: the camera is the home screen. Tap for a photo, hold for up to 10 s
// of video, hold the mic for a voice note; note and song are one tap away.
// Nothing is reviewed or edited: lift your finger and it's sent (with a
// moment to undo). The green badge opens the stack of new drops.

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const VIDEO_MAX = 10_000, VOICE_MAX = 60_000, HOLD = 280;
const PHOTO_SIDE = 1600, PHOTO_Q = 0.82;
const VIDEO_BPS = 1_200_000, AUDIO_BPS = 64_000, VOICE_BPS = 32_000;
const VIDEO_SIDE = 1280;      // recorded video's long side; the camera itself runs at 1080p for sharper photos and zoom
const DIGITAL_ZOOM_MAX = 3;   // past this a crop of a 1080p frame gets soft
const EMOJI = ["❤️", "😂", "😮", "😢", "🔥", "👏"];

let feed = { me: {}, members: [], posts: [], admin: false, circlesOn: false, circles: [] };
let stream = null, facing = localStorage.getItem("dropin.facing") === "user" ? "user" : "environment";
let muted = false;
let flashOn = false;  // off each time the app opens, like mute
let zoom = 1;         // 1 = no zoom; camera zoom where the phone offers it, else a crop   // video sound off: tap the mic. Not remembered, so it never stays off by surprise.

// A small buzz where the phone allows it (Android; iPhones ignore this).
const buzz = (ms = 12) => { try { navigator.vibrate?.(ms); } catch { /* not allowed */ } };

// ---------- api ----------

async function api(path, opts = {}) {
  const r = await fetch(`/api/${path}`, { credentials: "same-origin", ...opts });
  if (r.status === 401) { location.reload(); throw new Error("signed out"); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `error ${r.status}`), { status: r.status, data });
  return data;
}
const postJSON = (path, body, method = "POST") => api(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// Signed in, but not in any circle: dropin shows only a note (and no camera).
let invited = true;
function notInvited(email) {
  invited = false;
  stopCamera();
  $("#nope").hidden = false;
  $("#nopeWho").textContent = email || "this email";
}
async function refresh() {
  try { feed = await api("feed"); }
  catch (e) { if (e.status === 403 && e.data?.invited === false) notInvited(e.data.email); return; }
  if (!invited) location.reload();   // just got added: start properly
  const n = feed.posts.filter((p) => p.unseen).length;
  $("#badgeN").textContent = n;
  $("#badge").classList.toggle("has", n > 0);
  $("#badge").setAttribute("aria-label", n ? `${n} new drop${n === 1 ? "" : "s"}` : "Recent drops");
  if ("setAppBadge" in navigator) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
  // Get every new drop ready before the badge is even tapped.
  warm(feed.posts.filter((p) => p.unseen));
  renderTo();
}

// ---------- circles ----------
// The admin sets up circles; a drop goes to one. Most people are in one
// circle, so the camera just says who it goes to. In several, tap to pick
// (remembered). Before any circle exists, drops go to everyone.
function toCircle() {
  if (!feed.circlesOn) return null;
  const saved = localStorage.getItem("dropin.circle");
  return feed.circles.find((c) => c.id === saved) || feed.circles.find((c) => c.mine) || feed.circles[0] || null;
}
const toName = () => (feed.circlesOn ? toCircle()?.name || "nobody yet" : "everyone");
function renderTo() {
  const b = $("#toBtn");
  b.hidden = !feed.circlesOn;
  if (!feed.circlesOn) return;
  const c = toCircle();
  b.textContent = c ? c.name : "no circle yet";
  b.classList.toggle("pick", feed.circles.length > 1);
  b.setAttribute("aria-label", c ? `Drops go to ${c.name}${feed.circles.length > 1 ? ". Tap to change" : ""}` : "You're not in a circle yet");
}
$("#toBtn").addEventListener("click", () => {
  if (!feed.circles.length) return sheet(`<h2>No circle yet</h2><p>You can't send drops until whoever runs dropin adds you to a circle.</p>
    <div class="btns"><button type="button" data-x>ok</button></div>`, (s) => { $("[data-x]", s).onclick = closeSheet; });
  const cur = toCircle();
  sheet(`<h2>Send to</h2><div class="rows">${feed.circles.map((c) => `
    <button type="button" class="circle${c.id === cur?.id ? " on" : ""}" data-c="${esc(c.id)}">
      <b>${esc(c.name)}</b><small>${esc(c.members.join(", ") || "nobody has joined yet")}</small></button>`).join("")}</div>`, (s) => {
    s.addEventListener("click", (e) => {
      const b = e.target.closest("[data-c]"); if (!b) return;
      localStorage.setItem("dropin.circle", b.dataset.c);
      closeSheet(); renderTo(); buzz(); say(`Drops go to ${toName()}`);
    });
  });
});

// ---------- camera ----------

async function startCamera() {
  stopCamera();
  const video = { facingMode: facing, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } };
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
  setZoom(1, false);
  keepFocused();
}

// Continuous autofocus, exposure and white balance, where the phone lets a
// web app choose (Android Chrome). Elsewhere the camera's own auto modes run.
function keepFocused() {
  const c = camTrack()?.getCapabilities?.() || {};
  const want = {};
  if ((c.focusMode || []).includes("continuous")) want.focusMode = "continuous";
  if ((c.exposureMode || []).includes("continuous")) want.exposureMode = "continuous";
  if ((c.whiteBalanceMode || []).includes("continuous")) want.whiteBalanceMode = "continuous";
  if (Object.keys(want).length) camTrack().applyConstraints({ advanced: [want] }).catch(() => {});
}

// ---------- zoom ----------
// Pinch the viewfinder, or tap the 1× button for 2× and back. Where the phone
// lets a web app zoom the camera itself (Android Chrome), that's used: real
// sensor zoom, and the right lens. Elsewhere (iPhone) it's a crop of the 1080p
// frame, shown by scaling the preview and applied to the photo or video.
const camTrack = () => stream?.getVideoTracks()[0];
function hwZoom() {
  const c = camTrack()?.getCapabilities?.().zoom;
  return c && c.max > c.min ? c : null;
}
const zoomMax = () => hwZoom()?.max ?? DIGITAL_ZOOM_MAX;
const zoomMin = () => Math.max(1, hwZoom()?.min ?? 1);
const digitalZoom = () => (hwZoom() ? 1 : zoom);

let zoomApplying = null, zoomWanted = null;
function setZoom(z, show = true) {
  zoom = Math.min(zoomMax(), Math.max(zoomMin(), z));
  const hw = hwZoom();
  if (hw) {
    // Camera zoom: send the latest value once the previous one has landed.
    zoomWanted = zoom;
    if (!zoomApplying) {
      const go = () => {
        const want = zoomWanted; zoomWanted = null;
        zoomApplying = camTrack()?.applyConstraints({ advanced: [{ zoom: want }] }).catch(() => {})
          .finally(() => { zoomApplying = null; if (zoomWanted != null) go(); });
      };
      go();
    }
  }
  const v = $("#viewfinder");
  const d = digitalZoom();
  v.style.transform = `scale(${facing === "user" ? -d : d}, ${d})`;
  const label = `${zoom < 10 ? zoom.toFixed(zoom % 1 ? 1 : 0) : Math.round(zoom)}×`;
  $("#zoomBtn").textContent = label;
  $("#zoomBtn").classList.toggle("on", zoom > 1.01);
  if (show && zoom > 1.01) $("#zoomBtn").setAttribute("aria-label", `Zoom ${label}. Tap to reset`);
}
$("#zoomBtn").addEventListener("click", () => setZoom(zoom > 1.01 ? 1 : 2));

// Pinch anywhere on the viewfinder (not on the buttons).
const pinch = new Map();
let pinchStart = null;
const camEl = $("#cam");
camEl.addEventListener("pointerdown", (e) => {
  if (e.target.closest("button, label, .sheet, .top, .controls") || !stream) return;
  pinch.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch.size === 2) pinchStart = { d: spread(), z: zoom };
  tap = pinch.size === 1 ? { x: e.clientX, y: e.clientY, t: Date.now() } : null;
});
camEl.addEventListener("pointermove", (e) => {
  if (!pinch.has(e.pointerId)) return;
  pinch.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 12) tap = null;
  if (pinch.size === 2 && pinchStart?.d) setZoom(pinchStart.z * (spread() / pinchStart.d));
});
const pinchEnd = (e) => {
  if (e.type === "pointerup" && tap && pinch.size === 1 && Date.now() - tap.t < 350) focusAt(tap.x, tap.y);
  tap = null;
  pinch.delete(e.pointerId); if (pinch.size < 2) pinchStart = null;
};
camEl.addEventListener("pointerup", pinchEnd);
camEl.addEventListener("pointercancel", pinchEnd);
function spread() { const [a, b] = [...pinch.values()]; return Math.hypot(a.x - b.x, a.y - b.y); }
// ---------- tap to focus ----------
// Tap the viewfinder to focus (and expose) on that spot. Only where the
// browser lets a web app aim the camera (Android Chrome); iPhones keep their
// own autofocus, so there the tap does nothing and no ring is shown.
let tap = null, refocus = null;
function focusCaps() {
  const c = camTrack()?.getCapabilities?.() || {};
  return { modes: c.focusMode || [], exposure: c.exposureMode || [] };
}
async function focusAt(cx, cy) {
  const caps = focusCaps();
  if (!caps.modes.includes("single-shot") && !caps.modes.includes("manual")) return;
  // Screen point -> 0..1 of the camera frame: undo object-fit: cover, the
  // preview's zoom scale and the selfie mirror.
  const v = $("#viewfinder"), r = v.getBoundingClientRect();
  const vw = v.videoWidth, vh = v.videoHeight;
  if (!vw) return;
  const k = Math.max(r.width / vw, r.height / vh);   // the rect already includes the zoom scale
  let x = (cx - (r.left + r.width / 2)) / (vw * k) + 0.5;
  const y = (cy - (r.top + r.height / 2)) / (vh * k) + 0.5;
  if (facing === "user") x = 1 - x;
  const pt = { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  const c = { pointsOfInterest: [pt], focusMode: caps.modes.includes("single-shot") ? "single-shot" : "manual" };
  if (caps.exposure.includes("single-shot")) c.exposureMode = "single-shot";
  try { await camTrack().applyConstraints({ advanced: [c] }); } catch { return; }
  ring(cx, cy);
  buzz(8);
  // Back to normal autofocus after a while, so the next scene isn't stuck.
  clearTimeout(refocus);
  refocus = setTimeout(() => {
    const back = {};
    if (caps.modes.includes("continuous")) back.focusMode = "continuous";
    if (caps.exposure.includes("continuous")) back.exposureMode = "continuous";
    if (Object.keys(back).length) camTrack()?.applyConstraints({ advanced: [back] }).catch(() => {});
  }, 8000);
}
function ring(x, y) {
  const el = document.createElement("div");
  el.className = "focus-ring";
  el.style.left = `${x}px`; el.style.top = `${y}px`;
  $("#cam").append(el);
  setTimeout(() => el.remove(), 900);
}

// Keep the page itself from zooming (that only magnifies the preview, which
// is what looked grainy; the photo never zoomed).
document.addEventListener("gesturestart", (e) => e.preventDefault());
document.addEventListener("dblclick", (e) => e.preventDefault());

// ---------- flash ----------
// Back camera: the phone's light, where the browser allows it (Android
// Chrome). Front camera: the screen turns white, like a selfie flash.
const torchOK = () => !!camTrack()?.getCapabilities?.().torch;
async function torch(on) { try { await camTrack()?.applyConstraints({ advanced: [{ torch: on }] }); } catch { /* not allowed */ } }
const flashKind = () => (!flashOn ? "" : torchOK() ? "torch" : facing === "user" ? "screen" : "none");
function setFlash(on) {
  flashOn = on;
  const b = $("#flashBtn");
  b.classList.toggle("on", on);
  b.setAttribute("aria-label", on ? "Flash on" : "Flash off");
  if (on && flashKind() === "none") say("This phone doesn't let web apps use its light. Flash works with the front camera.", { ms: 4500 });
  else say(on ? "Flash on" : "Flash off");
}
$("#flashBtn").addEventListener("click", () => setFlash(!flashOn));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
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

let shooting = false;
async function takePhoto() {
  const v = $("#viewfinder");
  if (!v.videoWidth || shooting) return;
  shooting = true;
  const kind = flashKind();
  try {
    if (kind === "torch") { await torch(true); await wait(700); }        // give exposure time to settle
    else if (kind === "screen") { $("#screenFlash").hidden = false; await wait(350); }
    const { src, w, h } = await bestStill(v);
    const blob = await toJpeg(src, w, h, facing === "user", digitalZoom(), true);
    src.close?.();
    const shot = document.createElement("div"); shot.className = "flash"; $("#cam").append(shot); setTimeout(() => shot.remove(), 400);
    send("photo", blob);
  } finally {
    if (kind === "torch") torch(false);
    $("#screenFlash").hidden = true;
    shooting = false;
  }
}

// The best still the phone will give. Where the browser has ImageCapture
// (Android Chrome), a real photo through the camera's still pipeline: full
// sensor detail and the phone's own processing. Elsewhere (iPhone), the
// sharpest of a few video frames, which cuts hand-shake blur.
async function bestStill(v) {
  const track = camTrack();
  if (window.ImageCapture && track) {
    try {
      const blob = await Promise.race([new ImageCapture(track).takePhoto(), wait(2500).then(() => null)]);
      if (blob) {
        const bmp = await createImageBitmap(blob);
        // A still at a different aspect than the preview would crop oddly; use the frame then.
        if (Math.abs(bmp.width / bmp.height - v.videoWidth / v.videoHeight) < 0.02) return { src: bmp, w: bmp.width, h: bmp.height };
        bmp.close();
      }
    } catch { /* not allowed on this camera: fall through */ }
  }
  return sharpestFrame(v);
}

// Up to 4 frames over ~150 ms; keep the one with the most edge detail
// (variance of a small Laplacian over a 160px-wide grey copy).
async function sharpestFrame(v) {
  const w = v.videoWidth, h = v.videoHeight;
  const tw = 160, th = Math.max(1, Math.round(160 * h / w));
  const probe = document.createElement("canvas"); probe.width = tw; probe.height = th;
  const pg = probe.getContext("2d", { willReadFrequently: true });
  let best = null, bestScore = -1;
  for (let i = 0; i < 4; i++) {
    if (i) await nextFrame(v);
    const frame = document.createElement("canvas"); frame.width = w; frame.height = h;
    frame.getContext("2d").drawImage(v, 0, 0, w, h);
    pg.drawImage(frame, 0, 0, tw, th);
    const score = sharpness(pg.getImageData(0, 0, tw, th));
    if (score > bestScore) { bestScore = score; best = frame; }
  }
  return { src: best, w, h };
}
const nextFrame = (v) => new Promise((res) => (v.requestVideoFrameCallback ? v.requestVideoFrameCallback(() => res()) : setTimeout(res, 40)));
function sharpness({ data, width, height }) {
  const g = new Float32Array(width * height);
  for (let i = 0; i < g.length; i++) g[i] = data[i * 4] * 0.3 + data[i * 4 + 1] * 0.59 + data[i * 4 + 2] * 0.11;
  let sum = 0, sq = 0, n = 0;
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x;
    const l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - width] - g[i + width];
    sum += l; sq += l * l; n++;
  }
  return n ? sq / n - (sum / n) ** 2 : 0;
}

// A dark shot gets its shadows and midtones lifted (a gamma curve that maps
// the average brightness toward 0.42); highlights stay put. Normal shots are
// left alone.
function liftIfDark(g, w, h) {
  const img = g.getImageData(0, 0, w, h), d = img.data;
  let sum = 0, n = 0;
  for (let i = 0; i < d.length; i += 64) { sum += d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; n++; }
  const mean = sum / n / 255;
  if (!(mean > 0.03 && mean < 0.32)) return;
  const gamma = Math.max(0.55, Math.log(0.42) / Math.log(mean));
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) lut[i] = 255 * Math.pow(i / 255, gamma);
  for (let i = 0; i < d.length; i += 4) { d[i] = lut[d[i]]; d[i + 1] = lut[d[i + 1]]; d[i + 2] = lut[d[i + 2]]; }
  g.putImageData(img, 0, 0);
}

// The centre 1/z of the frame (z = digital zoom), at most PHOTO_SIDE on the long side.
async function toJpeg(src, w, h, mirror = false, z = 1, lift = false) {
  const cw = w / z, ch = h / z;
  const s = Math.min(1, PHOTO_SIDE / Math.max(cw, ch));
  const c = document.createElement("canvas");
  c.width = Math.round(cw * s); c.height = Math.round(ch * s);
  const g = c.getContext("2d");
  g.imageSmoothingQuality = "high";
  if (mirror) { g.translate(c.width, 0); g.scale(-1, 1); }
  g.drawImage(src, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, c.width, c.height);
  g.setTransform(1, 0, 0, 1, 0, 0);
  if (lift) liftIfDark(g, c.width, c.height);   // camera shots only, never a picked photo
  return new Promise((res) => c.toBlob(res, "image/jpeg", PHOTO_Q));
}

// Video goes through a canvas: the centre 1/z of the frame (for zoom), at
// VIDEO_SIDE, so files stay small even though the camera runs at 1080p.
// Browsers without canvas capture record the camera as it is.
function videoSource() {
  const v = $("#viewfinder");
  const c = document.createElement("canvas");
  if (!c.captureStream || !v.videoWidth) return { stream: muted ? new MediaStream(stream.getVideoTracks()) : stream, stop() {} };
  const w = v.videoWidth, h = v.videoHeight;
  const s = Math.min(1, VIDEO_SIDE / Math.max(w, h));
  c.width = Math.round(w * s / 2) * 2; c.height = Math.round(h * s / 2) * 2;
  const g = c.getContext("2d");
  let on = true;
  const draw = () => {
    if (!on) return;
    const z = digitalZoom(), cw = w / z, ch = h / z;
    g.drawImage(v, (w - cw) / 2, (h - ch) / 2, cw, ch, 0, 0, c.width, c.height);
    v.requestVideoFrameCallback ? v.requestVideoFrameCallback(draw) : requestAnimationFrame(draw);
  };
  draw();
  const out = c.captureStream(30);
  if (!muted) stream.getAudioTracks().forEach((t) => out.addTrack(t));
  return { stream: out, stop() { on = false; out.getVideoTracks().forEach((t) => t.stop()); } };
}

function startVideo() {
  holdTimer = null;
  const type = pickType(["video/mp4;codecs=avc1,mp4a", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"]);
  const src = videoSource();
  try { recorder = new MediaRecorder(src.stream, { mimeType: type || undefined, videoBitsPerSecond: VIDEO_BPS, audioBitsPerSecond: AUDIO_BPS }); }
  catch { src.stop(); recorder = null; say("This browser can't record video."); return; }
  const kind = flashKind();
  if (kind === "torch") torch(true);
  else if (kind === "screen") $("#ringLight").hidden = false;
  record(recorder, VIDEO_MAX, shutter, (blob) => send("video", blob), () => {
    src.stop();
    if (kind === "torch") torch(false);
    $("#ringLight").hidden = true;
  });
}

// The mic: tap to mute or unmute video sound; hold for a voice note.
const voiceBtn = $("#voiceBtn");
let voiceRec = null, voiceAt = 0, voiceTimer = null;
voiceBtn.addEventListener("pointerdown", (e) => {
  voiceBtn.setPointerCapture(e.pointerId);
  voiceTimer = setTimeout(startVoice, HOLD);
});
const voiceUp = () => {
  if (voiceTimer) { clearTimeout(voiceTimer); voiceTimer = null; setMuted(!muted); return; }
  if (voiceRec?.state === "recording") voiceRec.stop();
};
voiceBtn.addEventListener("pointerup", voiceUp);
voiceBtn.addEventListener("pointercancel", () => { clearTimeout(voiceTimer); voiceTimer = null; if (voiceRec?.state === "recording") voiceRec.stop(); });
voiceBtn.addEventListener("contextmenu", (e) => e.preventDefault());

function setMuted(on) {
  muted = on;
  voiceBtn.classList.toggle("muted", on);
  voiceBtn.setAttribute("aria-label", on ? "Video sound off. Tap to turn on; hold for a voice note" : "Tap to mute video; hold for a voice note");
  say(on ? "Videos without sound" : "Videos with sound");
}

async function startVoice() {
  voiceTimer = null;
  voiceAt = Date.now();
  let audio = stream?.getAudioTracks()[0];
  if (!audio) {
    try { audio = (await navigator.mediaDevices.getUserMedia({ audio: true })).getAudioTracks()[0]; }
    catch { say("The microphone is off.", { tone: "error" }); return; }
  }
  const type = pickType(["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus"]);
  voiceRec = new MediaRecorder(new MediaStream([audio]), { mimeType: type || undefined, audioBitsPerSecond: VOICE_BPS });
  record(voiceRec, VOICE_MAX, voiceBtn, (blob) => {
    if (Date.now() - voiceAt < 600) return say("Too short to send.");
    send("voice", blob);
  });
}

function record(rec, max, button, done, cleanup = () => {}) {
  const chunks = [];
  const started = Date.now();
  const time = $("#recTime");
  const prog = $(".prog", shutter);
  button.classList.add(button === shutter ? "rec" : "on");
  time.hidden = false;
  const tick = setInterval(() => {
    const ms = Date.now() - started;
    time.textContent = `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}s${button === shutter && muted ? " · no sound" : ""}`;
    if (button === shutter) prog.style.strokeDashoffset = String(289 * (1 - Math.min(1, ms / max)));
  }, 100);
  const stopAt = setTimeout(() => rec.state === "recording" && rec.stop(), max);
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
    cleanup();
    clearInterval(tick); clearTimeout(stopAt);
    button.classList.remove("rec", "on");
    time.hidden = true;
    prog.style.strokeDashoffset = "289";
    if (rec === recorder) recorder = null;
    const type = (rec.mimeType || chunks[0]?.type || "").split(";")[0];
    if (chunks.length) done(new Blob(chunks, { type }));
  };
  rec.start(250);
  buzz(20);
}

$("#flipBtn").addEventListener("click", () => { facing = facing === "user" ? "environment" : "user"; localStorage.setItem("dropin.facing", facing); startCamera(); });
$("#camStart").addEventListener("click", startCamera);

$("#pickPhoto").addEventListener("change", async (e) => {
  const f = e.target.files[0];
  e.target.value = "";
  if (!f) return;
  try {
    const bmp = await createImageBitmap(f, { imageOrientation: "from-image" });
    send("photo", await toJpeg(bmp, bmp.width, bmp.height));
  } catch { say("Couldn't read that picture."); }
});

// ---------- sending ----------

const WORD = { photo: "photo", video: "video", voice: "voice note", note: "note", song: "song" };
async function send(kind, blob, fields = {}) {
  const to = toCircle();
  if (feed.circlesOn && !to) { say("You're not in a circle yet. Ask whoever runs dropin to add you.", { tone: "error", ms: 6000 }); return; }
  const fd = new FormData();
  fd.set("kind", kind);
  if (to) fd.set("circle", to.id);
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  if (blob) fd.set("file", blob, `drop.${(blob.type.split("/")[1] || "bin").replace("quicktime", "mov")}`);
  say(`Sending your ${WORD[kind]}…`, { tone: "busy", ms: 0 });
  try {
    const { post } = await api("posts", { method: "POST", body: fd });
    const extra = post.song?.added ? ", and added to the playlist" : post.song?.duplicate ? " (already in the playlist)" : "";
    buzz([10, 60, 10]);
    say(`Sent to ${to ? to.name : "everyone"}${extra}`, {
      action: { label: "Undo", run: async () => {
        say("Taking it back…", { tone: "busy", ms: 0 });
        await api(`posts/${post.id}`, { method: "DELETE" }).catch(() => {});
        say("Taken back"); refresh();
      } },
      ms: 5000,
    });
    refresh();
    return post;
  } catch (e) {
    buzz(60);
    say(`Didn't send: ${e.message}`, { tone: "error", action: { label: "Retry", run: () => send(kind, blob, fields) }, ms: 12000 });
    throw e;
  }
}

// The one status line: text, an optional button, gone after `ms` (0 = stays).
let sayTimer = null;
function say(text, { action = null, tone = "", ms = 2500 } = {}) {
  const t = $("#status");
  t.className = `status show ${tone}`;
  t.innerHTML = `<i class="dot"></i><span>${esc(text)}</span>`;
  if (action) {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = action.label;
    b.onclick = () => { t.classList.remove("show"); action.run(); };
    t.append(b);
  }
  clearTimeout(sayTimer);
  if (ms) sayTimer = setTimeout(() => t.classList.remove("show"), ms);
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

$("#noteBtn").addEventListener("click", () => noteSheet());
const noteSheet = (text = "") => sheet(`
  <h2>A note</h2>
  <textarea maxlength="1000" placeholder="thinking of you…" aria-label="Note">${esc(text)}</textarea>
  <div class="btns"><button type="button" class="primary" data-go>send</button><button type="button" data-x>cancel</button></div>`, (s) => {
  const ta = $("textarea", s); ta.focus();
  $("[data-x]", s).onclick = closeSheet;
  $("[data-go]", s).onclick = () => { const text = ta.value.trim(); if (!text) return; closeSheet(); send("note", null, { text }); };
});

$("#songBtn").addEventListener("click", () => songSheet());
const songSheet = (link = "") => sheet(`
  <h2>A song</h2>
  <p>${link ? "" : "Paste a Spotify link. "}It goes to ${esc(toName())} and into this year's SpotBot playlist.</p>
  <input type="url" inputmode="url" placeholder="https://open.spotify.com/track/…" aria-label="Spotify link" value="${esc(link)}">
  <label class="start">start at <input type="text" inputmode="numeric" placeholder="0:00" maxlength="5" aria-label="Start at, minutes and seconds"> <small>optional: the best bit</small></label>
  <div class="btns"><button type="button" class="primary" data-go>send</button><button type="button" data-paste>paste</button><button type="button" data-x>cancel</button></div>`, (s) => {
  const inp = $("input[type=url]", s);
  const at = $(".start input", s);
  // Shared in: the link is there already, so the start time is next. Focus
  // the send button rather than a field, so the keyboard doesn't jump up.
  if (link) $("[data-go]", s).focus(); else inp.focus();
  $("[data-x]", s).onclick = closeSheet;
  const paste = $("[data-paste]", s);
  if (!navigator.clipboard?.readText) paste.remove();
  else paste.onclick = async () => { try { inp.value = (await navigator.clipboard.readText()).trim(); } catch { /* blocked */ } };
  $("[data-go]", s).onclick = () => {
    const link = inp.value.trim();
    if (!/spotify\.(com|link)|spotify:track:/.test(link)) { inp.focus(); return; }
    const m = at.value.trim().match(/^(?:(\d{1,2}):)?(\d{1,2})$/);
    if (at.value.trim() && !m) { at.focus(); return; }
    const fields = { link };
    if (m) fields.start = String(Number(m[1] || 0) * 60 + Number(m[2]));
    closeSheet(); send("song", null, fields);
  };
});

// Shared from another app (Android: dropin in the share sheet). A Spotify
// link opens the song sheet ready to send; anything else becomes a note.
function sharedIn() {
  const q = new URLSearchParams(location.search);
  if (!q.has("text") && !q.has("url") && !q.has("title")) return;
  history.replaceState(null, "", "/");
  const all = ["url", "text", "title"].map((k) => q.get(k) || "").join(" ");
  const song = all.match(/https?:\/\/(?:open\.spotify\.com|spotify\.link)\/\S+|spotify:track:\w+/);
  if (song) return songSheet(song[0]);
  const text = [q.get("title"), q.get("text"), q.get("url")].filter(Boolean).join("\n").trim();
  if (text) noteSheet(text.slice(0, 1000));
}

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
      ${feed.circlesOn
        ? feed.circles.filter((c) => c.mine).map((c) => `<div><span><b>${esc(c.name)}</b>: ${c.members.map(esc).join(", ")}</span></div>`).join("") || `<div><span>You're not in a circle yet.</span></div>`
        : `<div><span>Here: ${feed.members.map(esc).join(", ")}</span></div>`}
      <div><span>Drops go to ${feed.circlesOn ? "a circle" : "everyone"} and disappear a day after everyone has seen them, or after 10 days.</span></div>
      ${feed.admin ? `<div><span>Moderation</span><a href="/admin">admin</a></div>` : ""}
      <div><span></span><a href="/cdn-cgi/access/logout">sign out</a></div>
    </div>`, (s) => {
    $("[data-name]", s).onclick = () => nameSheet();
    const pb = $("[data-push]", s);
    if (pb) pb.onclick = async () => { pb.disabled = true; try { pushOn ? await pushOff() : await pushOnNow(); } catch (e) { say(e.message); } closeSheet(); };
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
  $("#who").innerHTML = `${esc(p.by.mine ? "you" : p.by.name)}<small>${ago(p.created)}${p.circle && feed.circles.length > 1 ? ` · ${esc(p.circle)}` : ""}</small>`;
  $("#count").textContent = browsing ? "" : `${at + 1} / ${queue.length}`;

  if (p.kind === "photo") stage.append(mediaFor(p));
  else if (p.kind === "video") {
    const v = mediaFor(p);
    v.currentTime = 0;
    v.autoplay = true;
    v.loop = true;   // plays over until you tap past it
    stage.append(v);
    stage.insertAdjacentHTML("beforeend", `<div class="vprog"><i></i></div>`);
    const bar = $(".vprog i", stage);
    const step = () => {
      if (!v.isConnected) return;
      bar.style.transform = `scaleX(${v.duration ? v.currentTime / v.duration : 0})`;
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
    v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
  } else if (p.kind === "voice") stage.append(voiceCard(p));
  else if (p.kind === "note") stage.innerHTML = `<div class="note-card">${esc(p.text)}</div>`;
  else if (p.kind === "song") stage.append(songCard(p));
  if (p.text && p.kind !== "note") stage.insertAdjacentHTML("beforeend", `<div class="caption">${esc(p.text)}</div>`);
  stage.insertAdjacentHTML("beforeend", `<button class="tapzone prev" aria-label="Previous"></button><button class="tapzone next" aria-label="Next"></button>`);
  $(".tapzone.prev", stage).onclick = () => { if (at > 0) { at--; show(); } };
  $(".tapzone.next", stage).onclick = () => { at++; show(); };
  talk(p);
  warm(queue.slice(at + 1, at + 4));
  if (p.unseen) postJSON(`posts/${p.id}/seen`, {}).then(({ post }) => { p.unseen = false; Object.assign(p, post); }).catch(() => {});
}

// Every waiting drop starts loading as soon as the app opens (and the next
// few while you flip), so opening the stack and tapping forward are instant.
// Photos and videos are kept as ready elements and handed over in show();
// voice notes, song covers and previews just land in the browser's cache
// (media is served immutable). Capped so a big backlog can't eat memory.
const READY_MAX = 15;
const ready = new Map();   // post id -> element
const warmed = new Set();  // urls already fetched
function mediaFor(p) {
  const el = ready.get(p.id);
  if (el) { ready.delete(p.id); return el; }
  return makeMedia(p);
}
function makeMedia(p) {
  if (p.kind === "photo") { const i = new Image(); i.alt = ""; i.decoding = "async"; i.src = p.media; return i; }
  const v = document.createElement("video");
  Object.assign(v, { src: p.media, playsInline: true, controls: false, preload: "auto" });
  v.setAttribute("playsinline", "");
  v.load();
  return v;
}
function warm(posts) {
  const live = new Set(feed.posts.map((p) => p.id));
  for (const id of ready.keys()) if (!live.has(id)) ready.delete(id);   // expired or deleted
  for (const p of posts) {
    if (!p) continue;
    if ((p.kind === "photo" || p.kind === "video") && p.media) {
      if (!ready.has(p.id) && ready.size < READY_MAX) ready.set(p.id, makeMedia(p));
    } else if (p.kind === "voice") fetchOnce(p.media);
    else if (p.kind === "song") {
      if (p.song?.image) { const i = new Image(); i.referrerPolicy = "no-referrer"; i.src = p.song.image; }
      if (p.song?.preview) fetchOnce(p.song.preview, "omit");
      else loadSpotify().catch(() => {});
    }
  }
}
function fetchOnce(url, credentials = "same-origin") {
  if (!url || warmed.has(url)) return;
  warmed.add(url);
  fetch(url, { credentials, mode: credentials === "omit" ? "no-cors" : "cors" }).catch(() => warmed.delete(url));
}

function talk(p) {
  const r = $("#reacts");
  // Emojis already on the drop come first (most used first), then the quick ones.
  const used = Object.keys(p.reactions).sort((a, b) => p.reactions[b].length - p.reactions[a].length);
  const row = [...used, ...EMOJI.filter((e) => !used.includes(e))];
  r.innerHTML = row.map((e) => {
    const who = p.reactions[e] || [];
    return `<button type="button" data-e="${esc(e)}" class="${who.some((x) => x.mine) ? "mine" : ""}" title="${esc(who.map((x) => x.name).join(", "))}">${esc(e)}${who.length ? `<b>${who.length}</b>` : ""}</button>`;
  }).join("");
  r.scrollLeft = 0;
  $("#moreReact").onclick = () => emojiSheet(p);
  r.onclick = (e) => {
    const b = e.target.closest("[data-e]");
    if (b) react(p, b.dataset.e);
  };
  const n = p.comments.length;
  $("#commentsBtn").textContent = n ? `${n} comment${n === 1 ? "" : "s"}` : "comment";
  $("#commentsBtn").onclick = () => commentsSheet(p);
}

async function react(p, emoji) {
  try { const { post } = await postJSON(`posts/${p.id}/react`, { emoji }); Object.assign(p, post); if (current === p) talk(p); }
  catch (err) { say(err.message, { tone: "error" }); }
}

// Any emoji: type one with the phone's emoji keyboard, or tap a common one.
const MORE = "😍 🥹 😭 🤣 😅 🙃 😎 🤯 🥳 😴 🤔 🫠 🙌 🙏 💪 👀 💯 ✨ 💀 🎉 🌈 🌸 🍕 🍻 ☕ 🐶 🐱 🌊 ⛰️ 🏃 🚲 🎶 🫶 💔 👍".split(" ");
function emojiSheet(p) {
  sheet(`
    <h2>React</h2>
    <input type="text" class="emoji-in" inputmode="text" enterkeyhint="send" placeholder="type any emoji" aria-label="Any emoji">
    <div class="emoji-grid">${MORE.map((e) => `<button type="button" data-e="${e}">${e}</button>`).join("")}</div>`, (s) => {
    const inp = $("input", s);
    const pick = (e) => { closeSheet(); react(p, e); };
    // The first emoji typed is the reaction; anything else is ignored.
    inp.oninput = () => {
      const first = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(inp.value)]
        .map((x) => x.segment).find((g) => /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(g));
      if (first) pick(first);
    };
    $(".emoji-grid", s).onclick = (e) => { const b = e.target.closest("[data-e]"); if (b) pick(b.dataset.e); };
  });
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
      try { const { post } = await postJSON(`posts/${p.id}/comments`, { text }); Object.assign(p, post); talk(p); commentsSheet(p); } catch (err) { say(err.message); }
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
  const meta = s.title ? `<div class="meta">${esc(s.title)}${s.artists?.length ? `<br><small>${esc(s.artists.join(", "))}</small>` : ""}</div>` : "";
  const open = `<a href="${esc(s.link)}" target="_blank" rel="noopener">open in Spotify</a>`;

  // A 30-second preview plays for anyone, signed in to Spotify or not.
  if (s.preview) {
    el.innerHTML = `${s.image ? `<img class="cover" src="${esc(s.image)}" alt="" referrerpolicy="no-referrer">` : ""}${meta}
      <div class="bar"><i></i></div><div class="links"><button type="button" data-full>play the whole song</button>${open}</div>`;
    const a = new Audio(s.preview);
    el._media = a;
    a.ontimeupdate = () => { $(".bar i", el).style.width = `${a.duration ? (100 * a.currentTime) / a.duration : 0}%`; };
    a.play().catch(() => {});
    $("[data-full]", el).onclick = (e) => { e.stopPropagation(); a.pause(); el.replaceWith(embedCard(p)); };
    return el;
  }
  return embedCard(p);
}

// Spotify's embedded player, started right away (your tap counts), from the
// poster's chosen moment. Signed out, Spotify itself only plays a preview.
function embedCard(p) {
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
      c.addListener("ready", () => {
        c.play();
        if (s.start) setTimeout(() => c.seek(s.start), 600);
      });
    });
  }).catch(() => {
    $(".embed", el).innerHTML = `<iframe src="https://open.spotify.com/embed/track/${esc(s.track)}${s.start ? `?t=${s.start}` : ""}" height="152" allow="autoplay; encrypted-media" loading="lazy"></iframe>`;
  });
  return el;
}

function stopPlaying() {
  const stage = $("#stage");
  stage.querySelectorAll("video, audio").forEach((m) => m.pause());
  stage.querySelectorAll(".voice-card, .song-card").forEach((v) => v._media?.pause());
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
  say("notifications on");
}
async function pushOff() {
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription();
  if (sub) { await postJSON("push", { endpoint: sub.endpoint }, "DELETE").catch(() => {}); await sub.unsubscribe(); }
  say("notifications off");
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
  if ($("#stack").hidden && invited) startCamera();
});
setInterval(() => { if (!document.hidden) refresh(); }, 30_000);

(async () => {
  await refresh();
  if (!invited) return;
  if (!feed.me.name) nameSheet(true);
  else sharedIn();
  startCamera();
  if (location.hash === "#stack" && feed.posts.some((p) => p.unseen)) { history.replaceState(null, "", "/"); openStack(); }
})();
