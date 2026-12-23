/* Birdboost admin: the Chat page (update 15). Chats, groups, reports and security.
   Uses the helpers in admin/index.html. Every action is checked again by the database. */
let chatSub = "chats", chatSec = null;
const WHO = [["all", "Everyone in the group"], ["mods", "Group admins and moderators"], ["admins", "Group admins only"]];
const chatRole = { admin: '<span class="pill g">Group admin</span>', mod: '<span class="pill blue">Moderator</span>', member: "" };
const crpc = async (fn, a) => ok(await db.rpc(fn, a));
function chatBadge() {
  if (!D.chat) return; const n = BBChat.unread() + D.chat.open_reports;
  document.querySelectorAll('.nav [data-tab="chat"]').forEach((a) => { let b = a.querySelector(".badge"); if (!n) { if (b) b.remove(); return; } if (!b) { b = document.createElement("b"); b.className = "badge"; a.appendChild(b); } b.textContent = n; });
}
async function chatReload() { D.chat = await crpc("admin_chat_groups"); if (tab === "chat") vChat(document.getElementById("view")); }

function vChat(v) {
  const rep = D.chat.open_reports;
  v.innerHTML = `<div class="tabs" role="tablist" style="margin-bottom:12px">${[["chats", "Chats"], ["groups", "Groups"], ["people", "People"], ["reports", "Reports" + (rep ? ` (${rep})` : "")], ["security", "Security"]].map(([k, n]) => `<button role="tab" data-cs="${k}" aria-selected="${chatSub === k}">${n}</button>`).join("")}</div><div id="cbox"></div>`;
  v.querySelectorAll("[data-cs]").forEach((b) => b.onclick = () => { chatSub = b.dataset.cs; vChat(v); });
  const box = v.querySelector("#cbox"); if (chatSub !== "chats") BBChat.unmount();
  ({ chats: (b) => { b.className = "chatadmin"; BBChat.mount(b); }, groups: chatGroups, people: chatPeople, reports: chatReports, security: chatSecurity }[chatSub])(box);
}

