// dropin admin: every live drop, with delete; comments, with delete; members.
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
  const { posts, members } = data;
  $("#main").innerHTML = `
    <h2>Live drops <small>${posts.length}</small></h2>
    <p class="note">Deleting removes it for everyone, with its file, reactions and comments.</p>
    <ul>${posts.map((p) => `
      <li class="post" data-id="${esc(p.id)}">
        <div class="thumb">${thumb(p)}</div>
        <div>
          <div class="who">${esc(p.by.name)}<small>${esc(p.author)}</small></div>
          <div class="what">${what(p)}</div>
          <div class="meta">${when(p.created)} · seen by ${p.seenBy.length}/${p.seenBy.length + p.waitingOn.length}${Object.keys(p.reactions).length ? ` · ${Object.entries(p.reactions).map(([e, w]) => `${esc(e)}${w.length}`).join(" ")}` : ""}</div>
          ${p.comments.length ? `<ul class="comments">${p.comments.map((c) => `<li data-c="${c.id}"><b>${esc(c.name)}</b><span>${esc(c.text)}</span><button type="button" class="del" data-delc>delete</button></li>`).join("")}</ul>` : ""}
        </div>
        <button type="button" class="del" data-delp>delete</button>
      </li>`).join("") || `<li class="post muted">Nothing live right now.</li>`}</ul>

    <h2>Members <small>${members.length}</small></h2>
    <p class="note">Removing someone here stops drops going to them. To keep them out, also take their email off the Access application.</p>
    <ul>${members.map((m) => `
      <li class="member" data-email="${esc(m.email)}">
        <div>${esc(m.name || "(no name yet)")}<small>${esc(m.email)} · last here ${when(m.last)}</small></div>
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
    } else if (b.matches("[data-delm]")) {
      const email = b.closest("[data-email]").dataset.email;
      if (!confirm(`Remove ${email} from dropin? Also remove them in Access.`)) return;
      await api(`admin/members/${encodeURIComponent(email)}`, { method: "DELETE" });
      say("Removed");
    } else return;
    load();
  } catch (err) { say(err.message); }
});

load();
