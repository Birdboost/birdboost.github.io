/* Flock admin: personal invitations (birdboost.github.io/invite/<name>).
   Loaded by index.html, and uses its helpers (db, D, TABS, esc, ok, busy, toast, openDlg, fmt, refresh, render).
   Switches itself on once portal-setup/update-07-invites.sql has been run. */
let invitesReady = false, invFilter = "all";
const INVITE_BASE = new URL("../../invite/", location.href).href;
const inviteLink = (slug) => INVITE_BASE + slug;
const INV_STATUS = {
  draft: ["Draft", ""], sent: ["Sent", "blue"], opened: ["Opened", "warn"], applied: ["Applied", "g"], closed: ["Closed", "bad"],
};
const invPill = (s) => { const [l, c] = INV_STATUS[s] || [s, ""]; return `<span class="pill ${c}">${esc(l)}</span>`; };
const slugify = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
const SEND_TEXT = "Hi {first}! We've put together a personal invitation for you to apply to The Flock, the Birdboost ambassador community. Have a look: {link}";

async function loadInvites() {
  const r = await db.from("invites").select("*").order("created_at", { ascending: false });
  invitesReady = !r.error;
  D.invites = invitesReady ? r.data || [] : [];
  if (invitesReady && !TABS.some(([k]) => k === "invites")) {
    const i = TABS.findIndex(([k]) => k === "apps");
    TABS.splice(i >= 0 ? i + 1 : 1, 0, ["invites", "Invitations"]);
  }
}
function invPage() { try { return JSON.parse(D.settings.invite_page || "null") || {}; } catch (e) { return {}; } }
function sendText(inv) {
  const t = invPage().send_text || SEND_TEXT;
  return t.replace(/\{first\}/g, String(inv.name || "").split(" ")[0]).replace(/\{name\}/g, inv.name || "").replace(/\{link\}/g, inviteLink(inv.slug));
}
async function markSent(inv) {
  if (inv.status !== "draft") return;
  const r = await db.from("invites").update({ status: "sent", sent_at: new Date().toISOString() }).eq("id", inv.id);
  if (!r.error) { inv.status = "sent"; inv.sent_at = new Date().toISOString(); }
}
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); return true; } catch (e) {
    const a = document.createElement("textarea"); a.value = t; document.body.appendChild(a); a.select(); let k = false; try { k = document.execCommand("copy"); } catch (e2) {} a.remove(); return k;
  }
}