// ---------- groups ----------
function chatGroups(b) {
  const g = D.chat.groups, card = (x) => `<div class="card"><h3>${esc(x.icon || "")} ${esc(x.name)}</h3>${x.about ? `<p class="small mute">${esc(x.about)}</p>` : ""}
    <p class="small">${x.members.length} member${x.members.length === 1 ? "" : "s"}${x.auto_join ? " · new ambassadors join by themselves" : ""}${x.who_send !== "all" ? " · only " + (x.who_send === "admins" ? "group admins" : "admins and moderators") + " can send" : ""}</p>
    <div class="row"><button class="btn sm" data-mem="${x.id}">Members</button><button class="btn sm" data-ed="${x.id}">Edit</button><button class="btn sm${x.archived ? "" : " bad"}" data-ar="${x.id}">${x.archived ? "Reopen" : "Close group"}</button></div></div>`;
  const live = g.filter((x) => !x.archived), old = g.filter((x) => x.archived);
  b.innerHTML = `<div class="bar" style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:12px"><h2 style="margin:0">Groups</h2><button class="btn g" data-nw>+ New group</button></div>
    <p class="small mute">You can manage every group from here, but you can only read a group's messages if you're a member of it. When an admin joins a group, everyone in it sees that, and the admin can't read what was said before.</p>
    ${live.length ? `<div class="cards two">${live.map(card).join("")}</div>` : '<div class="empty">No groups yet. Start with one for all ambassadors.</div>'}${old.length ? `<h3 style="margin:22px 0 10px">Closed groups</h3><div class="cards two">${old.map(card).join("")}</div>` : ""}`;
  b.querySelector("[data-nw]").onclick = () => groupForm(null);
  b.querySelectorAll("[data-ed]").forEach((x) => x.onclick = () => groupForm(byId(g, x.dataset.ed)));
  b.querySelectorAll("[data-mem]").forEach((x) => x.onclick = () => groupMembers(x.dataset.mem));
  b.querySelectorAll("[data-ar]").forEach((x) => x.onclick = async () => { const q = byId(g, x.dataset.ar); if (!q.archived && !confirm(`Close “${q.name}”? Members can still read it, but nobody can send messages until you reopen it.`)) return;
    await busy(x, () => crpc("admin_chat_group_save", { p_id: q.id, p: { archived: !q.archived } }), q.archived ? "Group reopened" : "Group closed"); chatReload(); });
}
const GROUP_IDEAS = ["General Ambassadors", "Zimbabwe Ambassadors", "Outreach Team", "Media Team", "Leadership", "New Ambassadors", "Regional Team", "Event Team"];
function groupForm(g) {
  const sel = (k, l, d) => `<label>${l}<select name="${k}">${WHO.map(([v, n]) => `<option value="${v}"${((g && g[k]) || d) === v ? " selected" : ""}>${n}</option>`).join("")}</select></label>`;
  openDlg(g ? "Edit group" : "New group", `<form id="gf"><label>Group name *<input name="gname" maxlength="60" required list="gideas" value="${esc(g ? g.name : "")}" placeholder="e.g. General Ambassadors"></label><datalist id="gideas">${GROUP_IDEAS.map((x) => `<option value="${x}">`).join("")}</datalist>
    <label>What it's for<textarea name="about" maxlength="400">${esc(g ? g.about || "" : "")}</textarea></label>
    <div class="grid2"><label>Icon<input name="icon" maxlength="8" value="${esc(g ? g.icon || "" : "")}" placeholder="An emoji, e.g. 📣"></label><label>Or a picture<input name="pic" type="file" accept="image/*"></label>
    ${sel("who_send", "Who can send messages", "all")}${sel("who_add", "Who can add people", "admins")}${sel("who_edit", "Who can change the name and picture", "admins")}</div>
    <label class="check"><input type="checkbox" name="share_history"${!g || g.share_history ? " checked" : ""}> Ambassadors added later can read earlier messages</label>
    <label class="check"><input type="checkbox" name="auto_join"${g && g.auto_join ? " checked" : ""}> Add new ambassadors by themselves when they set up chat</label>
    ${g ? "" : '<label class="check"><input type="checkbox" name="everyone"> Add all active ambassadors now</label>'}
    <button class="btn g">${g ? "Save" : "Create group"}</button></form>`);
  const f = document.getElementById("gf"), e = f.elements;
  f.onsubmit = async (ev) => { ev.preventDefault();
    let id; await busy(f.querySelector("button"), async () => {
      const p = { name: e.gname.value, about: e.about.value, icon: e.icon.value, who_send: e.who_send.value, who_add: e.who_add.value, who_edit: e.who_edit.value, share_history: e.share_history.checked, auto_join: e.auto_join.checked };
      if (e.pic.files[0]) p.image = await BBChat.groupImage(e.pic.files[0]);
      id = (await crpc("admin_chat_group_save", { p_id: g ? g.id : null, p })).id;
      if (e.everyone && e.everyone.checked) await crpc("admin_chat_members", { p_conv: id, p_add: D.chat.people.filter((x) => !x.team).map((x) => x.key) });
    }, g ? "Group saved" : "Group created");
    await chatReload(); if (!g) groupMembers(id); else dlg.close(); };
}
function groupMembers(id) {
  const g = byId(D.chat.groups, id); if (!g) return; const inIt = new Set(g.members.map((m) => m.team ? "u:" + m.id : "a:" + m.amb)), rest = D.chat.people.filter((p) => !inIt.has(p.key));
  openDlg(g.name, `${g.members.length ? `<div class="who">${g.members.map((m) => `<div><span>${esc(m.name)} ${m.team ? '<span class="pill">Birdboost</span>' : ""} ${chatRole[m.role]}${m.ready ? "" : ' <span class="small mute">hasn\'t set up chat yet</span>'}</span>${g.archived ? "" : `<span class="row"><select data-role="${m.id}" aria-label="Role of ${esc(m.name)}" style="width:auto;margin:0">${[["member", "Member"], ["mod", "Moderator"], ["admin", "Group admin"]].map(([v, n]) => `<option value="${v}"${m.role === v ? " selected" : ""}>${n}</option>`).join("")}</select><button class="btn sm bad" data-rmv="${m.id}">Remove</button></span>`}</div>`).join("")}</div>` : '<p class="mute">Nobody is in this group yet.</p>'}
    <p class="small mute" style="margin-top:10px"><b>Group admins</b> add and remove people, choose moderators and delete messages. <b>Moderators</b> delete messages and pause someone's messages.</p>
    ${g.archived ? "" : `<h3 style="margin-top:18px">Add people</h3>${rest.length ? `<form id="ga"><label class="check"><input type="checkbox" id="gall"> Choose everyone</label>${rest.map((p) => `<label class="check"><input type="checkbox" name="k" value="${esc(p.key)}"${p.team ? "" : " data-amb"}> ${esc(p.name)}${p.team ? " (Birdboost)" : p.city ? ` <span class="mute small">${esc(p.city)}</span>` : ""}</label>`).join("")}<button class="btn g">Add</button></form>` : '<p class="mute">Everyone is already in.</p>'}`}`);
  const body = document.getElementById("dlgBody"), again = async () => { await chatReload(); groupMembers(id); };
  body.querySelectorAll("[data-role]").forEach((s) => s.onchange = async () => { await busy(null, () => crpc("admin_chat_members", { p_conv: id, p_role_user: s.dataset.role, p_role: s.value }), "Role saved").catch(() => {}); again(); });
  body.querySelectorAll("[data-rmv]").forEach((x) => x.onclick = async () => { if (!confirm("Remove this person from the group?")) return; await busy(x, () => crpc("admin_chat_members", { p_conv: id, p_remove: x.dataset.rmv }), "Removed"); again(); });
  const f = document.getElementById("ga"); if (!f) return;
  document.getElementById("gall").onchange = (e) => f.querySelectorAll("[data-amb]").forEach((c) => { c.checked = e.target.checked; });
  f.onsubmit = async (e) => { e.preventDefault(); const k = [...f.querySelectorAll("[name=k]:checked")].map((c) => c.value); if (!k.length) return toast("Tick at least one person", 1); await busy(f.querySelector("button"), () => crpc("admin_chat_members", { p_conv: id, p_add: k }), "Added"); again(); };
}

