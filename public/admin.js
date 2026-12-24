// dropin admin: circles (who can send to and see whom); every live drop,
// with delete; comments, with delete; members.
// The API only answers for ADMIN_EMAILS (everyone else gets 404).

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function api(path, opts = {}) {
  const r = await fetch(`/api/${path}`, { credentials: "same-origin", ...opts });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || `error ${r.status}`), { status: r.status });
  return data;
}

let timer;
function say(text) {
  const s = $("#status");
  s.textContent = text; s.classList.add("show");
  clearTimeout(timer); timer = setTimeout(() => s.classList.remove("show"), 2500);
}

const when = (t) => new Date(t).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

function thumb(p) {
  if (p.kind === "photo") return `<img src="${esc(p.media)}" alt="" loading="lazy">`;
  if (p.kind === "video") return `<video src="${esc(p.media)}#t=0.1" muted playsinline preload="metadata"></video>`;
  if (p.kind === "song" && p.song?.image) return `<img src="${esc(p.song.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
  return esc(p.kind);
}
function what(p) {
  if (p.kind === "note") return esc(p.text);
  if (p.kind === "voice") return `voice note<audio src="${esc(p.media)}" controls preload="none"></audio>`;
  if (p.kind === "song") return `${esc(p.song?.title || "a song")}${p.song?.artists?.length ? ` · ${esc(p.song.artists.join(", "))}` : ""}`;
  return p.text ? esc(p.text) : `a ${p.kind}`;
}

async function load() {
  let data;
  try { data = await api("admin"); }
  catch (e) {
    $("#main").innerHTML = `<p class="muted">${e.status === 404 ? "This page is for admins. Add your email to ADMIN_EMAILS in the Worker's settings." : esc(e.message)}</p>`;
    return;
  }
  const { posts, members, circles, knocks = [] } = data;
  const inCircles = (email) => circles.filter((c) => c.members.some((m) => m.email === email)).map((c) => c.name);
  $("#main").innerHTML = `
    <h2>Circles <small>${circles.length}</small></h2>
    <p class="note">${circles.length
      ? "Circles are the guest list: only people in a circle (and admins) can get into dropin. A drop goes to one circle; people in more than one pick. Admins can send to any circle."
      : "No circles yet, so drops go to everyone and anyone who already uses dropin gets in. Once you make one, only people in a circle (and admins) get in, so add everyone right away."}</p>
    <ul class="circles">${circles.map((c) => `
      <li class="circle" data-circle="${esc(c.id)}">
        <div class="ch"><b>${esc(c.name)}</b><span><button type="button" class="act" data-ren>rename</button><button type="button" class="del" data-delcircle>delete</button></span></div>
        <ul class="people">${c.members.map((m) => `
          <li data-email="${esc(m.email)}"><span>${esc(m.name || m.email)}${m.name ? `<small>${esc(m.email)}</small>` : m.joined ? "" : `<small>hasn't opened dropin yet</small>`}</span><button type="button" class="del" data-out>remove</button></li>`).join("") || `<li class="muted">Nobody yet.</li>`}</ul>
        <form class="add" data-add><input type="email" list="known" placeholder="add by email" aria-label="Add someone to ${esc(c.name)} by email" required><button type="submit" class="act">add</button></form>
      </li>`).join("")}</ul>
    <form class="add" id="newCircle"><input type="text" maxlength="40" placeholder="new circle name" aria-label="New circle name" required><button type="submit" class="act">make circle</button></form>
    <datalist id="known">${members.map((m) => `<option value="${esc(m.email)}">${esc(m.name)}</option>`).join("")}${knocks.map((k) => `<option value="${esc(k.email)}">turned away</option>`).join("")}</datalist>
    ${knocks.length ? `
    <h2>Turned away <small>${knocks.length}</small></h2>
    <p class="note">Signed in, but not in a circle, so they only saw "not added yet". Add them to a circle to let them in.</p>
    <ul>${knocks.map((k) => `
      <li class="member knock" data-knock="${esc(k.email)}">
        <div>${esc(k.email)}<small>${k.tries} ${k.tries === 1 ? "try" : "tries"} · last ${when(k.last)}</small></div>
        <span class="kacts">${circles.length ? `<select aria-label="Circle for ${esc(k.email)}">${circles.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}</select><button type="button" class="act" data-letin>add</button>` : ""}<button type="button" class="del" data-forget>forget</button></span>
      </li>`).join("")}</ul>` : ""}

    <h2>Live drops <small>${posts.length}</small></h2>
    <p class="note">Deleting removes it for everyone, with its file, reactions and comments.</p>
    <ul>${posts.map((p) => `
      <li class="post" data-id="${esc(p.id)}">
        <div class="thumb">${thumb(p)}</div>
        <div>
          <div class="who">${esc(p.by.name)}<small>${esc(p.author)}${p.circle ? ` → ${esc(p.circle)}` : ""}</small></div>
          <div class="what">${what(p)}</div>
          <div class="meta">${when(p.created)} · seen by ${p.seenBy.length}/${p.seenBy.length + p.waitingOn.length}${Object.keys(p.reactions).length ? ` · ${Object.entries(p.reactions).map(([e, w]) => `${esc(e)}${w.length}`).join(" ")}` : ""}</div>
          ${p.comments.length ? `<ul class="comments">${p.comments.map((c) => `<li data-c="${c.id}"><b>${esc(c.name)}</b><span>${esc(c.text)}</span><button type="button" class="del" data-delc>delete</button></li>`).join("")}</ul>` : ""}
        </div>
        <button type="button" class="del" data-delp>delete</button>
      </li>`).join("") || `<li class="post muted">Nothing live right now.</li>`}</ul>

    <h2>Members <small>${members.length}</small></h2>
    <p class="note">${circles.length ? "To let someone go, take them out of every circle (or remove them here): they're out at once." : "Removing someone here keeps them out and stops drops going to them."}</p>
    <ul>${members.map((m) => `
      <li class="member" data-email="${esc(m.email)}">
        <div>${esc(m.name || "(no name yet)")}<small>${esc(m.email)} · last here ${when(m.last)}${circles.length ? ` · ${esc(inCircles(m.email).join(", ") || "in no circle")}` : ""}</small></div>
        <button type="button" class="del" data-delm>remove</button>
      </li>`).join("")}</ul>`;
}

$("#main").addEventListener("click", async (e) => {
  const b = e.target.closest("button");
  if (!b) return;
  try {
    if (b.matches("[data-delp]")) {
      if (!confirm("Delete this drop for everyone?")) return;
      await api(`posts/${b.closest("[data-id]").dataset.id}`, { method: "DELETE" });
      say("Drop deleted");
    } else if (b.matches("[data-delc]")) {
      if (!confirm("Delete this comment?")) return;
      await api(`admin/comments/${b.closest("[data-c]").dataset.c}`, { method: "DELETE" });
      say("Comment deleted");
    } else if (b.matches("[data-ren]")) {
      const li = b.closest("[data-circle]"), name = prompt("New name", li.querySelector("b").textContent);
      if (!name?.trim()) return;
      await api(`admin/circles/${li.dataset.circle}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: name.trim() }) });
      say("Renamed");
    } else if (b.matches("[data-delcircle]")) {
      const li = b.closest("[data-circle]");
      if (!confirm(`Delete the circle “${li.querySelector("b").textContent}”? Drops already sent stay with the people they went to.`)) return;
      await api(`admin/circles/${li.dataset.circle}`, { method: "DELETE" });
      say("Circle deleted");
    } else if (b.matches("[data-out]")) {
      const id = b.closest("[data-circle]").dataset.circle, email = b.closest("[data-email]").dataset.email;
      await api(`admin/circles/${id}/members/${encodeURIComponent(email)}`, { method: "DELETE" });
      say("Taken out of the circle");
    } else if (b.matches("[data-letin]")) {
      const li = b.closest("[data-knock]");
      await api(`admin/circles/${li.querySelector("select").value}/members/${encodeURIComponent(li.dataset.knock)}`, { method: "PUT" });
      say("Added: they're in");
    } else if (b.matches("[data-forget]")) {
      await api(`admin/knocks/${encodeURIComponent(b.closest("[data-knock]").dataset.knock)}`, { method: "DELETE" });
      say("Forgotten");
    } else if (b.matches("[data-delm]")) {
      const email = b.closest("[data-email]").dataset.email;
      if (!confirm(`Remove ${email} from dropin? They're taken out of every circle and can't get back in until you add them.`)) return;
      await api(`admin/members/${encodeURIComponent(email)}`, { method: "DELETE" });
      say("Removed");
    } else return;
    load();
  } catch (err) { say(err.message); }
});

$("#main").addEventListener("submit", async (e) => {
  e.preventDefault();
  const f = e.target, v = f.querySelector("input").value.trim();
  if (!v) return;
  try {
    if (f.id === "newCircle") {
      await api("admin/circles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: v }) });
      say("Circle made");
    } else {
      await api(`admin/circles/${f.closest("[data-circle]").dataset.circle}/members/${encodeURIComponent(v.toLowerCase())}`, { method: "PUT" });
      say("Added");
    }
    load();
  } catch (err) { say(err.message); }
});

load();