function vInvites(v) {
  const L = D.invites || [];
  const n = (s) => L.filter((x) => x.status === s).length;
  const opened = L.filter((x) => x.open_count > 0).length;
  const list = L.filter((x) => invFilter === "all" || x.status === invFilter);
  v.innerHTML = `<div class="bar"><h2>Invitations</h2><div class="row"><button class="btn" id="invpage">Page wording</button><button class="btn g" id="invadd">+ New invitation</button></div></div>
    <p class="mute">Each invitation gets its own link, like <b>${esc(INVITE_BASE)}john</b>. The page greets them by name and leads to the application form. You'll see here when they open it and when they apply.</p>
    <div class="kpis"><div class="kpi"><b>${L.length}</b><span>invitations</span></div><div class="kpi"><b>${opened}</b><span>opened</span></div><div class="kpi"><b>${n("applied")}</b><span>applied</span></div></div>
    <div class="row" role="group" aria-label="Show" style="margin:12px 0">${[["all", "All"], ["draft", "Draft"], ["sent", "Sent"], ["opened", "Opened"], ["applied", "Applied"], ["closed", "Closed"]].map(([k, l]) => `<button class="chip" data-if="${k}" aria-pressed="${invFilter === k}">${l}${k !== "all" && n(k) ? ` (${n(k)})` : ""}</button>`).join("")}</div>
    ${list.length ? `<div class="cards two">${list.map((x) => `<article class="card">
      <div class="row" style="justify-content:space-between"><h3>${esc(x.name)}</h3>${invPill(x.status)}</div>
      <p class="small"><a href="${esc(inviteLink(x.slug))}?preview" target="_blank" rel="noopener">${esc(inviteLink(x.slug))}</a></p>
      ${x.message ? `<p class="small mute">“${esc(x.message)}”${x.inviter ? ` · ${esc(x.inviter)}` : ""}</p>` : x.inviter ? `<p class="small mute">From ${esc(x.inviter)}</p>` : ""}
      <p class="small mute">${[x.sent_at && "Sent " + fmt(x.sent_at, false), x.open_count ? `Opened ${x.open_count === 1 ? "once" : x.open_count + " times"}, last ${fmt(x.last_opened_at)}` : x.status !== "draft" && "Not opened yet", x.applied_at && "Applied " + fmt(x.applied_at, false)].filter(Boolean).join(" · ") || "Not sent yet"}</p>
      ${x.note ? `<p class="small"><b>Note:</b> ${esc(x.note)}</p>` : ""}
      <div class="row"><button class="btn g sm" data-iwa="${x.id}">Send on WhatsApp</button><button class="btn sm" data-icopy="${x.id}">Copy link</button>
        <a class="btn sm" href="${esc(inviteLink(x.slug))}?preview" target="_blank" rel="noopener">Preview</a><button class="btn sm" data-iedit="${x.id}">Edit</button></div></article>`).join("")}</div>`
    : `<div class="empty"><h3>${L.length ? "Nothing here" : "No invitations yet"}</h3><p>Press “+ New invitation”, type the person's name, and you'll get their personal link to send.</p></div>`}`;
  v.querySelector("#invadd").onclick = () => editInvite(null);
  v.querySelector("#invpage").onclick = editInvitePage;
  v.querySelectorAll("[data-if]").forEach((b) => b.onclick = () => { invFilter = b.dataset.if; render(); });
  v.querySelectorAll("[data-iedit]").forEach((b) => b.onclick = () => editInvite(byId(L, b.dataset.iedit)));
  v.querySelectorAll("[data-icopy]").forEach((b) => b.onclick = async () => {
    const x = byId(L, b.dataset.icopy);
    toast(await copyText(inviteLink(x.slug)) ? "Link copied. Paste it in a message." : "Couldn't copy. Press and hold the link to copy it.");
    await markSent(x); render();
  });
  v.querySelectorAll("[data-iwa]").forEach((b) => b.onclick = async () => {
    const x = byId(L, b.dataset.iwa);
    const num = String(x.phone || "").replace(/\D/g, "").replace(/^0/, "263");
    window.open("https://wa.me/" + num + "?text=" + encodeURIComponent(sendText(x)), "_blank", "noopener");
    await markSent(x); render();
  });
}