// ---------- people ----------
function chatPeople(b) {
  const owner = me && me.role === "owner", S = D.chat.settings || {};
  b.innerHTML = `<h2>People</h2><p class="small mute">Under-18s can only have private chats with the Birdboost team, unless an owner changes it here. Age comes from their application.</p>
    <div class="tablewrap"><table><thead><tr><th>Name</th><th>Chat</th><th>Private chats with</th><th></th></tr></thead><tbody>${D.chat.people.filter((p) => !p.team).map((p) => `<tr><td class="lead"><b>${esc(p.name)}</b>${p.minor ? ' <span class="pill warn">Under 18</span>' : ""}</td><td>${p.ready ? "Set up" : '<span class="mute">Not set up yet</span>'}</td>
      <td>${p.id && owner ? `<select data-dm="${p.id}" aria-label="Private chats for ${esc(p.name)}" style="margin:0">${[["", "Automatic"], ["all", "Everyone"], ["admins", "Birdboost team only"], ["off", "Nobody"]].map(([v, n]) => `<option value="${v}"${(p.dm || "") === v ? " selected" : ""}>${n}</option>`).join("")}</select>` : esc({ all: "Everyone", admins: "Birdboost team only", off: "Nobody" }[p.dm] || "Automatic")}</td>
      <td class="acts">${p.ready ? `<button class="btn sm" data-ea="${p.id}">Log out everywhere</button>${owner ? ` <button class="btn sm bad" data-rs="${p.id}">Reset chat</button>` : ""}` : ""}</td></tr>`).join("")}</tbody></table></div>
    ${owner ? `<form class="card" id="cset" style="margin-top:22px"><h3>Chat settings (owners only)</h3>${[["enabled", "Chat is switched on"], ["dm_enabled", "Ambassadors can message each other privately"], ["files_enabled", "Photos and PDFs can be sent"], ["protect_minors", "Under-18s can only message the Birdboost team privately"]].map(([k, l]) => `<label class="check"><input type="checkbox" name="${k}"${S[k] ? " checked" : ""}> ${l}</label>`).join("")}
      <label>Log people out of chat after (days)<input name="session_days" type="number" min="1" max="90" value="${esc(S.session_days || 30)}"></label><button class="btn g sm">Save chat settings</button></form>` : ""}`;
  labelTables(b);
  b.querySelectorAll("[data-dm]").forEach((s) => s.onchange = async () => { await busy(null, () => crpc("admin_chat_do", { p_do: "dm_mode", p_id: s.dataset.dm, p_value: s.value }), "Saved").catch(() => {}); chatReload(); });
  b.querySelectorAll("[data-ea]").forEach((x) => x.onclick = async () => { if (confirm("Log this person out of chat on all their devices? They can log back in with their chat password.")) busy(x, () => crpc("admin_chat_do", { p_do: "end_all", p_id: x.dataset.ea }), "Logged out everywhere"); });
  b.querySelectorAll("[data-rs]").forEach((x) => x.onclick = async () => { const p = D.chat.people.find((y) => y.id === x.dataset.rs);
    if (!confirm(`Reset ${p.name}'s chat?\n\nOnly do this if they've lost BOTH their chat password and recovery code, and you've spoken to them yourself. They choose a new password, and can never read their old messages again. The people they chat with are told.`)) return;
    await busy(x, () => crpc("admin_chat_do", { p_do: "reset", p_id: p.id }), "Chat reset. They can set it up again now."); chatReload(); });
  const f = b.querySelector("#cset"); if (f) f.onsubmit = async (e) => { e.preventDefault(); const p = { session_days: +f.session_days.value || 30 }; ["enabled", "dm_enabled", "files_enabled", "protect_minors"].forEach((k) => { p[k] = f.elements[k].checked; });
    await busy(f.querySelector("button"), () => crpc("admin_chat_settings", { p }), "Chat settings saved"); chatReload(); };
}

