/* Birdboost Early Birds: the customer list anyone can join.
   (The Flock is the ambassadors. Early Birds is for customers, and has no limit.)
   Any element with data-early-birds becomes the sign-up: email, a welcome code for the first order,
   and the button to join the WhatsApp Channel. The channel link and the discount are set in the admin page.
   It remembers the ambassador link (?code=) and the ad link (?ad=) the person arrived on.
   Needs: portal/config.js and assets/site.js loaded first. */
(() => {
  "use strict";
  const slots = document.querySelectorAll("[data-early-birds]");
  if (!slots.length) return;
  const { esc, store } = window.BB;
  const CFG = window.BB_CONFIG || {};
  const FORMSPREE = "https://formspree.io/f/mdegjvad"; // the backup if the database can't be reached
  const hasDB = !!(CFG.SUPABASE_URL && CFG.SUPABASE_ANON_KEY && !/PASTE/.test(CFG.SUPABASE_URL));
  const rpc = (fn, body) => fetch(CFG.SUPABASE_URL + "/rest/v1/rpc/" + fn, { method: "POST",
    headers: { apikey: CFG.SUPABASE_ANON_KEY, Authorization: "Bearer " + CFG.SUPABASE_ANON_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body || {}) }).then((r) => r.ok ? r.json() : Promise.reject(new Error("http " + r.status)));
  const isEB = (c) => /^EB[A-Z0-9]{6}$/.test(c || "");
  const WA = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor"><path d="M12 2a10 10 0 00-8.6 15.1L2 22l5-1.3A10 10 0 1012 2zm0 18.2a8.2 8.2 0 01-4.2-1.1l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1112 20.2zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 01-3.3-2.9c-.3-.4.3-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 00-.7.3 3 3 0 00-.9 2.2 5.2 5.2 0 001.1 2.7 11.8 11.8 0 004.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 001.8-1.2 2.2 2.2 0 00.1-1.3c0-.1-.2-.2-.4-.3z"/></svg>';

  let info = { percent: null, channel: null };
  const infoReady = hasDB ? rpc("early_birds_info").then((d) => { if (d && typeof d === "object") info = d; }).catch(() => {}) : Promise.resolve();

  const perks = () => [
    ["First access", "Early Birds see every new drop before it's announced, and get the first chance to order."],
    [info.percent ? `${info.percent}% off` : "A welcome gift", "Your own welcome code for your first order from the Nest."],
    ["News first", "Restocks, events and what's coming next, straight to you."],
  ];
  const channelBtn = (cls = "o") => info.channel ? `<a class="btn ${cls} eb-wa" href="${esc(info.channel)}" target="_blank" rel="noopener">${WA}<span>Join the WhatsApp Channel</span></a>` : "";

  function doneHtml(me) {
    const code = me.code && !me.used ? me.code : "";
    return `<div class="eb-done" role="status">
      <p class="eb-k">You're an Early Bird${me.name ? ", " + esc(me.name) : ""}.</p>
      ${code ? `<p>Your welcome code${info.percent ? ` for <b>${esc(info.percent)}% off</b> your first order` : ""}:</p>
        <div class="eb-code"><b>${esc(code)}</b><button class="btn o sm" type="button" data-eb-copy="${esc(code)}">Copy</button></div>
        <p class="mute small">It's already filled in when you order in the Nest on this phone or computer.</p>`
      : me.used ? `<p class="mute">Your welcome code has been used. You'll still be first to hear about every drop.</p>`
      : `<p class="mute">You're on the list. We'll send your welcome code to ${esc(me.email || "your email")}.</p>`}
      <div class="eb-row">${channelBtn("g")}<a class="btn o" href="${esc(window.BB.root)}nest/">Enter the Nest <span class="arr">→</span></a></div>
      <button class="eb-other" type="button" data-eb-reset>Not you? Use another email</button>
    </div>`;
  }
  function formHtml(id) {
    return `<form class="eb-form" novalidate>
      <label for="${id}-n">First name <small>(optional)</small></label><input class="field" id="${id}-n" name="name" autocomplete="given-name" maxlength="60">
      <label for="${id}-e">Email</label><input class="field" id="${id}-e" name="email" type="email" autocomplete="email" inputmode="email" required maxlength="160">
      <label class="agree" for="${id}-ok"><input type="checkbox" id="${id}-ok" name="consent" value="yes"><span>I'm 16 or older, and I agree to get news and my welcome code from Birdboost by email. I've read the <a href="${esc(window.BB.root)}privacy/" target="_blank">Privacy Policy</a>.</span></label>
      <p class="err" role="alert"></p>
      <button class="btn w">Join Early Birds <span class="arr">→</span></button>
      <p class="mute small eb-fine">Free, and you can leave any time: every email has an unsubscribe link. We only use your email for Birdboost news.</p>
      ${info.channel ? `<div class="eb-or"><span>or</span></div>${channelBtn("o")}` : ""}
    </form>`;
  }

  function mount(el, i) {
    const id = "eb" + i, page = el.dataset.earlyBirds || "site", compact = el.hasAttribute("data-compact");
    const paint = () => {
      const me = store.get("bb-eb", null);
      // keep anything already typed when the page refreshes the box
      const was = {}, act = document.activeElement && el.contains(document.activeElement) ? document.activeElement.name : null;
      el.querySelectorAll("form input").forEach((x) => { was[x.name] = x.type === "checkbox" ? x.checked : x.value; });
      el.innerHTML = `<div class="eb${compact ? " eb-compact" : ""}">
        <div class="eb-copy">
          <div class="label">${el.dataset.idx ? `<span class="idx">${esc(el.dataset.idx)}</span>` : ""}<b>The customer list</b></div>
          <h2 class="eb-h">Early <span class="serif">Birds</span></h2>
          <p class="eb-lead">First to every drop. Join the list, get your welcome code, and hear about new pieces before anyone else.</p>
          ${compact ? "" : `<ul class="eb-perks">${perks().map(([b, t], k) => `<li><span class="idx">${["i.", "ii.", "iii."][k]}</span><b>${esc(b)}</b><span>${esc(t)}</span></li>`).join("")}</ul>`}
        </div>
        <div class="eb-box">${me && me.email ? doneHtml(me) : formHtml(id)}</div></div>`;
      el.querySelectorAll("form input").forEach((x) => { if (!was[x.name]) return; if (x.type === "checkbox") x.checked = true; else x.value = was[x.name]; });
      if (act) { const x = el.querySelector(`form [name="${act}"]`); if (x) x.focus(); }
      wire();
    };
    const wire = () => {
      const f = el.querySelector("form");
      const copy = el.querySelector("[data-eb-copy]");
      if (copy) copy.onclick = async () => { try { await navigator.clipboard.writeText(copy.dataset.ebCopy); copy.textContent = "Copied"; } catch (e) { copy.textContent = copy.dataset.ebCopy; } };
      const reset = el.querySelector("[data-eb-reset]");
      if (reset) reset.onclick = () => { store.set("bb-eb", null); paintAll(); el.querySelector("input[name=email]").focus(); };
      if (!f) return;
      f.onsubmit = async (e) => {
        e.preventDefault();
        const err = f.querySelector(".err"), btn = f.querySelector("button"), email = f.email.value.trim(), name = f.elements.name.value.trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) { err.textContent = "Please add an email like name@example.com."; f.email.setAttribute("aria-invalid", "true"); f.email.focus(); return; }
        f.email.removeAttribute("aria-invalid"); err.textContent = "";
        if (!f.consent.checked) { err.textContent = "Please tick the box to say you're 16 or older and happy to get our emails."; f.consent.closest(".agree").classList.add("bad"); f.consent.focus(); return; }
        f.consent.closest(".agree").classList.remove("bad");
        btn.disabled = true; btn.textContent = "Joining...";
        const cur = (store.get("bb-code", null) || {}).code || "";
        const amb = isEB(cur) ? "" : cur, ad = window.BB.ad ? window.BB.ad() : "";
        let me = null;
        if (hasDB) {
          try {
            const d = await rpc("early_bird_join", { p_email: email, p_name: name || null, p_code: amb || null, p_ad: ad || null, p_page: page });
            if (d && d.ok) me = { email, name: name.split(" ")[0], code: d.code || "", used: !!d.used };
            else if (d && d.error === "bad_email") { err.textContent = "Please check your email."; btn.disabled = false; btn.innerHTML = 'Join Early Birds <span class="arr">→</span>'; return; }
          } catch (x) { console.warn("Early Birds not saved in the admin page:", x && x.message); }
        }
        if (!me) {
          // The database couldn't be reached: send it by email so nobody is lost.
          const fd = new FormData();
          fd.append("_subject", "New Early Bird: " + email); fd.append("form", "Early Birds sign-up");
          fd.append("email", email); fd.append("_replyto", email); if (name) fd.append("name", name);
          if (amb) fd.append("ambassador_code", amb); if (ad) fd.append("ad", ad); fd.append("page", page); fd.append("consent", "yes: 16 or older, agreed to emails and the Privacy Policy");
          fd.append("saved_in_admin", "no, only in this email (send them a welcome code yourself)");
          try { const r = await fetch(FORMSPREE, { method: "POST", body: fd, headers: { Accept: "application/json" } }); if (r.ok) me = { email, name: name.split(" ")[0], code: "" }; } catch (x) {}
        }
        if (!me) { err.textContent = "We couldn't add you just now. Check your connection and try again."; btn.disabled = false; btn.innerHTML = 'Join Early Birds <span class="arr">→</span>'; return; }
        store.set("bb-eb", me);
        // the welcome code is filled in at checkout (an ambassador who brought them in keeps the credit)
        if (me.code) store.set("bb-code", { code: me.code, t: Date.now() });
        paintAll();
        const box = el.querySelector(".eb-done"); if (box) { box.setAttribute("tabindex", "-1"); box.focus({ preventScroll: true }); }
      };
    };
    el._paint = paint;
    paint();
  }
  const paintAll = () => slots.forEach((el) => el._paint && el._paint());
  slots.forEach(mount);
  infoReady.then(paintAll);
  addEventListener("storage", (e) => { if (e.key === "bb-eb") paintAll(); });
  window.BBEarlyBirds = { info: () => info };
})();