function editInvite(x) {
  const isNew = !x; x = x || { status: "draft", inviter: invPage().inviter || "" };
  openDlg(isNew ? "New invitation" : "Edit invitation", `<form id="invf">
    <div class="grid2">
      <label>Their name *<input name="name" required maxlength="60" value="${esc(x.name || "")}" placeholder="e.g. John"><span class="hint">Shown big on the page: “John, you've been personally invited.”</span></label>
      <label>Link name *<input name="slug" required maxlength="40" value="${esc(x.slug || "")}" placeholder="john"><span class="hint" id="slughint">${esc(INVITE_BASE)}<b>${esc(x.slug || "john")}</b></span></label>
      <label style="grid-column:1/-1">Personal message (optional)<textarea name="message" maxlength="600" placeholder="e.g. We've loved watching your fits at church on Sundays. We think you'd bring something special to the Flock.">${esc(x.message || "")}</textarea><span class="hint">Shown as a short note on their page. Keep it real: it's an invitation to apply, not a place.</span></label>
      <label>From (optional)<input name="inviter" maxlength="60" value="${esc(x.inviter || "")}" placeholder="e.g. Nadal, Birdboost"><span class="hint">Signs the message and the invitation card.</span></label>
      <label>Their WhatsApp number (optional)<input name="phone" type="tel" value="${esc(x.phone || "")}" placeholder="+263 77 123 4567"><span class="hint">So “Send on WhatsApp” opens their chat. Only admins see it.</span></label>
      <label>Status<select name="status">${Object.entries(INV_STATUS).map(([k, [l]]) => `<option value="${k}"${x.status === k ? " selected" : ""}>${l}</option>`).join("")}</select><span class="hint">Changes on its own when you send it, they open it, or they apply. “Closed” turns the link into the general invitation.</span></label>
      <label>Note (only admins see this)<input name="note" value="${esc(x.note || "")}" placeholder="e.g. Met at the youth night"></label>
    </div>
    <div class="row" style="justify-content:space-between;margin-top:6px">${isNew ? "<span></span>" : `<button type="button" class="btn bad sm" id="invdel">Delete</button>`}<button class="btn g">${isNew ? "Create invitation" : "Save"}</button></div></form>`);
  const f = document.getElementById("invf");
  let slugTouched = !isNew;
  const hint = () => { document.getElementById("slughint").innerHTML = esc(INVITE_BASE) + "<b>" + esc(f.slug.value || "john") + "</b>"; };
  f.name.oninput = () => { if (!slugTouched) { let s = slugify(f.name.value.split(" ")[0]); const taken = new Set((D.invites || []).map((i) => i.slug)); if (taken.has(s)) { let k = 2; while (taken.has(s + "-" + k)) k++; s = s + "-" + k; } f.slug.value = s; hint(); } };
  f.slug.oninput = () => { slugTouched = true; hint(); };
  f.slug.onblur = () => { f.slug.value = slugify(f.slug.value); hint(); };
  const del = document.getElementById("invdel");
  if (del) del.onclick = async () => { if (!confirm(`Delete the invitation for ${x.name}? Their link will show the general invitation instead.`)) return;
    await busy(del, async () => ok(await db.from("invites").delete().eq("id", x.id)), "Deleted"); dlg.close(); refresh(); };
  f.onsubmit = async (e) => {
    e.preventDefault();
    const row = { name: f.name.value.trim(), slug: slugify(f.slug.value), message: f.message.value.trim() || null, inviter: f.inviter.value.trim() || null,
      phone: f.phone.value.trim() || null, status: f.status.value, note: f.note.value.trim() || null };
    if (row.slug.length < 2) { toast("Give the link a name of at least 2 letters, like john.", 1); return; }
    if (row.status === "sent" && !x.sent_at) row.sent_at = new Date().toISOString();
    try {
      await busy(f.querySelector("button.g"), async () => ok(isNew ? await db.from("invites").insert(row) : await db.from("invites").update(row).eq("id", x.id)), isNew ? "Invitation created" : "Saved");
    } catch (err) { if (/duplicate|unique/i.test(err.message || "")) toast("Another invitation already uses that link name. Try adding a letter, like john-m.", 1); return; }
    dlg.close(); await refresh();
    if (isNew) { const made = (D.invites || []).find((i) => i.slug === row.slug); if (made) inviteReady(made); }
  };
}

// After creating one: the link, ready to send.
function inviteReady(x) {
  openDlg("Invitation ready", `<p>Here's ${esc(x.name.split(" ")[0])}'s personal link:</p>
    <p class="card small" style="word-break:break-all"><b>${esc(inviteLink(x.slug))}</b></p>
    <div class="row"><button class="btn g" id="rwa">Send on WhatsApp</button><button class="btn" id="rcopy">Copy link</button><a class="btn" href="${esc(inviteLink(x.slug))}?preview" target="_blank" rel="noopener">Preview</a></div>`);
  document.getElementById("rwa").onclick = async () => { const num = String(x.phone || "").replace(/\D/g, "").replace(/^0/, "263");
    window.open("https://wa.me/" + num + "?text=" + encodeURIComponent(sendText(x)), "_blank", "noopener"); await markSent(x); render(); };
  document.getElementById("rcopy").onclick = async () => { toast(await copyText(inviteLink(x.slug)) ? "Link copied" : "Couldn't copy", 0); await markSent(x); render(); };
}

