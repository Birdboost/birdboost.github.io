/* Birdboost: the personal invitation page.
   Reads the person's link name from the address (/invite/john, or /invite/?to=john),
   asks the database for their invitation (name, personal note, who it's from) and the
   page wording, then fills in the page. Without the database it still works: the name
   comes from the link, and the wording from invite/config.js. */
(() => {
  "use strict";
  const C = Object.assign({}, window.BB_INVITE || {});
  const DB = window.BB_CONFIG || {};
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const RM = matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* ---------- who is this for? ---------- */
  const q = new URLSearchParams(location.search);
  const fromPath = (location.pathname.match(/\/invite\/([^/?#]+)\/?$/) || [])[1] || "";
  const cleanSlug = (s) => { s = s || ""; try { s = decodeURIComponent(s); } catch (e) {} return String(s || "").toLowerCase().replace(/[^a-z0-9-]/g, "").replace(/^-+|-+$/g, "").slice(0, 40); };
  const slug = cleanSlug(q.get("to") || fromPath);
  const via = cleanSlug(q.get("via"));          // came from a friend's share
  const preview = q.has("preview");              // the admin's preview: don't count it as opened
  // Show the pretty address (/invite/john) even when we arrived through the redirect.
  if (slug && q.get("to") && history.replaceState) {
    q.delete("to");
    const rest = q.toString();
    history.replaceState(null, "", location.pathname.replace(/\/invite\/.*$/, "/invite/") + slug + (rest ? "?" + rest : "") + location.hash);
  }
  // A name from the link alone: "john" → "John", "mary-jane" → "Mary Jane". Only for links that look like a name.
  const nameFromSlug = (s) => /^[a-z]{2,20}(-[a-z]{2,20})?$/.test(s) ? s.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ") : "";

  let person = { name: nameFromSlug(slug), message: "", inviter: "" };
  let friend = "";

  /* ---------- the page's wording ---------- */
  const lines = (v) => Array.isArray(v) ? v.map((x) => Array.isArray(x) ? x : [String(x), ""]) : String(v || "").split("\n").map((l) => l.trim()).filter(Boolean)
    .map((l) => { const i = l.indexOf("|"); return i < 0 ? [l, ""] : [l.slice(0, i).trim(), l.slice(i + 1).trim()]; });
  function applyPage(p) {
    if (!p || typeof p !== "object") return;
    const map = { apply_url: "APPLY_URL", share_text: "SHARE_TEXT", intro: "INTRO", why: "WHY", role: "ROLE", more: "MORE", expect: "EXPECT", who: "WHO", inviter: "DEFAULT_INVITER" };
    for (const k in map) if (p[k] != null && String(p[k]).trim() !== "") C[map[k]] = p[k];
    ["ROLE", "MORE", "EXPECT"].forEach((k) => { C[k] = lines(C[k]).filter(([t]) => t); });
    C.WHO = lines(C.WHO).map(([t, d]) => d ? t + " " + d : t);
  }
  applyPage({});

  const ICONS = [
    '<path d="M12 3l2.6 5.6 6 .7-4.5 4.1 1.2 6L12 16.5 6.7 19.4l1.2-6L3.4 9.3l6-.7z"/>',
    '<path d="M4 20V10M10 20V4M16 20v-8M22 20H2"/>',
    '<rect x="3" y="5" width="18" height="14" rx="3"/><circle cx="12" cy="12" r="3.2"/>',
    '<path d="M8 2v4M16 2v4M3 9h18"/><rect x="3" y="4" width="18" height="17" rx="3"/>',
    '<circle cx="8" cy="9" r="3"/><circle cx="17" cy="10" r="2.4"/><path d="M2.5 20a5.5 5.5 0 0111 0M14 20a4 4 0 017.5-1"/>',
    '<path d="M12 21s-7-4.4-9.3-9A5.2 5.2 0 0112 6a5.2 5.2 0 019.3 6c-2.3 4.6-9.3 9-9.3 9z"/>',
    '<path d="M20 12v9H4v-9M2 7h20v5H2zM12 21V7M12 7S10.5 2.5 7.5 3.5 9 7 12 7zm0 0s1.5-4.5 4.5-3.5S15 7 12 7z"/>',
    '<path d="M12 20V10M12 10c0-4 3-6 7-6 0 4-3 6-7 6zM12 14c0-3-2.4-5-6-5 0 3 2.4 5 6 5z"/>',
  ];
  const svg = (i) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[i % ICONS.length]}</svg>`;

  /* ---------- reveal on scroll (for everything this script draws) ---------- */
  const io = "IntersectionObserver" in window && !RM
    ? new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -10% 0px" })
    : null;
  const watch = (root) => $$(".rv", root).forEach((el) => io ? io.observe(el) : el.classList.add("in"));

  function applyLink() {
    let u;
    try { u = new URL(C.APPLY_URL || "../flock/#apply", location.href); } catch (e) { u = new URL("../flock/#apply", location.href); }
    if (slug) { u.searchParams.set("src", "invite"); u.searchParams.set("ref", person.slug || slug); }
    else if (friend && via) { u.searchParams.set("src", "invite-friend"); u.searchParams.set("ref", via); }
    else u.searchParams.set("src", "invite");
    return u.href;
  }
  function shareLink() {
    // Friends get the general invitation, with a note of who passed it on.
    const u = new URL(location.origin + location.pathname.replace(/\/invite\/.*$/, "/invite/"));
    const who = person.slug || slug || (friend ? via : "");
    if (who) u.searchParams.set("via", who);
    return u.href;
  }
  const shareText = () => String(C.SHARE_TEXT || "").replace(/\{brand\}/g, C.BRAND || "Birdboost").replace(/\{link\}/g, shareLink());

  /* ---------- paint ---------- */
  function paint() {
    const name = person.name;
    const first = name.split(" ")[0];
    const h1 = $("#h1");
    h1.classList.toggle("generic", !name);
    $("[data-name-line]").innerHTML = name ? `${esc(name)}<span class="c">,</span>` : "";
    $("[data-name-line]").hidden = !name;
    $("[data-card-name]").textContent = name || "You";
    $("[data-eyebrow]").textContent = friend ? `${friend} thought of you` : name ? "A personal invitation" : "An invitation";
    $("[data-community]").textContent = C.COMMUNITY || "The Flock";
    $("[data-from]").textContent = person.inviter || (friend ? `${friend}, via ${C.BRAND}` : C.DEFAULT_INVITER);
    document.title = (name ? `${first}, you've been personally invited` : "You've been personally invited") + " · " + (C.BRAND || "Birdboost");

    $("[data-join]").innerHTML = (name ? `${esc(first)}, we'd like you ` : "We'd like you ") + '<span class="serif">to join us.</span>';
    const note = person.message ? person.message : friend ? `${friend} was invited to apply to ${C.COMMUNITY || "the Flock"}, and thought you'd be a great fit too. So here's your invitation.` : "";
    $("[data-note]").hidden = !note;
    if (note) {
      $("[data-note-text]").textContent = note;
      $("[data-note-sig]").textContent = person.message ? "— " + (person.inviter || C.DEFAULT_INVITER) : "— " + (C.DEFAULT_INVITER || "Birdboost");
    }

    $("[data-t=INTRO]").textContent = C.INTRO;
    $("[data-why]").innerHTML = esc(C.WHY).replace(/^You(&#39;re| are)/, "<em>You$1</em>");

    $("[data-roles]").innerHTML = C.ROLE.map(([t, d], i) => `<article class="role rv${i % 3 ? " d" + (i % 3) : ""}" tabindex="0"><span class="n">0${i + 1}</span><div><h3>${esc(t)}</h3><p>${esc(d)}</p></div></article>`).join("");
    $("[data-traits]").innerHTML = C.MORE.map(([t, d], i) => `<li class="rv${i % 2 ? " d1" : ""}"><span class="k">${String(i + 1).padStart(2, "0")}</span><b>${esc(t)}</b>${d ? `<span class="d">${esc(d)}</span>` : ""}</li>`).join("");
    $("[data-expect]").innerHTML = C.EXPECT.map(([t, d], i) => `<div class="ex rv${i % 4 ? " d" + Math.min(3, i % 4) : ""}"><span class="ic">${svg(i)}</span><h3>${esc(t)}</h3>${d ? `<p>${esc(d)}</p>` : ""}</div>`).join("");
    $("[data-who]").innerHTML = C.WHO.map((w) => `<li${w.length > 18 ? ' class="long"' : ""}>${esc(w)}</li>`).join("");
    $("[data-social]").innerHTML = (C.SOCIAL || []).map(([n, u]) => /^https:\/\//.test(u) ? `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}</a>` : "").join("");

    const al = applyLink();
    $$("[data-apply]").forEach((a) => { a.href = al; });
    $("[data-share=wa]").href = "https://wa.me/?text=" + encodeURIComponent(shareText());
    $("[data-share-preview]").textContent = shareText();

    watch(document);
    lightWords();
    tapRoles();
  }

  /* Who we're looking for: each word lights up as it reaches the middle of the screen. */
  let wordsIO;
  function lightWords() {
    const words = $$("[data-who] li");
    if (RM || !("IntersectionObserver" in window)) { words.forEach((w) => w.classList.add("lit")); return; }
    if (wordsIO) wordsIO.disconnect();
    wordsIO = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) e.target.classList.add("lit"); }), { rootMargin: "0px 0px -45% 0px" });
    words.forEach((w) => wordsIO.observe(w));
  }
  /* Role cards: on phones the one in the middle of the strip is highlighted. */
  function tapRoles() {
    const strip = $("[data-roles]");
    if (!("IntersectionObserver" in window) || !matchMedia("(max-width:1020px)").matches) return;
    const o = new IntersectionObserver((es) => es.forEach((e) => e.target.classList.toggle("on", e.intersectionRatio > .85)), { root: strip, threshold: [0, .85, 1] });
    $$(".role", strip).forEach((r) => o.observe(r));
  }

  /* ---------- sharing ---------- */
  const toastEl = $("#toast"); let tt;
  function toast(m) { toastEl.textContent = m; toastEl.classList.add("on"); clearTimeout(tt); tt = setTimeout(() => toastEl.classList.remove("on"), 3200); }
  async function copy(text) {
    try { await navigator.clipboard.writeText(text); return true; }
    catch (e) {
      const t = document.createElement("textarea"); t.value = text; t.setAttribute("readonly", ""); t.style.cssText = "position:fixed;opacity:0";
      document.body.appendChild(t); t.select(); let ok = false; try { ok = document.execCommand("copy"); } catch (e2) {} t.remove(); return ok;
    }
  }
  const canShare = !!navigator.share;
  if (canShare) { $("[data-share=native]").hidden = false; $("[data-share=more]").hidden = false; }
  async function nativeShare() {
    try { await navigator.share({ title: `${C.BRAND} ambassador invitation`, text: shareText().replace(shareLink(), "").trim(), url: shareLink() }); } catch (e) {}
  }
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-share]"); if (!b) return;
    const k = b.dataset.share;
    if (k === "native" || k === "more") { e.preventDefault(); return nativeShare(); }
    if (k === "copy") { e.preventDefault(); toast(await copy(shareLink()) ? "Link copied. Send it to your friend." : "Couldn't copy. Press and hold the message below to copy it."); }
    if (k === "ig") {
      e.preventDefault();
      const ok = await copy(shareText());
      toast(ok ? "Message copied. Paste it in an Instagram DM." : "Press and hold the message below to copy it.");
      if (ok) setTimeout(() => window.open("https://www.instagram.com/direct/inbox/", "_blank", "noopener"), 900);
    }
  });

  /* ---------- scroll: header, reading bar, sticky apply ---------- */
  const top = $("#top"), dock = $("#dock"), hero = $("#chosen"), applyS = $("#apply"), friendS = $("#friend");
  let ticking = false;
  function onScroll() {
    ticking = false;
    const y = scrollY, H = document.documentElement.scrollHeight - innerHeight;
    top.classList.toggle("solid", y > 30);
    top.style.setProperty("--read", H > 0 ? (y / H).toFixed(4) : 0);
    const pastHero = hero.getBoundingClientRect().bottom < 80;
    const atEnd = applyS.getBoundingClientRect().top < innerHeight * .85;
    dock.classList.toggle("show", pastHero && !atEnd);
    void friendS;
  }
  addEventListener("scroll", () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, { passive: true });
  onScroll();

  /* ---------- the card leans toward your finger or mouse (gently) ---------- */
  const card = $("#inv");
  if (!RM && matchMedia("(pointer:fine)").matches) {
    const wrap = card.parentElement;
    wrap.addEventListener("pointermove", (e) => {
      const r = card.getBoundingClientRect();
      card.style.setProperty("--ry", (((e.clientX - r.left) / r.width - .5) * 10).toFixed(2) + "deg");
      card.style.setProperty("--rx", (-((e.clientY - r.top) / r.height - .5) * 8).toFixed(2) + "deg");
    });
    wrap.addEventListener("pointerleave", () => { card.style.setProperty("--rx", "0deg"); card.style.setProperty("--ry", "0deg"); });
  }

  /* ---------- load the invitation, then open the curtain ---------- */
  const go = () => { if (!document.body.classList.contains("ready")) { paint(); requestAnimationFrame(() => document.body.classList.add("ready")); } };
  paint();
  const rpc = (args) => fetch(DB.SUPABASE_URL + "/rest/v1/rpc/public_invite", {
    method: "POST", headers: { apikey: DB.SUPABASE_ANON_KEY, Authorization: "Bearer " + DB.SUPABASE_ANON_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  }).then((r) => r.ok ? r.json() : null);
  if (DB.SUPABASE_URL && DB.SUPABASE_ANON_KEY && !/PASTE/.test(DB.SUPABASE_URL)) {
    const timer = setTimeout(go, 1400); // slow connection: show the page with the name from the link
    // Count an open only once per visit, and never for the admin's preview.
    let seen = false; try { seen = sessionStorage.getItem("bb-inv-" + slug) === "1"; } catch (e) {}
    Promise.all([
      rpc({ p_slug: slug || null, p_track: !!slug && !preview && !seen }).catch(() => null),
      via && !slug ? rpc({ p_slug: via, p_track: false }).catch(() => null) : Promise.resolve(null),
    ]).then(([d, f]) => {
      if (d) {
        applyPage(d.page);
        if (d.invite) { person = { slug: d.invite.slug, name: d.invite.name || person.name, message: d.invite.message || "", inviter: d.invite.inviter || "" }; try { sessionStorage.setItem("bb-inv-" + slug, "1"); } catch (e) {} }
      }
      if (f && f.invite) friend = (f.invite.name || "").split(" ")[0];
      else if (via && !slug) friend = nameFromSlug(via).split(" ")[0];
      clearTimeout(timer);
      paint(); go();
    });
  } else { if (via && !slug) friend = nameFromSlug(via).split(" ")[0]; go(); }
})();