// ---------- reports ----------
const REASON = { harassment: "Bullying or harassment", unsafe: "Feels unsafe", inappropriate: "Inappropriate messages or photos", spam: "Spam or scam", other: "Something else" };
async function chatReports(b) {
  b.innerHTML = '<span class="spin"></span>'; try { chatSec = await crpc("admin_chat_security"); } catch (e) { b.innerHTML = `<p class="mute">${esc(errText(e))}</p>`; return; } if (!b.isConnected) return;
  b.innerHTML = `<h2>Reports</h2><p class="small mute">You only see what the person reporting chose to share. It's their copy, so talk to both people before you act.${BBChat.ready() ? "" : " <b>Unlock your own chat under Chats first to read what was shared.</b>"}</p>
    <div class="cards">${chatSec.reports.map((r) => { const o = r.cipher ? BBChat.openReport(r) : null; return `<div class="card"><h3>${esc(REASON[r.reason])}</h3><p class="small">${esc(r.reporter)} reported <b>${esc(r.reported)}</b> · ${esc(r.where || "")} · ${fmt(r.at)} ${r.status === "open" ? '<span class="pill warn">Open</span>' : '<span class="pill">Closed</span>'}</p>
      ${o ? `${o.note ? `<p>${esc(o.note)}</p>` : ""}${(o.ms || []).length ? `<details><summary>Shared messages (${o.ms.length})</summary>${o.ms.map((m) => `<p class="small"><b>${esc(m.who)}</b> <span class="mute">${esc(fmt(m.at))}</span><br>${esc(m.t)}${m.f ? " [file]" : ""}</p>`).join("")}</details>` : ""}` : `<p class="small mute">${!r.cipher ? "Nothing extra was shared." : r.sealed ? "Unlock your chat to read this." : "This was sent before you set up your chat, so another admin has to read it."}</p>`}
      ${r.status === "open" ? `<div class="row"><button class="btn sm" data-cl="${r.id}">Mark as dealt with</button></div>` : ""}</div>`; }).join("") || '<div class="empty">No reports.</div>'}</div>`;
  b.querySelectorAll("[data-cl]").forEach((x) => x.onclick = async () => { await busy(x, () => crpc("admin_chat_do", { p_do: "close_report", p_id: x.dataset.cl }), "Closed"); chatReload(); });
}