// The wording on the invitation page. Empty boxes use the wording built into the page.
async function editInvitePage() {
  const P = invPage();
  const DEF = await new Promise((res) => {
    if (window.BB_INVITE) return res(window.BB_INVITE);
    const s = document.createElement("script"); s.src = INVITE_BASE + "config.js"; s.onload = () => res(window.BB_INVITE || {}); s.onerror = () => res({}); document.head.appendChild(s);
  });
  const asLines = (v) => Array.isArray(v) ? v.map((x) => Array.isArray(x) ? (x[1] ? x[0] + " | " + x[1] : x[0]) : x).join("\n") : String(v || "");
  const val = (k, d) => P[k] != null && P[k] !== "" ? asLines(P[k]) : asLines(d);
  const F = [
    ["apply_url", "Application link", "input", DEF.APPLY_URL, "Where “Apply to become an ambassador” goes. Leave as is to use the Join the Flock form."],
    ["inviter", "Default sign-off", "input", DEF.DEFAULT_INVITER, "Used when an invitation doesn't say who it's from."],
    ["intro", "Opening line (under their name)", "textarea", DEF.INTRO, ""],
    ["why", "Why you?", "textarea", DEF.WHY, ""],
    ["role", "What an ambassador does", "textarea", DEF.ROLE, "One per line: Title | what it means"],
    ["more", "This is more than a title", "textarea", DEF.MORE, "One per line: Title | short line"],
    ["expect", "What ambassadors can expect", "textarea", DEF.EXPECT, "One per line: Title | short line. Don't promise payment or free products unless they're really part of the programme."],
    ["who", "Who we're looking for", "textarea", DEF.WHO, "One per line."],
    ["share_text", "“Invite a friend” message", "textarea", DEF.SHARE_TEXT, "{brand} and {link} are filled in automatically."],
    ["send_text", "Your WhatsApp message when sending an invitation", "textarea", SEND_TEXT, "{first} is their first name, {link} their personal link."],
  ];
  openDlg("Invitation page wording", `<form id="ipf"><p class="small mute">Changes show on every invitation as soon as you save.</p>
    ${F.map(([k, l, t, d, h]) => `<label>${esc(l)}${t === "input" ? `<input name="${k}" value="${esc(val(k, d))}">` : `<textarea name="${k}" rows="${["role", "more", "expect", "who"].includes(k) ? 8 : 3}">${esc(val(k, d))}</textarea>`}${h ? `<span class="hint">${esc(h)}</span>` : ""}</label>`).join("")}
    <div class="row" style="justify-content:space-between"><button type="button" class="btn sm" id="ipreset">Go back to the original wording</button><button class="btn g">Save wording</button></div></form>`);
  const f = document.getElementById("ipf");
  const save = async (value, btn, msg) => { await busy(btn, async () => ok(await db.from("settings").upsert([{ key: "invite_page", value }])), msg); dlg.close(); refresh(); };
  document.getElementById("ipreset").onclick = (e) => { if (confirm("Go back to the original wording on the invitation page?")) save(null, e.currentTarget, "Original wording back"); };
  f.onsubmit = (e) => {
    e.preventDefault();
    const out = {};
    for (const [k, , , d] of F) { const v = f.elements[k].value.trim(); if (v && v !== asLines(d).trim()) out[k] = v; }
    if (out.apply_url && !/^(https:\/\/|\/|\.\.\/)/.test(out.apply_url)) { toast("The application link should start with https://", 1); return; }
    save(Object.keys(out).length ? JSON.stringify(out) : null, f.querySelector("button.g"), "Wording saved");
  };
}
