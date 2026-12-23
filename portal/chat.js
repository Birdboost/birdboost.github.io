/* =====================================================================
   Birdboost chat. Used by the ambassador portal and the admin page.

   Messages are encrypted here, on the person's own device, with libsodium
   (a well-known, independently audited library, in assets/vendor/).
   Nothing in this file invents its own encryption:
     chat password  -> Argon2id
     key exchange   -> X25519 sealed boxes
     messages/files -> XChaCha20-Poly1305
     signatures     -> Ed25519
   The database only ever receives scrambled text. Message text is never put
   in web addresses, localStorage, the console or error reports.
   ===================================================================== */
(() => {
  "use strict";
  let sod = null, O = null, root = null;
  const LIB = new URL("../assets/vendor/libsodium-0.9.0/sodium.js", document.currentScript.src).href;
  const S = { view: "load", convs: [], cur: null, detail: {}, msgs: {}, keys: {}, out: [], drafts: {}, reply: null, typing: {}, files: {}, pins: {}, q: "", tab: "all", live: false };

  // ---------- small helpers ----------
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const $ = (q, el = root) => el && el.querySelector(q);
  const $$ = (q, el = root) => el ? [...el.querySelectorAll(q)] : [];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const svg = (p) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
  const I = {
    back: svg('<path d="M15 5l-7 7 7 7"/>'), send: svg('<path d="M4 12l16-8-6 16-3-7z"/>'), clip: svg('<path d="M20 11.5l-8.4 8.4a5 5 0 01-7-7l8.8-8.8a3.4 3.4 0 014.8 4.8l-8.8 8.7a1.7 1.7 0 01-2.4-2.4l7.8-7.8"/>'),
    lock: svg('<rect x="5" y="11" width="14" height="9"/><path d="M8 11V8a4 4 0 018 0v3"/>'), dots: svg('<path d="M12 5v.01M12 12v.01M12 19v.01" stroke-width="3"/>'),
    shield: svg('<path d="M12 3l8 3v6c0 4.5-3.3 7.7-8 9-4.7-1.3-8-4.5-8-9V6z"/>'), plus: svg('<path d="M12 5v14M5 12h14"/>'), mute: svg('<path d="M4 9v6h4l5 4V5L8 9zM17 9l4 6M21 9l-4 6"/>'), doc: svg('<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>'),
    reply: svg('<path d="M9 7L4 12l5 5"/><path d="M4 12h10a6 6 0 016 6"/>'), search: svg('<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>'),
  };
  const ERR = {
    wrong_password: "That chat password isn't right. Try again.", chat_locked: "Too many wrong tries. Wait 15 minutes, then try again.", wrong_recovery: "That recovery code isn't right. Check each letter.",
    chat_off: "Chat is switched off right now. Check back soon.", dm_not_allowed: "You can't send private messages to this person.", cannot_send: "You can't send messages in this group.",
    slow_down: "That's a lot at once. Wait a little, then try again.", archived: "This group is closed.", too_big: "That file is too big. The limit is 3 MB.", bad_file: "That file can't be sent. Use a photo or a PDF.",
    unsafe_pdf: "That PDF contains scripts or hidden files, so it can't be sent.", storage_full: "There's no room for more files right now. Tell a Birdboost admin.", files_off: "Sending files is switched off right now.", not_allowed: "You're not allowed to do that in this group.",
    not_found: "That isn't available any more.", key_changed: "Security warning: this person's keys don't match. Don't send anything private. Tell a Birdboost admin.", name_needed: "Type the name people should see.",
    group_name: "Give the group a name of 2 to 60 letters.", bad_image: "That picture couldn't be used. Try another one.", already_set_up: "Chat is already set up. Log in with your chat password.", not_admin: "Your admin login has ended. Log in again.",
    no_chat: "Chat isn't switched on yet. A Birdboost admin needs to finish one setup step.",
    no_key: "This chat's key hasn't reached your phone yet. It arrives when another member opens their chat.",
  };
  const errText = (e) => ERR[e && e.message] || "Something went wrong. Check your connection and try again.";
  const say = (m, bad) => O.toast(m, bad);
  const fail = (e) => { if (e && e.message !== "chat_login") say(errText(e), 1); };

  // Every request goes through here. Session problems send you to the login screen.
  async function call(fn, args = {}, plain) {
    const a = plain ? args : { p_token: S.sess && S.sess.token, ...args };
    let r; try { r = await O.db.rpc(fn, a); } catch (_) { throw new Error("offline"); }
    if (r.error && r.error.code === "PGRST202") throw new Error("no_chat");
    if (r.error) throw new Error(/fetch|network|load failed/i.test(r.error.message || "") || !r.error.code ? "offline" : (Object.keys(ERR).find((k) => (r.error.message || "").includes(k)) || "server"));
    const d = r.data;
    if (d && d.error) {
      if (d.error === "chat_login" && !plain) await dropSession("Your chat login has ended. Log in again.");
      if (O.codeError && O.codeError(d.error)) throw new Error(d.error);
      throw new Error(d.error);
    }
    return d;
  }
  const code = () => O.team ? null : O.code();

  // ---------- encryption ----------
  async function crypto_() { if (sod) return; const m = await import(LIB); await m.default.ready; sod = m.default; }
  const b64 = (u) => sod.to_base64(u, sod.base64_variants.URLSAFE_NO_PADDING);
  const un = (s) => sod.from_base64(s, sod.base64_variants.URLSAFE_NO_PADDING);
  const utf = (s) => sod.from_string(s);
  const same = (a, b) => a.length === b.length && sod.memcmp(a, b);
  const join = (...p) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; p.forEach((x) => { o.set(x, i); i += x.length; }); return o; };
  // Two values from the chat password: one proves to the server that you know it, the other unlocks your keys and never leaves this device.
  async function fromPassword(pw, salt) {
    await wait(30);
    const k = sod.crypto_pwhash(64, utf(pw.normalize("NFKC")), salt, 3, 64 * 1024 * 1024, sod.crypto_pwhash_ALG_ARGON2ID13);
    return { proof: b64(k.slice(0, 32)), wrap: k.slice(32) };
  }
  const fromRecovery = (c) => { const x = utf(c.toUpperCase().replace(/[^A-Z2-7]/g, "")); return { proof: b64(sod.crypto_generichash(32, x, utf("bb-chat-recovery-proof-v1"))), wrap: sod.crypto_generichash(32, x, utf("bb-chat-recovery-wrap-v1")) }; };
  const seal = (data, key) => { const n = sod.randombytes_buf(24); return b64(join(n, sod.crypto_secretbox_easy(data, n, key))); };
  const unseal = (s, key) => { const d = un(s); return sod.crypto_secretbox_open_easy(d.slice(24), d.slice(0, 24), key); };
  function useSeeds(seeds) {
    const box = sod.crypto_box_seed_keypair(seeds.slice(0, 32)), sign = sod.crypto_sign_seed_keypair(seeds.slice(32, 64));
    S.id = { seeds, box: box.publicKey, boxSk: box.privateKey, sign: sign.publicKey, signSk: sign.privateKey };
  }
  const newRecovery = () => { const a = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", r = sod.randombytes_buf(32); return [...r].map((x) => a[x & 31]).join("").replace(/(.{4})(?=.)/g, "$1-"); };
  const signText = (t) => b64(sod.crypto_sign_detached(utf(t), S.id.signSk));
  const goodSig = (sig, t, pub) => { try { return sod.crypto_sign_verify_detached(un(sig), utf(t), un(pub)); } catch (_) { return false; } };
  const commitOf = (key, conv, e) => b64(sod.crypto_generichash(32, join(key, utf(`|${conv}|${e}`)), utf("bb-chat-key-commit-v1")));
  const keyText = (conv, e, commit, by, g) => `bb-chat-key-v1|${conv}|${e}|${commit}|${by}|${g}`;
  const msgHead = (conv, e, client, by, g) => `bb-chat-msg-v1|${conv}|${e}|${client}|${by}|${g}`;

  // Remember each person's keys the first time we see them, and notice if they ever change.
  function pin(p) {
    if (!p || !p.sign || !p.box || p.id === S.sess.uid) return;
    const x = S.pins[p.id], k = p.box + "." + p.sign;
    if (!x) S.pins[p.id] = { g: p.gen, k, signs: { [p.gen]: p.sign } };
    else if (x.g === p.gen) { if (x.k !== k) p.bad = true; }
    else if (p.gen > x.g) { x.g = p.gen; x.k = k; x.signs[p.gen] = p.sign; x.changed = Date.now(); }
    else p.bad = true;
    savePins();
  }
  // The signing key to check a message with: the one we remember if we have it, otherwise the one the server lists.
  function signKey(uid, g, offered) {
    if (uid === S.sess.uid && g === S.me.gen) return b64(S.id.sign);
    const x = S.pins[uid]; if (!x) return offered;
    if (!x.signs[g] && offered && g < x.g) { x.signs[g] = offered; savePins(); }
    return x.signs[g] || (g > x.g ? offered : null);
  }
  let pinT; const savePins = () => { clearTimeout(pinT); pinT = setTimeout(() => store.put("pins:" + S.sess?.uid, S.pins).catch(() => {}), 400); };

  function takeKey(conv, k) {
    if (!k || !k.sealed || S.keys[conv + k.e]) return;
    try {
      const key = sod.crypto_box_seal_open(un(k.sealed), S.id.box, S.id.boxSk), pub = signKey(k.by, k.g, k.sk);
      if (commitOf(key, conv, k.e) !== k.commit || !pub || !goodSig(k.sig, keyText(conv, k.e, k.commit, k.by, k.g), pub)) throw 0;
      S.keys[conv + k.e] = key;
    } catch (_) { const t = conv + k.e; if (!badTold[t]) { badTold[t] = 1; call("chat_bad_key", { p_conv: conv, p_epoch: k.e }).catch(() => {}); } }
  }
  const badTold = {};
  function open(conv, m) {
    if (m.k !== "msg" || m.del) return m;
    const key = S.keys[conv + m.e]; if (!key) { m.locked = true; return m; }
    m.locked = false;
    try {
      const head = msgHead(conv, m.e, m.c, m.u, m.g), pub = signKey(m.u, m.g, m.sk);
      if (!pub || !goodSig(m.sig, `${head}|${m.n}|${m.x}`, pub)) throw 0;
      const j = JSON.parse(sod.to_string(sod.unpad(sod.crypto_aead_xchacha20poly1305_ietf_decrypt(null, un(m.x), utf(head), un(m.n), key), 64)));
      m.p = { t: typeof j.t === "string" ? j.t.slice(0, 4000) : "", r: Number.isSafeInteger(j.r) ? j.r : null, f: cleanFile(j.f) };
    } catch (_) { m.broken = true; }
    return m;
  }
  const TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "application/pdf": "pdf" };
  const cleanFile = (f) => f && typeof f === "object" && TYPES[f.type] && /^[0-9a-f-]{36}$/.test(f.id || "") && typeof f.key === "string"
    ? { id: f.id, key: f.key, type: f.type, name: String(f.name || "file").replace(/[^\w .()-]/g, "_").slice(0, 80), size: +f.size || 0, w: Math.min(+f.w || 0, 4000), h: Math.min(+f.h || 0, 4000) } : null;

  async function rekey(conv) {
    const d = await loadDetail(conv, true); if (!d.rekey) return;
    if (d.members.some((p) => p.bad)) throw new Error("key_changed");
    const key = sod.randombytes_buf(32), e = d.epoch + 1, commit = commitOf(key, conv, e), wraps = {};
    d.members.filter((p) => p.box && !p.gone).forEach((p) => { wraps[p.id] = { g: p.gen, s: b64(sod.crypto_box_seal(key, p.id === S.sess.uid ? S.id.box : un(p.box))) }; });
    try { await call("chat_rekey", { p_conv: conv, p_epoch: e, p_commit: commit, p_sig: signText(keyText(conv, e, commit, S.sess.uid, S.me.gen)), p_wraps: wraps }); S.keys[conv + e] = key; }
    catch (x) { if (x.message !== "stale") throw x; }
    await loadDetail(conv, true);
  }
  // Pass keys on to members who should have them but don't yet.
  const gapAt = {};
  async function fillGaps(conv) {
    if (Date.now() - (gapAt[conv] || 0) < 5000) return; gapAt[conv] = Date.now();
    await wait(Math.random() * 1200);
    try {
      const { gaps } = await call("chat_gaps", { p_conv: conv }); if (!gaps.length) return;
      if (gaps.some((g) => !S.keys[conv + g.e])) await loadDetail(conv, true);
      const items = gaps.filter((g) => { const p = { id: g.u, gen: g.g, box: g.box, sign: g.sign }; pin(p); return !p.bad && S.keys[conv + g.e]; })
        .map((g) => ({ u: g.u, g: g.g, e: g.e, s: b64(sod.crypto_box_seal(S.keys[conv + g.e], un(g.box))) }));
      if (items.length) await call("chat_share_keys", { p_conv: conv, p_items: items });
    } catch (_) {}
  }

  // ---------- this device's saved session (scrambled with a key the browser won't hand out) ----------
  const store = {
    db: null,
    open() { return this.db ||= new Promise((ok, no) => { const r = indexedDB.open("bb-chat", 1); r.onupgradeneeded = () => r.result.createObjectStore("kv"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); },
    async run(mode, f) { const d = await this.open(); return new Promise((ok, no) => { const t = d.transaction("kv", mode), r = f(t.objectStore("kv")); t.oncomplete = () => ok(r && r.result); t.onerror = () => no(t.error); }); },
    get(k) { return this.run("readonly", (s) => s.get(k)); }, put(k, v) { return this.run("readwrite", (s) => s.put(v, k)); }, del(k) { return this.run("readwrite", (s) => s.delete(k)); },
  };
  const slot = () => O.team ? "admin" : "flock";
  async function remember() {
    try {
      const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]), iv = crypto.getRandomValues(new Uint8Array(12));
      const blob = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify({ ...S.sess, seeds: b64(S.id.seeds) })));
      await store.put(slot(), { key, iv, blob, owner: await ownerTag() });
    } catch (_) {}   // private browsing: you'll be asked for the chat password next time
  }
  // Ties the saved session to the person logged in to the portal, so a shared phone never opens someone else's chat.
  async function ownerTag() { const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("bb|" + (O.team ? O.email() : O.code()).toLowerCase())); return btoa(String.fromCharCode(...new Uint8Array(h))); }
  async function recall() {
    try {
      const r = await store.get(slot()); if (!r) return null;
      if (r.owner !== await ownerTag()) { await store.del(slot()); return null; }
      return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: r.iv }, r.key, r.blob)));
    } catch (_) { return null; }
  }
  function wipe() {
    if (S.chan) { O.db.removeChannel(S.chan); S.chan = null; }
    Object.values(S.files).forEach((f) => f.url && URL.revokeObjectURL(f.url));
    if (S.id && sod) { sod.memzero(S.id.seeds); sod.memzero(S.id.boxSk); sod.memzero(S.id.signSk); }
    Object.assign(S, { sess: null, id: null, me: null, convs: [], cur: null, detail: {}, msgs: {}, keys: {}, out: [], drafts: {}, reply: null, files: {}, pins: {}, q: "", found: null, live: false, pendingSeeds: null });
    document.body.classList.remove("ch-open"); if (dlg_) dlg_.close();
    O.onUnread && O.onUnread(0);
  }
  async function dropSession(msg) { wipe(); try { await store.del(slot()); } catch (_) {} S.note = msg || ""; S.view = "load"; if (root && root.isConnected && !starting) begin(); }

  // ---------- start ----------
  let starting = null;
  function begin() { return starting ||= begin_().finally(() => { starting = null; }); }
  async function begin_() {
    draw();
    try {
      if (!S.sess) {
        const saved = await recall();
        if (saved) { await crypto_(); S.sess = { token: saved.token, topic: saved.topic, uid: saved.uid }; useSeeds(un(saved.seeds)); S.pins = await store.get("pins:" + saved.uid).catch(() => 0) || {}; }
      }
      if (S.sess) { await enter(); return; }
      if (!root || !root.isConnected) return;   // only quietly checking for unread messages
      S.hello = await call("chat_hello", { p_code: code() }, true);
      S.view = S.hello.ready ? "login" : "setup";
    } catch (e) { if (e.message === "chat_login" && !S.sess && !S.retried) { S.retried = true; try { return await begin_(); } finally { S.retried = false; } } S.view = "error"; S.err = errText(e); }
    draw();
  }
  async function enter() { await sync(); S.view = "inbox"; connect(); draw(); }

  // ---------- live updates ----------
  function connect() {
    if (S.chan) return;
    S.chan = O.db.channel(S.me.topic, { config: { broadcast: { self: false } } }).on("broadcast", { event: "poke" }, ({ payload }) => poke(payload || {}))
      .subscribe((st) => { const was = S.live; S.live = st === "SUBSCRIBED"; if (S.live && !was) catchUp(); drawLive(); });
  }
  async function catchUp() { if (!S.sess || !S.me) return; try { await sync(); if (S.cur) await openNew(); flush(); } catch (_) {} }
  let syncT; const soon = () => { clearTimeout(syncT); syncT = setTimeout(() => sync().catch(() => {}), 250); };
  function poke(p) {
    if (!S.sess) return;
    if (p.k === "typing") { S.typing[p.c] = { u: p.u, at: Date.now() }; drawTyping(); setTimeout(drawTyping, 4200); return; }
    if (p.k === "msg" && p.c) { delete S.typing[p.c]; if (S.cur === p.c) openNew().catch(() => {}); }
    if (p.k === "seen" && S.cur === p.c) loadDetail(p.c, true).then(drawMsgs).catch(() => {});
    if (p.k === "del" && S.cur === p.c) loadRecent(p.c).then(drawMsgs).catch(() => {});
    if ((p.k === "conv" || p.k === "keys") && p.c) { delete S.detail[p.c]; if (S.cur === p.c) { sync().then(() => S.convs.some((x) => x.id === p.c) ? reopen(p.c) : leftConv(p.c)).catch(() => {}); return; } }
    soon();
  }
  async function reopen(c) { try { await loadDetail(c, true); await loadRecent(c); drawConv(); } catch (e) { if (e.message === "not_found") leftConv(c); } }
  function leftConv(c) { if (S.cur === c) { closeConv(); say("You're no longer in that group."); } }

  async function sync() {
    const token = S.sess && S.sess.token; if (!token) return;
    const d = await call("chat_sync"); if (!S.sess || S.sess.token !== token) return;
    S.me = { name: d.name, team: d.team, topic: d.topic, gen: d.gen, dms: d.dms, files: d.files }; S.alerts = d.alerts;
    if (sod) d.convs.forEach((c) => { if (c.other) pin(c.other); takeKey(c.id, c.key); if (c.last) open(c.id, c.last); if (c.gap) fillGaps(c.id); });
    S.convs = d.convs; O.onUnread && O.onUnread(unread());
    drawList();
  }
  const unread = () => S.convs.reduce((n, c) => n + (c.muted || c.archived ? 0 : c.unread), 0);

  // ---------- one conversation ----------
  async function loadDetail(c, fresh) {
    if (S.detail[c] && !fresh) return S.detail[c];
    const d = await call("chat_conv", { p_conv: c }); d.members.forEach(pin); d.keys.forEach((k) => takeKey(c, k));
    if (d.gap) fillGaps(c);
    return S.detail[c] = d;
  }
  const put = (c, list) => { const m = S.msgs[c] ||= {}; list.forEach((x) => { m[x.s] = open(c, x); if (x.c) S.out = S.out.filter((o) => o.id !== x.c); }); };
  const seqs = (c) => Object.keys(S.msgs[c] || {}).map(Number).sort((a, b) => a - b);
  async function loadRecent(c) { const r = await call("chat_history", { p_conv: c, p_limit: 50 }); S.msgs[c] = S.msgs[c] || {}; put(c, r.messages); if (r.messages.length < 50) S.top = c; }
  async function openNew() {
    const c = S.cur, last = seqs(c).pop() || 0;
    const r = await call("chat_history", { p_conv: c, p_after: last, p_limit: 200 }); if (S.cur !== c) return;
    if (r.messages.some((m) => m.k === "event" || (m.k === "msg" && !S.keys[c + m.e]))) await loadDetail(c, true);
    put(c, r.messages); if (r.messages.length === 200) return openNew();
    drawMsgs(); markRead();
  }
  async function openConv(c, at) {
    if (S.cur && S.cur !== c) keepDraft();
    S.cur = c; S.reply = null; S.top = null; S.top0 = null; drawList(); drawConv();
    try {
      await loadDetail(c, true); await loadRecent(c); if (S.cur !== c) return;
      while (at && !S.msgs[c][at] && S.top !== c) await older(true);
      S.unreadFrom = (S.convs.find((x) => x.id === c) || {}).unread ? S.detail[c].read_seq : null;
      drawConv(); markRead(); soon();
      if (at) { const el = $(`[data-s="${at}"]`); if (el) { el.scrollIntoView({ block: "center" }); el.classList.add("hit"); setTimeout(() => el.classList.remove("hit"), 1800); } }
    } catch (e) { fail(e); if (e.message === "not_found") closeConv(); }
  }
  async function older(quiet) {
    const c = S.cur, first = seqs(c)[0]; if (!first || S.top === c || S.loadingOld) return; S.loadingOld = true;
    try { const r = await call("chat_history", { p_conv: c, p_before: first, p_limit: 50 }); put(c, r.messages); if (r.messages.length < 50) S.top = c;
      if (!quiet) { const b = $(".ch-msgs"), h = b.scrollHeight; drawMsgs(true); b.scrollTop += b.scrollHeight - h; } } finally { S.loadingOld = false; }
  }
  const keepDraft = () => { const t = $(".ch-form textarea"); if (t && S.cur) S.drafts[S.cur] = t.value; };
  function closeConv() { keepDraft(); S.cur = null; S.reply = null; document.body.classList.remove("ch-open"); draw(); }
  let readT; function markRead() {
    const c = S.cur; if (!c || document.hidden || !root || !root.isConnected) return; const last = seqs(c).pop(), d = S.detail[c]; if (!last || !d || d.read_seq >= last) return;
    clearTimeout(readT); readT = setTimeout(() => call("chat_read", { p_conv: c, p_seq: last }).then(() => { d.read_seq = last; soon(); }).catch(() => {}), 200);
  }

  // ---------- sending (one at a time, retried until it arrives, never saved twice) ----------
  function send(text, file) {
    const c = S.cur; text = text.trim(); if (!text && !file) return;
    S.out.push({ id: crypto.randomUUID ? crypto.randomUUID() : uuid(), c, p: { t: text.slice(0, 4000), r: S.reply, f: null }, blob: file || null, at: new Date().toISOString() });
    S.reply = null; drawReply(); drawMsgs(); flush();
  }
  const uuid = () => { const b = crypto.getRandomValues(new Uint8Array(16)); b[6] = b[6] & 15 | 64; b[8] = b[8] & 63 | 128; const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join(""); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`; };
  let flushing = false, retry = 0, retryT;
  async function flush() {
    if (flushing || !S.sess) return; flushing = true; clearTimeout(retryT);
    try {
      let o; while (S.sess && (o = S.out.find((x) => !x.failed))) {
        try { await deliver(o); retry = 0; S.out = S.out.filter((x) => x !== o); if (S.cur === o.c) await openNew().catch(() => {}); }
        catch (e) {
          if (e.message === "offline") { retry++; retryT = setTimeout(flush, Math.min(30000, 1500 * 2 ** Math.min(retry, 5))); drawMsgs(); return; }
          o.failed = errText(e); drawMsgs(); fail(e);
        }
      }
      soon();
    } finally { flushing = false; }
  }
  async function deliver(o) {
    for (let i = 0; i < 5; i++) {
      const d = await loadDetail(o.c, i > 0);
      if (d.members.some((p) => p.bad)) throw new Error("key_changed");
      if (d.rekey) { await rekey(o.c); if (S.detail[o.c].rekey) { await wait(200 * (i + 1)); continue; } }
      const e = S.detail[o.c].epoch, key = S.keys[o.c + e];
      if (!key) { if (i < 4) { await wait(1200); continue; } throw new Error("no_key"); }
      if (o.blob && !o.p.f) o.p.f = await uploadFile(o.c, o.blob);
      const head = msgHead(o.c, e, o.id, S.sess.uid, S.me.gen), n = sod.randombytes_buf(24), nn = b64(n);
      const x = b64(sod.crypto_aead_xchacha20poly1305_ietf_encrypt(sod.pad(utf(JSON.stringify(o.p)), 64), utf(head), null, n, key));
      try { await call("chat_send", { p_conv: o.c, p_client: o.id, p_epoch: e, p_nonce: nn, p_cipher: x, p_sig: signText(`${head}|${nn}|${x}`), p_file: o.p.f ? o.p.f.id : null }); return; }
      catch (er) { if (er.message !== "rekey") throw er; S.detail[o.c].rekey = true; }
    }
    throw new Error("server");
  }

  // ---------- photos and PDFs ----------
  const kindOf = (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "image/jpeg" : b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? "image/png"
    : String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP" ? "image/webp" : String.fromCharCode(...b.slice(0, 5)) === "%PDF-" ? "application/pdf" : null;
  // Checked before it's scrambled: the server can't look inside. Photos are redrawn, which drops location data and anything hidden in the file.
  async function prepare(file) {
    if (file.size > 30 * 1024 * 1024) throw new Error("too_big");
    const raw = new Uint8Array(await file.arrayBuffer()), type = kindOf(raw);
    if (type === "application/pdf") {
      if (raw.length > 3 * 1024 * 1024) throw new Error("too_big");
      if (/\/(JavaScript|JS|Launch|EmbeddedFile|OpenAction|AA)\b/.test(new TextDecoder("latin1").decode(raw))) throw new Error("unsafe_pdf");
      return { data: raw, type, name: file.name.replace(/\.[^.]*$/, "") + ".pdf" };
    }
    if (!type && !/^image\//.test(file.type)) throw new Error("bad_file");
    const { c, w, h } = await redraw(file, 1600);
    for (const q of [.82, .65, .45]) { const b = await new Promise((r) => c.toBlob(r, "image/jpeg", q)); if (b && b.size < 1.5e6) return { data: new Uint8Array(await b.arrayBuffer()), type: "image/jpeg", name: "photo.jpg", w, h, prev: URL.createObjectURL(b) }; }
    throw new Error("too_big");
  }
  async function redraw(file, max, square) {
    const u = URL.createObjectURL(file), im = new Image();
    try { im.src = u; await im.decode(); } catch (_) { throw new Error("bad_file"); } finally { setTimeout(() => URL.revokeObjectURL(u), 1000); }
    const k = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement("canvas"); let w = Math.round(im.naturalWidth * k), h = Math.round(im.naturalHeight * k);
    if (!w || !h) throw new Error("bad_file");
    if (square) { const m = Math.min(im.naturalWidth, im.naturalHeight); c.width = c.height = w = h = max; c.getContext("2d").drawImage(im, (im.naturalWidth - m) / 2, (im.naturalHeight - m) / 2, m, m, 0, 0, max, max); }
    else { c.width = w; c.height = h; c.getContext("2d").drawImage(im, 0, 0, w, h); }
    return { c, w, h };
  }
  async function groupImage(file) { const { c } = await redraw(file, 160, true); return c.toDataURL("image/jpeg", .8); }
  const fileHead = (conv) => utf(`bb-chat-file-v1|${conv}`);
  async function uploadFile(conv, f) {
    const key = sod.randombytes_buf(32), n = sod.randombytes_buf(24);
    const x = join(n, sod.crypto_aead_xchacha20poly1305_ietf_encrypt(f.data, fileHead(conv), null, n, key));
    const r = await call("chat_file_put", { p_conv: conv, p_data: sod.to_base64(x, sod.base64_variants.ORIGINAL) });
    if (f.prev) S.files[r.id] = { url: f.prev };
    return { id: r.id, key: b64(key), type: f.type, name: f.name, size: f.data.length, w: f.w, h: f.h };
  }
  async function getFile(conv, f) {
    const have = S.files[f.id]; if (have) return have.wait || have.url;
    const go = (async () => {
      const r = await call("chat_file_get", { p_file: f.id }), d = sod.from_base64(r.data, sod.base64_variants.ORIGINAL);
      const raw = sod.crypto_aead_xchacha20poly1305_ietf_decrypt(null, d.slice(24), fileHead(conv), d.slice(0, 24), un(f.key));
      if (kindOf(raw) !== f.type) throw new Error("bad_file");   // what's inside must be what it says it is
      return URL.createObjectURL(new Blob([raw], { type: f.type === "application/pdf" ? "application/octet-stream" : f.type }));
    })();
    S.files[f.id] = { wait: go };
    try { const url = await go; S.files[f.id] = { url }; return url; } catch (e) { delete S.files[f.id]; throw e; }
  }

  // ================= SCREENS =================
  const lockLine = `<p class="ch-lock">${I.lock}<span>Messages are end-to-end encrypted. Only the people in a chat can read them. Birdboost can't.</span></p>`;
  function draw() {
    if (!root) return;
    if (S.view === "inbox") {
      root.innerHTML = `<div class="ch${S.cur ? " in" : ""}"><div class="ch-side"></div><div class="ch-main"></div></div>`;
      drawSide(); drawConv(); return;
    }
    const f = { load: () => `<div class="ch-gate"><span class="spin"></span></div>`, error: () => `<div class="ch-gate card"><h3>Chat</h3><p>${esc(S.err)}</p><button class="btn g" data-again>Try again</button></div>`,
      setup: gateSetup, saved: gateSaved, login: gateLogin, recover: gateRecover }[S.view];
    root.innerHTML = f() + (O.foot ? `<div class="ch-foot">${O.foot()}</div>` : ""); wireGate();
  }
  const pwField = (n, l, ac, h) => `<label>${l}<input name="${n}" type="password" autocomplete="${ac}" minlength="${ac === "new-password" ? 10 : 1}" maxlength="200" required>${h ? `<span class="hint">${h}</span>` : ""}</label>`;
  const gateSetup = () => `<form class="ch-gate card" data-setup><h3>Set up your chat</h3>
    <p class="mute">Choose a chat password. It locks your messages, so only the people you chat with can read them.</p>
    ${O.team ? `<label>Your name in the chat<input name="name" maxlength="40" required placeholder="e.g. Nadal, Birdboost"></label>` : ""}
    ${pwField("pw", "New chat password", "new-password", "At least 10 letters or numbers. Three random words work well. Don't use your access code.")}${pwField("pw2", "Type it again", "new-password")}
    <p class="ch-err" role="alert"></p><button class="btn g">Set up chat</button>
    <p class="small mute">Once you're set up, other ambassadors in the chat can see your name and message you.</p></form>`;
  const gateSaved = () => `<div class="ch-gate card"><h3>Save your recovery code</h3><p>If you forget your chat password, this code is the <b>only</b> way to get your messages back. Birdboost can't look it up.</p>
    <div class="codebox ch-rec">${esc(S.recovery)}</div><div class="row"><button class="btn" data-copyrec>Copy</button></div>
    <p class="small mute">Write it down or save it somewhere private. Don't send it to anyone.</p>
    <label class="ch-check"><input type="checkbox" data-got> I've saved my recovery code</label><button class="btn g" data-enter disabled>Open my chat</button></div>`;
  const gateLogin = () => `<form class="ch-gate card" data-login><h3>Unlock your chat</h3>${S.note ? `<p class="ch-note">${esc(S.note)}</p>` : ""}<p class="mute">Hi ${esc((S.hello.name || "").split(" ")[0])}. Type your chat password.</p>
    ${pwField("pw", "Chat password", "current-password")}<p class="ch-err" role="alert"></p><button class="btn g">Unlock</button><button type="button" class="ch-link" data-forgot>I forgot my chat password</button></form>`;
  const gateRecover = () => `<form class="ch-gate card" data-recover><h3>Get back into your chat</h3><p class="mute">Type the recovery code you saved, then choose a new chat password. Every other device is logged out.</p>
    <label>Recovery code<input name="rec" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="60" required placeholder="ABCD-EFGH-…"></label>${pwField("pw", "New chat password", "new-password", "At least 10 letters or numbers.")}${pwField("pw2", "Type it again", "new-password")}
    <p class="ch-err" role="alert"></p><button class="btn g">Save and unlock</button><button type="button" class="ch-link" data-back>Back</button>
    <p class="small mute">Lost the recovery code too? Ask Birdboost to reset your chat. You can then start again, but your old messages can't be read any more.</p></form>`;
  function badPassword(f) {
    const p = f.pw.value, low = p.toLowerCase().replace(/[^a-z0-9]/g, ""), names = (S.hello.name || "").toLowerCase().split(/\s+/).filter((x) => x.length > 2);
    if (p.length < 10) return "Use at least 10 letters or numbers.";
    if (new Set(p).size < 5 || /^(password|birdboost|1234567890|qwertyuiop)[0-9!]*$/i.test(p) || /^(0?123456789\d*)$/.test(p)) return "That one is too easy to guess. Try three random words.";
    if (!O.team && low.includes(code().toLowerCase())) return "Don't use your access code as your chat password.";
    if (names.some((n) => low.replace(/\d/g, "") === n)) return "Don't use just your name.";
    if (p !== f.pw2.value) return "The two passwords don't match.";
  }
  const device = () => { const u = navigator.userAgent, os = /iPhone/.test(u) ? "iPhone" : /iPad/.test(u) ? "iPad" : /Android/.test(u) ? "Android" : /Windows/.test(u) ? "Windows" : /Mac/.test(u) ? "Mac" : "Computer"; return `${os}, ${/Edg\//.test(u) ? "Edge" : /SamsungBrowser/.test(u) ? "Samsung Internet" : /CriOS|Chrome/.test(u) ? "Chrome" : /Firefox|FxiOS/.test(u) ? "Firefox" : "Safari"}`; };
  function onSubmit(sel, fn) {
    const f = $(sel); if (!f) return;
    f.onsubmit = async (e) => { e.preventDefault(); const b = f.querySelector("button.g"), er = f.querySelector(".ch-err"), t = b.innerHTML; er.textContent = ""; b.disabled = true; b.innerHTML = '<span class="spin"></span>';
      try { await crypto_(); await fn(f); } catch (x) { er.textContent = x.plain || errText(x); if (b.isConnected) { b.disabled = false; b.innerHTML = t; } } };
  }
  const plain = (m) => Object.assign(new Error("plain"), { plain: m });
  function wireGate() {
    const on = (q, f) => { const b = $(q); if (b) b.onclick = f; };
    on("[data-again]", () => { S.view = "load"; begin(); });
    on("[data-forgot]", () => { S.view = "recover"; draw(); }); on("[data-back]", () => { S.view = "login"; draw(); });
    onSubmit("[data-setup]", async (f) => {
      const bad = badPassword(f); if (bad) throw plain(bad);
      const seeds = sod.randombytes_buf(64), salt = sod.randombytes_buf(16), k = await fromPassword(f.pw.value, salt), rec = newRecovery(), r = fromRecovery(rec); useSeeds(seeds);
      const s = await call("chat_setup", { p_code: code(), p_name: f.name.value ?? null, p_box: b64(S.id.box), p_sign: b64(S.id.sign), p_salt: b64(salt), p_proof: k.proof, p_sealed: seal(seeds, k.wrap), p_rproof: r.proof, p_rsealed: seal(seeds, r.wrap), p_device: device() }, true);
      S.sess = { token: s.token, topic: s.topic, uid: s.uid }; await remember(); S.recovery = rec; S.view = "saved"; draw();
    });
    const got = $("[data-got]"); if (got) got.onchange = () => { $("[data-enter]").disabled = !got.checked; };
    on("[data-copyrec]", () => navigator.clipboard.writeText(S.recovery).then(() => say("Copied. Paste it somewhere private."), () => say("Couldn't copy. Write it down instead.", 1)));
    on("[data-enter]", async () => { S.recovery = null; S.view = "load"; draw(); try { await enter(); } catch (e) { S.view = "error"; S.err = errText(e); draw(); } });
    onSubmit("[data-login]", async (f) => {
      const k = await fromPassword(f.pw.value, un(S.hello.salt)), s = await call("chat_login", { p_code: code(), p_proof: k.proof, p_device: device() }, true);
      useSeeds(unseal(s.sealed, k.wrap)); await opened(s);
    });
    onSubmit("[data-recover]", async (f) => {
      const bad = badPassword(f); if (bad) throw plain(bad);
      const r = fromRecovery(f.rec.value), o = await call("chat_recover_open", { p_code: code(), p_rproof: r.proof }, true), seeds = unseal(o.rsealed, r.wrap);
      const salt = sod.randombytes_buf(16), k = await fromPassword(f.pw.value, salt);
      const s = await call("chat_recover_finish", { p_code: code(), p_rproof: r.proof, p_salt: b64(salt), p_proof: k.proof, p_sealed: seal(seeds, k.wrap), p_device: device() }, true);
      useSeeds(seeds); await opened(s); say("Your new chat password is saved");
    });
  }
  async function opened(s) { S.note = ""; S.sess = { token: s.token, topic: s.topic, uid: s.uid }; S.pins = await store.get("pins:" + s.uid).catch(() => 0) || {}; await remember(); await enter(); }

  // ---------- inbox ----------
  const tint = (id) => ["#2f5a2d", "#5a4a1a", "#13405a", "#4d2b52", "#5a2f22", "#27504a"][[...String(id)].reduce((n, c) => n + c.charCodeAt(0), 0) % 6];
  const face = (x, dot) => { const pic = x.image && /^data:image\/jpeg;base64,/.test(x.image) ? x.image : /^https:\/\//.test(x.photo || "") ? x.photo : "";
    return `<span class="ch-face${x.kind === "group" ? " grp" : ""}" style="${pic ? `background-image:url('${esc(pic)}')` : `background-color:${tint(x.id)}`}" aria-hidden="true">${pic ? "" : esc(x.icon || (x.name || "?").trim().charAt(0).toUpperCase())}${dot ? "<i></i>" : ""}</span>`; };
  const nameOf = (c) => c.kind === "dm" ? (c.other ? c.other.name : "Private chat") : c.name;
  const hm = (d) => new Date(d).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  const dayOf = (d) => { const x = new Date(d), n = new Date(), y = new Date(Date.now() - 864e5); return x.toDateString() === n.toDateString() ? "Today" : x.toDateString() === y.toDateString() ? "Yesterday" : x.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", ...(x.getFullYear() !== n.getFullYear() ? { year: "numeric" } : {}) }); };
  const shortDay = (d) => dayOf(d) === "Today" ? hm(d) : dayOf(d) === "Yesterday" ? "Yesterday" : new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
  const evText = (m) => { m = m || {}; const w = (m.who || []).join(", ") + (m.n > 20 ? " and others" : ""), by = m.by || "Birdboost team";
    return { create: `${by} created the group`, add: by === "Automatic" ? `${w} joined` : `${by} added ${w}`, remove: `${by} removed ${w}`, left: `${w} left`, rename: `${by} named the group “${m.name}”`, rules: `${by} changed the group rules`, archive: `${by} closed the group`, reopen: `${by} reopened the group`,
      role: `${by} made ${w} ${{ admin: "a group admin", mod: "a moderator", member: "a member" }[m.role] || "a member"}`, newkey: `${w} reset their chat. Their security code has changed.` }[m.a] || "The group was updated"; };
  const gist = (c, m) => !m ? "No messages yet" : m.k === "event" ? evText(m.m) : m.del ? "Message deleted" : m.locked ? "Waiting for the key" : m.broken ? "Message couldn't be checked" : (m.u === S.sess.uid ? "You: " : c.kind === "group" ? (m.name || "").split(" ")[0] + ": " : "") + (m.p.f ? (m.p.f.type === "application/pdf" ? "📄 Document" : "📷 Photo") + (m.p.t ? " · " : "") : "") + m.p.t;
  function drawSide() {
    const s = $(".ch-side"); if (!s) return;
    s.innerHTML = `<div class="ch-top"><h2>Chat</h2><span class="ch-live"></span><button class="btn sm ibtn" data-sec aria-label="Chat security and settings" title="Security">${I.shield}</button>${S.me.dms ? `<button class="btn g sm ibtn" data-new aria-label="New private chat" title="New chat">${I.plus}</button>` : ""}</div>
      <div class="ch-alerts"></div><label class="ch-search">${I.search}<input type="search" placeholder="Search people and messages" aria-label="Search your chats" value="${esc(S.q)}" autocomplete="off"></label>
      <div class="tabs ch-tabs" role="tablist">${[["all", "All"], ["dm", "Private"], ["group", "Groups"]].map(([k, n]) => `<button role="tab" data-t="${k}" aria-selected="${S.tab === k}">${n}</button>`).join("")}</div>
      <div class="ch-list"></div>${lockLine}${O.foot ? O.foot() : ""}`;
    $("[data-sec]").onclick = securityDlg; const nw = $("[data-new]"); if (nw) nw.onclick = newChat;
    $$("[data-t]").forEach((b) => b.onclick = () => { S.tab = b.dataset.t; $$("[data-t]").forEach((x) => x.setAttribute("aria-selected", x === b)); drawList(); });
    const q = $(".ch-search input"); let t; q.oninput = () => { S.q = q.value; S.found = null; drawList(); clearTimeout(t); if (S.q.trim().length > 2) t = setTimeout(searchAll, 500); };
    drawList(); drawLive();
  }
  function drawLive() { const l = $(".ch-live"); if (l) { l.textContent = S.live ? "" : "Connecting…"; l.hidden = S.live; } }
  function drawList() {
    const l = $(".ch-list"); if (!l) return; const q = S.q.trim().toLowerCase();
    const al = $(".ch-alerts"); if (al) { al.innerHTML = (S.alerts || []).slice(0, 2).map((a) => `<div class="ch-alert">${I.shield}<div><b>${a.kind === "new_login" ? "New login to your chat" : "Your chat password was changed"}</b><span class="small">${esc(a.detail || "")} ${esc(shortDay(a.at))}</span></div></div>`).join("") + ((S.alerts || []).length ? `<div class="row ch-alacts"><button class="btn sm" data-ok>That was me</button><button class="btn sm bad" data-no>Not me</button></div>` : "");
      const ok = $("[data-ok]", al), no = $("[data-no]", al); if (ok) ok.onclick = () => { S.alerts = []; drawList(); call("chat_alerts_seen").catch(() => {}); }; if (no) no.onclick = securityDlg; }
    const list = S.convs.filter((c) => (S.tab === "all" || c.kind === S.tab) && (!q || nameOf(c).toLowerCase().includes(q))), live = list.filter((c) => !c.archived), old = list.filter((c) => c.archived);
    const row = (c) => `<button class="ch-row${S.cur === c.id ? " on" : ""}" data-c="${esc(c.id)}">${face(c.kind === "dm" ? { ...(c.other || {}) } : c, c.other && c.other.online)}<span class="ch-rt"><b>${esc(nameOf(c))}${c.other && c.other.team ? ' <em class="ch-team">Birdboost</em>' : ""}</b><span class="ch-gist">${esc(gist(c, c.last)).slice(0, 220)}</span></span>
      <span class="ch-rm"><time>${esc(shortDay(c.at))}</time>${c.muted ? `<span class="ch-mute" title="Muted">${I.mute}</span>` : ""}${c.unread ? `<b class="ch-n" aria-label="${c.unread} unread">${c.unread > 99 ? "99+" : c.unread}</b>` : ""}</span></button>`;
    l.innerHTML = live.map(row).join("") + (old.length ? `<div class="ch-sub">Closed groups</div>${old.map(row).join("")}` : "")
      + (!list.length && !q ? `<div class="emptybox"><b>${S.tab === "group" ? "No groups yet" : "No chats yet"}</b>${S.tab === "group" ? "When Birdboost adds you to a group, it shows up here." : S.me.dms ? "Press + to message another ambassador or the Birdboost team." : "Birdboost will add you to a group soon."}</div>` : "")
      + (q ? `<div class="ch-sub">Messages</div>${q.length < 3 ? '<p class="small mute">Type at least 3 letters.</p>' : !S.found ? '<p class="small mute"><span class="spin"></span> Searching on your phone…</p>' : S.found.length ? S.found.map((h) => `<button class="ch-row" data-c="${esc(h.c.id)}" data-at="${h.m.s}"><span class="ch-rt"><b>${esc(nameOf(h.c))}</b><span class="ch-gist">${esc(h.m.u === S.sess.uid ? "You" : h.m.name || "")}: ${esc(cut(h.m.p.t, q))}</span></span><span class="ch-rm"><time>${esc(shortDay(h.m.at))}</time></span></button>`).join("") : '<p class="small mute">No messages found.</p>'}` : "");
    $$("[data-c]", l).forEach((b) => b.onclick = () => openConv(b.dataset.c, +b.dataset.at || 0));
  }
  const cut = (t, q) => { const i = t.toLowerCase().indexOf(q); return (i > 30 ? "…" : "") + t.slice(Math.max(0, i - 30), i + 90); };
  // The server can't read messages, so searching happens here: fetch your own chats, unlock them, look.
  let searchN = 0;
  async function searchAll() {
    const q = S.q.trim().toLowerCase(), me = ++searchN, hits = [];
    try {
      for (const c of S.convs) {
        await loadDetail(c.id); let before = null;
        for (let i = 0; i < 5; i++) {
          const r = await call("chat_history", { p_conv: c.id, p_before: before, p_limit: 200 }); if (me !== searchN) return;
          r.messages.forEach((m) => { open(c.id, m); if (m.p && m.p.t.toLowerCase().includes(q)) hits.push({ c, m }); });
          if (r.messages.length < 200) break; before = r.messages[0].s;
        }
      }
    } catch (_) {}
    if (me !== searchN || S.q.trim().toLowerCase() !== q) return;
    S.found = hits.sort((a, b) => a.m.at < b.m.at ? 1 : -1).slice(0, 60); drawList();
  }

  // ---------- conversation screen ----------
  function drawConv() {
    const w = $(".ch"), v = $(".ch-main"); if (!v) return;
    w.classList.toggle("in", !!S.cur); document.body.classList.toggle("ch-open", !!S.cur);
    if (!S.cur) { v.innerHTML = `<div class="ch-none">${I.lock}<b>Your chats are private</b><span class="mute">Pick a chat to open it.</span></div>`; return; }
    const c = S.convs.find((x) => x.id === S.cur) || { id: S.cur, kind: "dm" }, d = S.detail[S.cur], o = d && d.kind === "dm" ? d.members.find((m) => m.id !== S.sess.uid) : c.other;
    const nm = d ? (d.kind === "dm" ? o && o.name : d.name) : nameOf(c), n = d ? d.members.length : 0;
    const old = $(".ch-form textarea"), focus = old && document.activeElement === old; keepDraft();
    v.innerHTML = `<header class="ch-head"><button class="ch-ib" data-close aria-label="Back to chats">${I.back}</button><button class="ch-who" data-info>${face(d && d.kind === "group" ? d : { ...(o || c), id: (o || c).id }, o && o.online)}<span><b>${esc(nm || "Chat")}</b><span class="ch-st small mute"></span></span></button>
      <span class="ch-enc" title="End-to-end encrypted">${I.lock}</span><button class="ch-ib" data-info aria-label="Chat details">${I.dots}</button></header>
      <div class="ch-msgs" tabindex="0" role="log" aria-live="polite" aria-label="Messages">${d ? "" : '<span class="spin"></span>'}</div><button class="ch-down" hidden aria-label="Jump to the newest message">↓</button>
      ${!d ? "" : d.can.send ? `<form class="ch-form"><div class="ch-rep" hidden></div><div class="ch-att" hidden></div><div class="ch-in">${S.me.files ? `<label class="ch-ib" title="Send a photo or PDF">${I.clip}<input type="file" accept="image/jpeg,image/png,image/webp,image/heic,application/pdf" aria-label="Send a photo or PDF"></label>` : ""}
        <textarea rows="1" maxlength="4000" placeholder="Message" aria-label="Message">${esc(S.drafts[S.cur] || "")}</textarea><button class="ch-send" aria-label="Send">${I.send}</button></div></form>`
        : `<p class="ch-off">${d.archived ? "This group is closed. You can still read it." : d.blocked ? "You've blocked this person." : d.silenced ? "A moderator has paused your messages in this group." : d.kind === "group" ? "Only " + (d.who_send === "admins" ? "group admins" : "group admins and moderators") + " can send messages here." : "You can't send messages in this chat."}</p>`}`;
    $("[data-close]").onclick = closeConv; $$("[data-info]").forEach((b) => b.onclick = () => d && infoDlg());
    drawStatus(n); if (!d) return;
    const f = $(".ch-form");
    if (f) {
      const t = $("textarea", f), size = () => { t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 130) + "px"; }; let typed = 0;
      t.oninput = () => { size(); if (t.value && Date.now() - typed > 3000) { typed = Date.now(); call("chat_typing", { p_conv: S.cur }).catch(() => {}); } };
      t.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(pointer:fine)").matches) { e.preventDefault(); f.requestSubmit(); } };
      const file = $("input[type=file]", f); if (file) file.onchange = async () => { const x = file.files[0]; file.value = ""; if (!x) return; try { S.att = await prepare(x); drawAtt(); t.focus(); } catch (e) { fail(e); } };
      f.onsubmit = (e) => { e.preventDefault(); const a = S.att; S.att = null; const v = t.value; t.value = ""; S.drafts[S.cur] = ""; size(); drawAtt(); $(".ch-msgs").scrollTop = 1e9; send(v, a); t.focus(); };
      size(); drawReply(); drawAtt(); if (focus || matchMedia("(pointer:fine)").matches) t.focus({ preventScroll: true });
    }
    const box = $(".ch-msgs"); box.onscroll = () => { if (box.scrollTop < 80) older().catch(() => {}); $(".ch-down").hidden = box.scrollHeight - box.scrollTop - box.clientHeight < 300; };
    $(".ch-down").onclick = () => { box.scrollTop = box.scrollHeight; };
    drawMsgs(); box.scrollTop = box.scrollHeight;
  }
  function drawStatus() {
    const s = $(".ch-st"), d = S.detail[S.cur]; if (!s || !d) return; const t = S.typing[S.cur], typing = t && Date.now() - t.at < 4000 && d.members.find((m) => m.id === t.u);
    if (typing) { s.innerHTML = `<i class="ch-typing">${d.kind === "group" ? esc(typing.name.split(" ")[0]) + " is " : ""}typing…</i>`; return; }
    const o = (S.convs.find((x) => x.id === S.cur) || {}).other || d.members.find((m) => m.id !== S.sess.uid);
    s.textContent = d.kind === "group" ? `${d.members.length} member${d.members.length === 1 ? "" : "s"}` : !o || o.gone ? "No longer here" : o.online ? "Online" : o.team ? "Birdboost team" : "Offline";
  }
  const drawTyping = drawStatus;
  function drawReply() { const r = $(".ch-rep"); if (!r) return; const m = S.reply && (S.msgs[S.cur] || {})[S.reply]; r.hidden = !m; r.innerHTML = m ? `<span><b>Replying to ${esc(m.u === S.sess.uid ? "yourself" : m.name)}</b><span>${esc(snip(m))}</span></span><button type="button" aria-label="Cancel reply">×</button>` : ""; if (m) $("button", r).onclick = () => { S.reply = null; drawReply(); }; }
  function drawAtt() { const a = $(".ch-att"); if (!a) return; a.hidden = !S.att; a.innerHTML = S.att ? `${S.att.prev ? `<img src="${S.att.prev}" alt="Photo to send">` : I.doc}<span>${esc(S.att.name)} · ${kb(S.att.data.length)}</span><button type="button" aria-label="Remove file">×</button>` : ""; if (S.att) $("button", a).onclick = () => { S.att = null; drawAtt(); }; }
  const kb = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
  const snip = (m) => m.del ? "Deleted message" : m.p ? (m.p.t || (m.p.f ? (m.p.f.type === "application/pdf" ? "Document" : "Photo") : "")).slice(0, 120) : "Message";
  // Text is made safe first, then plain https links become tappable.
  const rich = (t) => esc(t).replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)'"]/g, (u) => `<a href="${u}" target="_blank" rel="noopener noreferrer nofollow">${u}</a>`);
  function drawMsgs(keep) {
    const box = $(".ch-msgs"), c = S.cur, d = S.detail[c]; if (!box || !d) return; drawStatus();
    const down = box.scrollHeight - box.scrollTop - box.clientHeight < 120, all = seqs(c).map((s) => S.msgs[c][s]), me = S.sess.uid, others = d.members.filter((m) => m.id !== me);
    let day = "", prev = null, html = S.top === c ? `<p class="ch-start">${I.lock} Messages here are end-to-end encrypted. Only the people in this chat can read them.</p>` : '<div class="ch-more"><button class="btn sm" data-older>Older messages</button></div>', marked = false;
    const changed = others.find((p) => S.pins[p.id] && S.pins[p.id].changed), bad = others.find((p) => p.bad);
    const head = (m) => { const x = dayOf(m.at); let h = ""; if (x !== day) { day = x; prev = null; h = `<div class="ch-day"><span>${esc(x)}</span></div>`; } return h; };
    all.forEach((m) => {
      html += head(m);
      if (!marked && S.unreadFrom != null && m.s > S.unreadFrom && m.k === "msg" && m.u !== me) { marked = true; html += '<div class="ch-newline"><span>New</span></div>'; }
      if (m.k === "event") { html += `<div class="ch-ev">${esc(evText(m.m))}</div>`; prev = null; return; }
      const mine = m.u === me, first = !prev || prev.u !== m.u || new Date(m.at) - new Date(prev.at) > 3e5; prev = m;
      const r = m.p && m.p.r && S.msgs[c][m.p.r], read = others.filter((p) => p.read >= m.s).length, got = others.filter((p) => p.got >= m.s).length;
      const tick = !mine || m.del ? "" : d.kind === "dm" ? `<span class="ch-tick${read ? " r" : ""}" title="${read ? "Read" : got ? "Delivered" : "Sent"}" aria-label="${read ? "Read" : got ? "Delivered" : "Sent"}">${read || got ? "✓✓" : "✓"}</span>` : `<span class="ch-tick${read ? " r" : ""}" title="Read by ${read} of ${others.length}">${read ? "✓✓ " + read : got ? "✓✓" : "✓"}</span>`;
      const f = m.p && m.p.f;
      html += `<div class="ch-m${mine ? " me" : ""}${first ? " first" : ""}" data-s="${m.s}">${!mine && d.kind === "group" ? (first ? face(d.members.find((p) => p.id === m.u) || { id: m.u, name: m.name }) : '<span class="ch-face x"></span>') : ""}
        <div class="ch-b${m.del || m.locked || m.broken ? " dim" : ""}" tabindex="0">${!mine && d.kind === "group" && first ? `<b class="ch-nm">${esc(m.name)}${(d.members.find((p) => p.id === m.u) || {}).team ? ' <em class="ch-team">Birdboost</em>' : ""}</b>` : ""}
        ${m.del ? `<span>${m.delmod && !mine ? "Removed by a moderator" : m.delmod ? "Removed by a moderator" : "Message deleted"}</span>` : m.locked ? "<span>Waiting for this message's key. It arrives when another member opens their chat.</span>" : m.broken ? "<span>This message couldn't be checked, so it isn't shown.</span>"
          : `${m.p.r ? `<button class="ch-q" data-jump="${m.p.r}"><b>${esc(r ? (r.u === me ? "You" : r.name) : "Reply")}</b><span>${esc(r ? snip(r) : "An earlier message")}</span></button>` : ""}
          ${f ? (f.type === "application/pdf" ? `<button class="ch-doc" data-file="${m.s}">${I.doc}<span><b>${esc(f.name)}</b><span class="small">PDF · ${kb(f.size)} · tap to save</span></span></button>` : `<button class="ch-img" data-file="${m.s}" style="aspect-ratio:${f.w || 4}/${f.h || 3}" aria-label="Open photo">${S.files[f.id] && S.files[f.id].url ? `<img src="${S.files[f.id].url}" alt="Photo">` : '<span class="spin"></span>'}</button>`) : ""}
          ${m.p.t ? `<span class="ch-tx">${rich(m.p.t)}</span>` : ""}`}<span class="ch-t">${hm(m.at)} ${tick}</span></div>
        ${m.del || !m.p ? "" : `<button class="ch-act" data-menu="${m.s}" aria-label="Message options">${I.dots}</button>`}</div>`;
    });
    S.out.filter((o) => o.c === c).forEach((o) => { html += head(o) + `<div class="ch-m me first"><div class="ch-b pend">${o.blob ? (o.blob.prev ? `<span class="ch-img" style="aspect-ratio:${o.blob.w}/${o.blob.h}"><img src="${o.blob.prev}" alt="Photo"></span>` : `<span class="ch-doc">${I.doc}<b>${esc(o.blob.name)}</b></span>`) : ""}${o.p.t ? `<span class="ch-tx">${esc(o.p.t)}</span>` : ""}<span class="ch-t">${o.failed ? `<button data-retry="${o.id}">Not sent. Try again</button> <button data-dropm="${o.id}">Delete</button>` : retry ? "Waiting for signal…" : "Sending…"}</span></div></div>`; });
    if (bad) html += `<div class="ch-warn bad">${esc(ERR.key_changed)}</div>`;
    else if (changed) html += `<div class="ch-warn">${esc(changed.name)}'s security code changed. This happens when someone resets their chat. If you're unsure, call them to check. <button class="ch-link" data-okkey="${esc(changed.id)}">OK</button></div>`;
    if (!all.length && !S.out.some((o) => o.c === c)) html += `<p class="ch-start">Say hello 👋</p>`;
    const top = box.scrollTop; box.innerHTML = html; box.scrollTop = down && !keep ? box.scrollHeight : top;
    const on = (q, f) => $$(q, box).forEach((b) => b.onclick = () => f(b));
    on("[data-older]", () => older().catch(fail)); on("[data-jump]", (b) => openConvAt(+b.dataset.jump)); on("[data-menu]", (b) => msgDlg(S.msgs[c][b.dataset.menu]));
    on("[data-okkey]", (b) => { delete S.pins[b.dataset.okkey].changed; savePins(); drawMsgs(); });
    on("[data-retry]", (b) => { const o = S.out.find((x) => x.id === b.dataset.retry); if (o) { o.failed = null; drawMsgs(); flush(); } }); on("[data-dropm]", (b) => { S.out = S.out.filter((x) => x.id !== b.dataset.dropm); drawMsgs(); });
    on("[data-file]", (b) => openFile(S.msgs[c][b.dataset.file]));
    $$(".ch-img .spin", box).forEach((x) => { const m = S.msgs[c][x.parentNode.dataset.file]; if (m) getFile(c, m.p.f).then((u) => { if (x.isConnected) x.outerHTML = `<img src="${u}" alt="Photo">`; }).catch(() => { if (x.isConnected) x.outerHTML = '<span class="small">Photo unavailable</span>'; }); });
  }
  const openConvAt = (s) => { const el = $(`[data-s="${s}"]`); if (el) { el.scrollIntoView({ block: "center", behavior: "smooth" }); el.classList.add("hit"); setTimeout(() => el.classList.remove("hit"), 1800); } else openConv(S.cur, s); };
  async function openFile(m) {
    try { const f = m.p.f, u = await getFile(S.cur, f); if (f.type !== "application/pdf") return sheet("Photo", `<img class="ch-big" src="${u}" alt="Photo">`);
      const a = document.createElement("a"); a.href = u; a.download = f.name.replace(/(\.pdf)?$/i, ".pdf"); a.click(); } catch (e) { fail(e); }
  }

  // ---------- pop-ups ----------
  let dlg_ = null;
  function sheet(title, html) {
    if (!dlg_) { dlg_ = document.createElement("dialog"); dlg_.className = "ch-dlg"; document.body.appendChild(dlg_); dlg_.addEventListener("click", (e) => { if (e.target === dlg_) dlg_.close(); }); dlg_.addEventListener("close", () => { dlg_.innerHTML = ""; }); }
    dlg_.innerHTML = `<div class="dhead"><h3>${esc(title)}</h3><button class="x" aria-label="Close">×</button></div><div class="dbody">${html}</div>`;
    dlg_.querySelector(".x").onclick = () => dlg_.close(); if (!dlg_.open) dlg_.showModal(); return dlg_.querySelector(".dbody");
  }
  const press = (b, q, f) => $$(q, b).forEach((x) => x.onclick = async () => { x.disabled = true; try { await f(x); } catch (e) { fail(e); } finally { x.disabled = false; } });
  async function newChat() {
    const b = sheet("New private chat", '<span class="spin"></span>');
    try {
      const { people } = await call("chat_people"), list = people.filter((p) => p.dm || p.blocked); people.forEach(pin);
      b.innerHTML = `<label class="ch-search">${I.search}<input type="search" placeholder="Search by name" aria-label="Search by name"></label><div class="ch-pick">${list.map((p) => `<button class="ch-row" data-u="${p.id}" data-n="${esc(p.name.toLowerCase())}"${p.blocked ? " disabled" : ""}>${face(p, p.online)}<span class="ch-rt"><b>${esc(p.name)}${p.team ? ' <em class="ch-team">Birdboost</em>' : ""}</b>${p.blocked ? '<span class="small mute">Blocked</span>' : ""}</span></button>${p.blocked ? `<button class="ch-link" data-unblock="${p.id}">Unblock ${esc(p.name)}</button>` : ""}`).join("") || '<p class="mute">Nobody else has set up their chat yet.</p>'}</div>`;
      $("input", b).oninput = (e) => $$("[data-u]", b).forEach((r) => { r.hidden = !r.dataset.n.includes(e.target.value.toLowerCase()); });
      press(b, "[data-u]", async (x) => { const r = await call("chat_dm", { p_user: x.dataset.u }); dlg_.close(); await openConv(r.id); });
      press(b, "[data-unblock]", async (x) => { await call("chat_block", { p_user: x.dataset.unblock, p_on: false }); newChat(); });
    } catch (e) { dlg_.close(); fail(e); }
  }
  function msgDlg(m) {
    const d = S.detail[S.cur], mine = m.u === S.sess.uid;
    const b = sheet("Message", `<div class="ch-menu">${d.can.send ? "<button data-r>Reply</button>" : ""}${m.p.t ? "<button data-cp>Copy text</button>" : ""}${mine || d.can.mod ? '<button data-del class="bad">Delete for everyone</button>' : ""}${mine ? "" : '<button data-rep class="bad">Report</button>'}</div>
      <p class="small mute">${mine ? `Sent ${esc(dayOf(m.at))}, ${hm(m.at)}. Read by ${esc(d.members.filter((p) => p.id !== S.sess.uid && p.read >= m.s).map((p) => p.name).join(", ") || "nobody yet")}.` : `From ${esc(m.name)}, ${esc(dayOf(m.at))}, ${hm(m.at)}`}</p>`);
    press(b, "[data-r]", () => { S.reply = m.s; dlg_.close(); drawReply(); const t = $(".ch-form textarea"); if (t) t.focus(); });
    press(b, "[data-cp]", () => navigator.clipboard.writeText(m.p.t).then(() => { dlg_.close(); say("Copied"); }));
    press(b, "[data-del]", async () => { if (!confirm("Delete this message for everyone?")) return; await call("chat_delete", { p_conv: S.cur, p_seq: m.s }); dlg_.close(); await loadRecent(S.cur); m.del = true; delete m.p; drawMsgs(); });
    press(b, "[data-rep]", () => reportDlg(m.u, m.name));
  }
  function reportDlg(uid, name) {
    const b = sheet("Report " + name, `<form><label>What's wrong?<select name="reason"><option value="harassment">Bullying or harassment</option><option value="unsafe">I feel unsafe</option><option value="inappropriate">Inappropriate messages or photos</option><option value="spam">Spam or scam</option><option value="other">Something else</option></select></label>
      <label>Anything to add?<textarea name="note" maxlength="1000"></textarea></label><label class="ch-check"><input type="checkbox" name="inc" checked> Share the last 15 messages of this chat with the Birdboost admins</label>
      <p class="small mute">Birdboost can't read your chats, so they only see what you share here. ${esc(name)} isn't told.</p><label class="ch-check"><input type="checkbox" name="blk"> Also block ${esc(name)}</label><button class="btn g">Send report</button></form>`);
    $("form", b).onsubmit = async (e) => { e.preventDefault(); const f = e.target, bt = $("button", f); bt.disabled = true;
      try {
        const c = S.cur, { admins } = await call("chat_report_keys"); admins.forEach(pin); const to = admins.filter((a) => !a.bad), a = {};
        if (to.length) {
          const key = sod.randombytes_buf(32), n = sod.randombytes_buf(24), ms = f.inc.checked ? seqs(c).map((s) => S.msgs[c][s]).filter((m) => m.p).slice(-15).map((m) => ({ who: m.name, at: m.at, t: m.p.t, f: m.p.f ? m.p.f.type : null })) : [];
          a.p_nonce = b64(n); a.p_cipher = b64(sod.crypto_aead_xchacha20poly1305_ietf_encrypt(utf(JSON.stringify({ note: f.note.value.slice(0, 1000), ms })), utf("bb-chat-report-v1"), null, n, key));
          a.p_wraps = Object.fromEntries(to.map((x) => [x.id, b64(sod.crypto_box_seal(key, un(x.box)))]));
        }
        await call("chat_report", { p_conv: c, p_user: uid, p_reason: f.reason.value, ...a });
        if (f.blk.checked) { await call("chat_block", { p_user: uid, p_on: true }); reopen(c); }
        dlg_.close(); say("Report sent to Birdboost");
      } catch (x) { bt.disabled = false; fail(x); } };
  }
  function safety(p) {
    const mine = join(S.id.box, S.id.sign), th = join(un(p.box), un(p.sign)), two = sod.compare(mine, th) < 0 ? [mine, th] : [th, mine], h = sod.crypto_generichash(30, join(...two), utf("bb-chat-safety-v1"));
    let o = ""; for (let i = 0; i < 30; i += 5) o += String((h[i] * 2 ** 32 + h[i + 1] * 2 ** 24 + h[i + 2] * 65536 + h[i + 3] * 256 + h[i + 4]) % 1e5).padStart(5, "0") + " "; return o.trim();
  }
  const ROLE = { admin: "Group admin", mod: "Moderator" };
  function infoDlg() {
    const d = S.detail[S.cur], c = d.id, me = S.sess.uid, o = d.kind === "dm" && d.members.find((m) => m.id !== me);
    const mute = `<button data-mute>${d.muted ? "Turn notifications back on" : "Mute notifications"}</button>`;
    const b = sheet(d.kind === "dm" ? o.name : d.name, d.kind === "dm" ? `<div class="ch-menu">${mute}<button data-block>${d.blocked ? "Unblock" : "Block"} ${esc(o.name)}</button><button data-rep class="bad">Report ${esc(o.name)}</button></div>
        ${o.box ? `<div class="ch-sub">Security code</div><div class="ch-code">${esc(safety(o))}</div><p class="small mute">Want to be certain this chat is private? Compare these numbers with ${esc(o.name.split(" ")[0])} in person or on a call. If they match on both phones, nobody is in between.</p>` : ""}`
      : `${d.about ? `<p>${esc(d.about)}</p>` : ""}<div class="ch-menu">${mute}${d.can.edit ? "<button data-edit>Edit group</button>" : ""}${d.can.add ? "<button data-add>Add people</button>" : ""}</div>
        <div class="ch-sub">${d.members.length} members</div>${d.members.map((m) => `<div class="ch-row">${face(m, m.online)}<span class="ch-rt"><b>${esc(m.name)}${m.id === me ? " (you)" : ""}${m.team ? ' <em class="ch-team">Birdboost</em>' : ""}</b><span class="small mute">${ROLE[m.role] || (m.box ? "Member" : "Hasn't set up chat yet")}${m.silenced ? " · messages paused" : ""}</span></span>
          ${m.id !== me && m.role !== "admin" && (d.can.admin || (d.can.mod && m.role === "member")) ? `<button class="btn sm" data-man="${m.id}">Manage</button>` : ""}</div>`).join("")}
        <p class="small mute">${d.share_history ? "People added to this group can read its earlier messages." : "People added to this group can't read earlier messages."} Someone who leaves can't read anything new.</p><div class="ch-menu"><button data-leave class="bad">Leave group</button></div>`);
    press(b, "[data-mute]", async () => { await call("chat_mute", { p_conv: c, p_hours: d.muted ? 0 : 87600 }); await loadDetail(c, true); soon(); say(d.muted ? "Notifications are on" : "Muted"); infoDlg(); });
    press(b, "[data-block]", async () => { if (!d.blocked && !confirm(`Block ${o.name}? You won't be able to message each other.`)) return; await call("chat_block", { p_user: o.id, p_on: !d.blocked }); dlg_.close(); await reopen(c); });
    press(b, "[data-rep]", () => reportDlg(o.id, o.name));
    press(b, "[data-leave]", async () => { if (!confirm("Leave this group? You can only come back if someone adds you.")) return; await call("chat_group", { p_conv: c, p_do: "leave" }); dlg_.close(); closeConv(); await sync(); });
    press(b, "[data-man]", (x) => { const m = d.members.find((y) => y.id === x.dataset.man), g = (doit, data) => async () => { await call("chat_group", { p_conv: c, p_do: doit, p_user: m.id, p_data: data }); await reopen(c); infoDlg(); };
      const z = sheet(m.name, `<div class="ch-menu"><button data-sil>${m.silenced ? "Let them send messages again" : "Pause their messages"}</button>${d.can.admin ? `<button data-mod>${m.role === "mod" ? "Remove as moderator" : "Make moderator"}</button><button data-rm class="bad">Remove from group</button>` : ""}</div>`);
      if (m.role === "mod") $("[data-sil]", z).remove(); press(z, "[data-sil]", g("silence", { on: !m.silenced })); press(z, "[data-mod]", g("role", { role: m.role === "mod" ? "member" : "mod" })); press(z, "[data-rm]", async () => { if (confirm(`Remove ${m.name}?`)) await g("remove")(); }); });
    press(b, "[data-add]", async () => { const { people } = await call("chat_people"), l = people.filter((p) => !d.members.some((m) => m.id === p.id)), z = sheet("Add people", l.length ? `<form>${l.map((p) => `<label class="ch-check"><input type="checkbox" value="${p.id}"> ${esc(p.name)}</label>`).join("")}<p class="small mute">People show up here once they've set up their chat.</p><button class="btn g">Add</button></form>` : '<p class="mute">Everyone who has set up chat is already here.</p>');
      const f = $("form", z); if (f) f.onsubmit = async (e) => { e.preventDefault(); const u = $$("input:checked", f).map((i) => i.value); if (!u.length) return; try { await call("chat_group", { p_conv: c, p_do: "add", p_users: u }); await reopen(c); infoDlg(); } catch (x) { fail(x); } }; });
    press(b, "[data-edit]", () => { const z = sheet("Edit group", `<form><label>Name<input name="name" maxlength="60" value="${esc(d.name)}" required></label><label>About<textarea name="about" maxlength="400">${esc(d.about || "")}</textarea></label><label>Picture<input name="pic" type="file" accept="image/*"></label><button class="btn g">Save</button></form>`), f = $("form", z);
      f.onsubmit = async (e) => { e.preventDefault(); try { const p = { name: f.elements.name.value, about: f.about.value }; if (f.pic.files[0]) p.image = await groupImage(f.pic.files[0]); await call("chat_group", { p_conv: c, p_do: "edit", p_data: p }); dlg_.close(); await reopen(c); soon(); } catch (x) { fail(x); } }; });
  }
  async function securityDlg() {
    const b = sheet("Chat security", '<span class="spin"></span>');
    try {
      const d = await call("chat_my_sessions"), K = { login: "Logged in", setup: "Chat set up", recovered: "Recovered with the code", login_failed: "Wrong password", login_locked: "Locked after wrong tries" };
      b.innerHTML = `<div class="ch-sub">Where you're logged in</div>${d.sessions.map((s) => `<div class="ch-row"><span class="ch-rt"><b>${esc(s.device)}${s.here ? ' <em class="ch-team">This device</em>' : ""}</b><span class="small mute">Last used ${esc(shortDay(s.seen))} · network ${esc(s.net || "unknown")}</span></span>${s.here ? "" : `<button class="btn sm bad" data-end="${s.id}">Log out</button>`}</div>`).join("")}
        <div class="row">${d.sessions.length > 1 ? '<button class="btn sm" data-endall>Log out all other devices</button>' : ""}<button class="btn sm" data-out>Lock chat on this device</button></div>
        <label class="ch-check"><input type="checkbox" data-on${d.show_online ? " checked" : ""}> Show others when I'm online</label>
        <details><summary>Change my chat password</summary><form>${pwField("old", "Current chat password", "current-password")}${pwField("pw", "New chat password", "new-password", "At least 10 letters or numbers.")}${pwField("pw2", "Type it again", "new-password")}<p class="ch-err" role="alert"></p><button class="btn g">Change password</button><p class="small mute">Your other devices are logged out. Your recovery code stays the same.</p></form></details>
        <details><summary>Get a new recovery code</summary><form data-newrec><p class="small mute">Lost your recovery code? Make a new one. The old one stops working.</p>${pwField("old", "Chat password", "current-password")}<p class="ch-err" role="alert"></p><button class="btn g">Make a new code</button></form></details>
        <details><summary>Recent logins</summary>${d.logins.map((l) => `<p class="small">${esc(K[l.kind])} · ${esc(dayOf(l.at))}, ${hm(l.at)}${l.device ? " · " + esc(l.device) : ""}${l.net ? " · " + esc(l.net) : ""}</p>`).join("")}</details>
        <details><summary>How your chats are protected</summary><p class="small">Messages, photos and documents are scrambled on your phone and only unscrambled on the phones of the people in the chat. Birdboost admins can't read private chats or groups they're not in. They can see group names, who is in a group, and when messages were sent. If you report someone, admins see only what you choose to share. Anyone you message can still copy or screenshot what you send.</p></details>`;
      press(b, "[data-end]", async (x) => { await call("chat_revoke", { p_session: x.dataset.end }); say("Logged out"); securityDlg(); });
      press(b, "[data-endall]", async () => { await call("chat_revoke"); say("Other devices are logged out"); call("chat_alerts_seen").catch(() => {}); S.alerts = []; securityDlg(); });
      press(b, "[data-out]", async () => { dlg_.close(); await api.signOut(); S.view = "load"; begin(); });
      $("[data-on]", b).onchange = (e) => call("chat_prefs", { p_show_online: e.target.checked }).catch(fail);
      const nr = $("[data-newrec]", b); nr.onsubmit = async (e) => { e.preventDefault(); const bt = $("button", nr); bt.disabled = true;
        try { const h = await call("chat_hello", { p_code: code() }, true), k = await fromPassword(nr.old.value, un(h.salt)), rec = newRecovery(), r = fromRecovery(rec);
          await call("chat_new_recovery", { p_proof: k.proof, p_rproof: r.proof, p_rsealed: seal(S.id.seeds, r.wrap) });
          sheet("Your new recovery code", `<p>Write this down or save it somewhere private. It's the only way back in if you forget your chat password.</p><div class="codebox ch-rec">${esc(rec)}</div>`); } catch (x) { $(".ch-err", nr).textContent = errText(x); bt.disabled = false; } };
      const f = $("form", b); f.onsubmit = async (e) => { e.preventDefault(); const er = $(".ch-err", f), bt = $("button", f); S.hello = S.hello || { name: S.me.name }; er.textContent = badPassword(f) || ""; if (er.textContent) return; bt.disabled = true;
        try { const h = await call("chat_hello", { p_code: code() }, true), old = await fromPassword(f.old.value, un(h.salt)), salt = sod.randombytes_buf(16), k = await fromPassword(f.pw.value, salt);
          await call("chat_password", { p_old: old.proof, p_salt: b64(salt), p_proof: k.proof, p_sealed: seal(S.id.seeds, k.wrap) }); dlg_.close(); say("Chat password changed"); } catch (x) { er.textContent = errText(x); bt.disabled = false; } };
    } catch (e) { dlg_.close(); fail(e); }
  }

  // ---------- what the pages use ----------
  const api = window.BBChat = {
    // o: { db, code(), team, email(), toast(msg, bad), onUnread(n), codeError(err), foot }
    init(o) {
      O = o;
      setInterval(() => { if (S.sess && S.me && !document.hidden) (S.live || !S.cur ? sync() : catchUp()).catch(() => {}); }, 25000);
      setInterval(() => { if (S.sess && S.me && !S.live && !document.hidden && S.cur) openNew().catch(() => {}); }, 6000);
      document.addEventListener("visibilitychange", () => { if (!document.hidden) catchUp(); }); addEventListener("online", () => { retry = 0; catchUp(); });
      const vv = window.visualViewport, fit = () => { document.documentElement.style.setProperty("--vvh", (vv ? vv.height : innerHeight) + "px"); document.documentElement.style.setProperty("--vvt", (vv ? vv.offsetTop : 0) + "px"); };
      if (vv) { vv.addEventListener("resize", fit); vv.addEventListener("scroll", fit); } fit();
    },
    mount(el) { root = el; if (S.view === "inbox" && S.sess) { draw(); soon(); } else if (S.view === "saved") draw(); else { S.view = "load"; begin(); } },
    unmount() { if (root) keepDraft(); root = null; S.cur = null; document.body.classList.remove("ch-open"); },
    resume() { if (!S.sess) return begin(); }, unread,
    async signOut() { const t = S.sess && S.sess.token; if (!t) { const r = await recall().catch(() => 0); if (r) await O.db.rpc("chat_logout", { p_token: r.token }).then(() => {}, () => {}); } wipe(); S.view = "load"; S.note = ""; try { await store.del(slot()); } catch (_) {} if (t) await O.db.rpc("chat_logout", { p_token: t }).then(() => {}, () => {}); },
    ready: () => !!S.id, groupImage,
    openReport(r) { if (!S.id || !r.sealed) return null; try { return JSON.parse(sod.to_string(sod.crypto_aead_xchacha20poly1305_ietf_decrypt(null, un(r.cipher), utf("bb-chat-report-v1"), un(r.nonce), sod.crypto_box_seal_open(un(r.sealed), S.id.box, S.id.boxSk)))); } catch (_) { return null; } },
  };
})();