// ---------- security ----------
const LOGW = { login: "Logged in", setup: "Set up chat", recovered: "Used recovery code", logout: "Logged out", session_ended: "Ended other devices", sessions_ended_by_admin: "Logged out by an admin", password_changed: "Changed chat password or recovery code", chat_reset: "Chat reset by an owner",
  login_failed: "Wrong chat password", login_locked: "Locked out after wrong tries", group_created: "Created group", group_edited: "Edited group", group_rules_changed: "Changed group rules", group_member_added: "Added to group", group_member_removed: "Removed from group", group_member_left: "Left group", group_role_changed: "Changed role", group_member_silenced: "Paused or allowed messages", group_archived: "Closed group", group_reopened: "Reopened group", message_removed: "Removed a message",
  denied_conversation: "Tried to open a chat they're not in", denied_group_action: "Tried something their role doesn't allow", denied_file: "Tried to open a file that isn't theirs", denied_session: "Tried to end someone else's session", unknown_session: "Made-up chat session used", ended_session_used: "Ended session used again", admin_session_without_login: "Admin chat used without an admin login", rate_limited: "Too many requests", bad_key: "Received a wrong key", report: "Reported someone", storage_full: "File storage is full", chat_settings_changed: "Changed chat settings" };
async function chatSecurity(b) {
  b.innerHTML = '<span class="spin"></span>'; try { chatSec = await crpc("admin_chat_security"); } catch (e) { b.innerHTML = `<p class="mute">${esc(errText(e))}</p>`; return; } if (!b.isConnected) return;
  const s = chatSec, c = s.counts, line = (l) => `<tr><td>${fmt(l.at)}</td><td class="lead">${esc(LOGW[l.kind] || l.kind)}</td><td>${esc(l.who || "Unknown")}</td><td>${esc([l.target, l.kind.startsWith("denied_conv") ? "" : l.detail].filter(Boolean).join(" · "))}</td><td>${esc(l.net || "")}</td></tr>`;
  const tbl = (t, rows, empty, open) => `<details class="card" style="margin-bottom:12px"${open ? " open" : ""}><summary><b>${t}</b> <span class="mute small">${rows.length}</span></summary>${rows.length ? `<div class="tablewrap" style="margin-top:10px"><table><thead><tr><th>When</th><th>What</th><th>Who</th><th>Details</th><th>Network</th></tr></thead><tbody>${rows.map(line).join("")}</tbody></table></div>` : `<p class="mute small">${empty}</p>`}</details>`;
  b.innerHTML = `<h2>Chat security</h2><div class="stats">${[[c.sessions, "devices logged in"], [c.online, "online now"], [c.failed_24h, "wrong chat passwords, 24h"], [c.wrong_codes_24h, "wrong access codes, 24h"], [c.alerts_24h, "alerts, 24h"], [c.files_mb + " MB", "of 238 MB files used"]].map(([n, l]) => `<div class="stat"><b>${n}</b><span>${l}</span></div>`).join("")}</div>
    <p class="small mute">This page never shows message contents. Network addresses are shortened for privacy.</p>
    ${tbl("Security alerts and suspicious attempts", s.alerts, "Nothing suspicious.", true)}
    <details class="card" style="margin-bottom:12px" open><summary><b>Devices logged in to chat</b> <span class="mute small">${s.sessions.length}</span></summary><div class="tablewrap" style="margin-top:10px"><table><thead><tr><th>Who</th><th>Device</th><th>Last used</th><th>Logged in</th><th>Network</th><th></th></tr></thead><tbody>${s.sessions.map((x) => `<tr><td class="lead">${esc(x.name)}</td><td>${esc(x.device)}</td><td>${fmt(x.seen)}</td><td>${fmt(x.created)}</td><td>${esc(x.net || "")}</td><td class="acts"><button class="btn sm bad" data-es="${x.id}">Log out</button></td></tr>`).join("")}</tbody></table></div></details>
    ${tbl("Wrong passwords", s.failed, "No wrong passwords.")}${tbl("Logins", s.logins, "No logins yet.")}${tbl("Group changes", s.groups, "No changes yet.")}
    <details class="card"><summary><b>Admin page logins still open</b> <span class="mute small">${s.admin_logins.length}</span></summary>${s.admin_logins.map((a) => `<p class="small">${esc(a.email)} · since ${fmt(a.created)}</p>`).join("")}</details>`;
  labelTables(b);
  b.querySelectorAll("[data-es]").forEach((x) => x.onclick = async () => { if (!confirm("Log this device out of chat?")) return; await busy(x, () => crpc("admin_chat_do", { p_do: "end_session", p_id: x.dataset.es }), "Logged out"); chatSecurity(b); });
}
