/* The Flock calendar: one month at a glance, shared by the ambassador portal
   and the admin page. Tasks are blue, events yellow, campaigns pink, so on a
   day with more than one kind of thing every mark has its own colour.

   BBCal.render(el, {
     items: [{ kind: "task"|"event"|"campaign", id, title, start: "YYYY-MM-DD", end?: "YYYY-MM-DD", time?, place?, status? }],
     onOpen(kind, id),           // tap on an item
     onAdd(kind, date),          // admin only: shows "Add on this day" buttons
     undated: number,            // items with no date, shown as a note
   })
*/
(function () {
  const TZ = "Africa/Harare";
  const KINDS = { task: ["Task", "Tasks"], event: ["Event", "Events"], campaign: ["Campaign", "Campaigns"] };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  // A day in Harare time, as YYYY-MM-DD.
  const dayOf = (d) => {
    if (!d) return null;
    if (typeof d === "string" && d.length === 10) return d;
    return new Date(d).toLocaleDateString("en-CA", { timeZone: TZ });
  };
  const today = () => dayOf(new Date());
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return { y, m, d }; };
  const addDays = (s, n) => { const { y, m, d } = parse(s); const t = new Date(Date.UTC(y, m - 1, d + n)); return t.toISOString().slice(0, 10); };
  const longDay = (s) => { const { y, m, d } = parse(s); return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-GB", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" }); };
  const shortDay = (s) => { const { y, m, d } = parse(s); return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }); };
  const monthName = (y, m) => new Date(Date.UTC(y, m - 1, 15)).toLocaleDateString("en-GB", { timeZone: "UTC", month: "long", year: "numeric" });

  const state = { month: null, sel: null, hide: {} };

  // Which items fall on a day (an item with an end date covers every day up to it).
  function onDay(items, day) {
    return items.filter((x) => x.start && (x.start === day || (x.end && x.end > x.start && day >= x.start && day <= x.end)));
  }
  const ORDER = { event: 0, task: 1, campaign: 2 };
  const sortItems = (list) => list.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || String(a.time || "").localeCompare(String(b.time || "")) || a.title.localeCompare(b.title));

  function whenText(x) {
    if (x.kind === "task") return "Due this day";
    if (x.kind === "campaign") return x.end && x.end !== x.start ? `Runs ${shortDay(x.start)} to ${shortDay(x.end)}` : "On this day";
    const parts = [];
    if (x.time) parts.push(x.time);
    if (x.end && x.end !== x.start) parts.push(`${shortDay(x.start)} to ${shortDay(x.end)}`);
    if (x.place) parts.push(x.place);
    return parts.join(" · ") || "On this day";
  }

  function render(el, opts) {
    const all = (opts.items || []).filter((x) => x && x.start);
    const items = all.filter((x) => !state.hide[x.kind]);
    const t = today();
    if (!state.sel) state.sel = t;
    if (!state.month) state.month = t.slice(0, 7);
    const [y, m] = state.month.split("-").map(Number);
    const first = ymd(y, m, 1);
    const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // Monday first
    const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cells = Math.ceil((lead + daysIn) / 7) * 7;
    const start = addDays(first, -lead);

    let grid = "";
    for (let i = 0; i < cells; i++) {
      const day = addDays(start, i), here = sortItems(onDay(items, day)), inMonth = day.slice(0, 7) === state.month;
      const kinds = ["task", "event", "campaign"].filter((k) => here.some((x) => x.kind === k));
      const count = (k) => here.filter((x) => x.kind === k).length;
      const label = `${longDay(day)}${here.length ? ": " + kinds.map((k) => `${count(k)} ${count(k) === 1 ? KINDS[k][0].toLowerCase() : KINDS[k][1].toLowerCase()}`).join(", ") : ""}`;
      grid += `<button type="button" class="cday${inMonth ? "" : " out"}${day === t ? " now" : ""}${day === state.sel ? " sel" : ""}" data-cday="${day}" aria-label="${esc(label)}"${day === state.sel ? ' aria-pressed="true"' : ' aria-pressed="false"'}>
        <span class="cnum">${parse(day).d}</span>
        <span class="cmarks" aria-hidden="true">${kinds.map((k) => `<i class="k-${k}"></i>`).join("")}</span>
        <span class="cchips" aria-hidden="true">${here.slice(0, 3).map((x) => `<span class="cchip k-${x.kind}${x.status === "done" ? " done" : ""}">${esc(x.title)}</span>`).join("")}${here.length > 3 ? `<span class="cmore">+${here.length - 3} more</span>` : ""}</span>
      </button>`;
    }

    const list = sortItems(onDay(items, state.sel));
    const agenda = list.length ? `<ul class="cagenda">${list.map((x) => `<li><button type="button" class="citem k-${x.kind}" data-copen="${esc(x.kind)}|${esc(x.id)}">
        <span class="ck">${KINDS[x.kind][0]}</span><b>${esc(x.title)}</b><span class="small mute">${esc(whenText(x))}</span>${x.status ? `<span class="cst">${esc(x.status === "done" ? "✓ Done" : x.status)}</span>` : ""}</button></li>`).join("")}</ul>`
      : `<p class="mute small cnone">Nothing on this day${Object.values(state.hide).some(Boolean) ? " (some kinds are hidden)" : ""}.</p>`;
    const add = opts.onAdd ? `<div class="row cadd"><span class="small mute">Add on this day:</span>${(opts.kinds || ["task", "event", "campaign"]).map((k) => `<button type="button" class="btn sm" data-cadd="${k}">+ ${KINDS[k][0]}</button>`).join("")}</div>` : "";

    el.innerHTML = `<div class="bbcal">
      <div class="ctop">
        <div class="row cnav"><button type="button" class="btn sm ibtn" data-cmove="-1" aria-label="Previous month">‹</button>
          <h3 class="cmonth" aria-live="polite">${esc(monthName(y, m))}</h3>
          <button type="button" class="btn sm ibtn" data-cmove="1" aria-label="Next month">›</button>
          ${state.month !== t.slice(0, 7) || state.sel !== t ? `<button type="button" class="btn sm" data-ctoday>Today</button>` : ""}</div>
        <div class="row clegend" role="group" aria-label="Show on the calendar">${Object.keys(KINDS).map((k) => `<button type="button" class="clk k-${k}" data-ckind="${k}" aria-pressed="${!state.hide[k]}"><i></i>${KINDS[k][1]}</button>`).join("")}</div>
      </div>
      <div class="cgrid" role="grid" aria-label="${esc(monthName(y, m))}">
        ${["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => `<div class="cwd" aria-hidden="true">${d}</div>`).join("")}
        ${grid}
      </div>
      <div class="cday-panel">
        <h3>${esc(longDay(state.sel))}${state.sel === t ? ' <span class="small mute">Today</span>' : ""}</h3>
        ${agenda}${add}
        ${opts.undated ? `<p class="small mute">${opts.undated} ${opts.undated === 1 ? "item has" : "items have"} no date yet, so ${opts.undated === 1 ? "it isn't" : "they aren't"} on the calendar.</p>` : ""}
      </div>
    </div>`;

    const again = () => render(el, opts);
    el.querySelectorAll("[data-cmove]").forEach((b) => b.onclick = () => {
      const n = new Date(Date.UTC(y, m - 1 + Number(b.dataset.cmove), 1)); state.month = n.toISOString().slice(0, 7);
      // Keep a day of the shown month picked, so the list below matches.
      state.sel = state.month === t.slice(0, 7) ? t : state.month + "-01"; again(); });
    const td = el.querySelector("[data-ctoday]"); if (td) td.onclick = () => { state.month = t.slice(0, 7); state.sel = t; again(); };
    el.querySelectorAll("[data-ckind]").forEach((b) => b.onclick = () => { state.hide[b.dataset.ckind] = !state.hide[b.dataset.ckind]; again(); });
    el.querySelectorAll("[data-cday]").forEach((b) => b.onclick = () => {
      state.sel = b.dataset.cday; if (state.sel.slice(0, 7) !== state.month) state.month = state.sel.slice(0, 7); again();
      const p = el.querySelector(".cday-panel"); if (p && matchMedia("(max-width: 899px)").matches) p.scrollIntoView({ behavior: "smooth", block: "nearest" });
      const s = el.querySelector(`[data-cday="${state.sel}"]`); if (s) s.focus({ preventScroll: true }); });
    el.querySelectorAll("[data-copen]").forEach((b) => b.onclick = () => { const [k, id] = b.dataset.copen.split("|"); opts.onOpen && opts.onOpen(k, id); });
    el.querySelectorAll("[data-cadd]").forEach((b) => b.onclick = () => opts.onAdd(b.dataset.cadd, state.sel));
  }

  window.BBCal = { render, dayOf, today, state };
})();
