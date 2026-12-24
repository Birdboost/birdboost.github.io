// The moving message (ticker). Used by the ambassador portal and by the preview in admin.
const BBTicker = (() => {
  // Shows `message` moving across `el`. `link` is optional: { href, label }.
  function show(el, message, link) {
    const key = JSON.stringify([message, link || null]);
    if (el.dataset.key === key) return; // already showing: don't jump back to the start
    el.dataset.key = key;
    el.innerHTML = '<button type="button" class="tick-run" aria-pressed="false"><span class="sr-only"></span><span class="tick-move" aria-hidden="true"></span></button>';
    el.classList.add("tick"); el.classList.remove("paused");
    const run = el.firstChild, move = run.lastChild;
    run.firstChild.textContent = message; run.title = "Tap to pause or play";
    run.onclick = () => run.setAttribute("aria-pressed", el.classList.toggle("paused"));
    if (link) {
      const a = document.createElement("a");
      a.className = "tick-go"; a.href = link.href; a.target = "_blank"; a.rel = "noopener"; a.textContent = link.label;
      el.appendChild(a);
    }
    const piece = () => { const s = document.createElement("span"); s.textContent = message; return s; };
    // Two equal halves, each at least as wide as the screen, so the loop never shows a gap.
    const fill = () => {
      if (el.dataset.key !== key || !run.isConnected) return;
      move.replaceChildren(piece());
      const one = move.firstChild.getBoundingClientRect().width; if (!one) return;
      const n = Math.min(60, Math.max(1, Math.ceil(Math.max(run.clientWidth, screen.width) / one)));
      for (let i = 1; i < n * 2; i++) move.appendChild(piece());
      move.style.animationDuration = Math.max(6, (one * n) / 70) + "s"; // about 70 pixels a second
    };
    fill();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(fill);
  }
  function hide(el) { delete el.dataset.key; el.replaceChildren(); el.classList.remove("tick", "paused"); }
  return { show, hide };
})();
