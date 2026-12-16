/* Birdboost: the digital bird (v2).
   One bird travels through every page. It lives in the page (document coordinates), so
   scrolling moves the camera, not the bird. Its flight is a small state machine:
     hidden → flying ⇄ gliding (with banked turns) → landing → perched → taking off → away
   Movement is steered with limited acceleration and a limited turn rate, so it can only ever
   draw smooth arcs: no jumps, no shaking, whatever the scroll does.

   The flock (ambassador page) is a choreographed formation, not a free swarm: every bird has a
   place in a shape that morphs with a smoothed scroll progress, and follows it on a damped
   spring. It lives in the opening scenes only and leaves before the application form.

   Markup it understands:
     data-perch="0.8"          land on the top edge of this element, 80% across
     data-perch-scale="0.8"    smaller = further away
     data-perch-desktop        only use this perch on wide screens
     data-perch-me             the ambassador's own perch (the nav pill)
     data-flyby="5"            when this section scrolls in, 5 birds cross the sky once
     data-flock-stage          (ambassador page) the sections the flock lives in, in order
   <body data-bird="solo|flock|off"> picks the mode for the page. */
(() => {
  "use strict";
  const RM = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const SMALL = matchMedia("(max-width: 760px)").matches;
  const TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const rand = (a, b) => a + Math.random() * (b - a);
  const ease = (t) => t * t * (3 - 2 * t);
  const angDiff = (a, b) => { let d = b - a; while (d > Math.PI) d -= TAU; while (d < -Math.PI) d += TAU; return d; };
  const damp = (rate, dt) => 1 - Math.exp(-rate * dt); // frame-rate independent smoothing

  /* ---------- Drawing ---------- */
  /* The bird is drawn as the Birdboost mark: a hooked head, one long body blade split by a cut line,
     a forked tail, and wings built from four angular feather blades that fade from white at the
     leading edge to black at the trailing edge, with thin ink gaps between the pieces. */
  const WHITE = [245, 245, 242], DARK = [14, 14, 14], GREEN = [63, 174, 58], SHADE = [176, 178, 172], PAPER = [235, 230, 218];
  const mix = (a, b, t) => a.map((v, i) => Math.round(lerp(v, b[i], t)));
  const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

  // Shoulder, elbow (end of the arm) and wingtip of a two-part wing. The hand lags the arm, so each
  // beat whips like a real wing. arm, hand: elevation (radians, up is positive). side: 1 near wing,
  // -1 far wing. bank tips the near wing towards (or away from) the viewer during a turn.
  function wingFrame(arm, hand, fold, side, bank) {
    const rx = 5, ry = -1.6, dz = 0.32 * (1 + side * (bank || 0) * 0.8);
    const aL = lerp(19, 12, fold), hL = lerp(32, 22, fold);
    const wx = rx - Math.cos(arm) * aL * 0.22 - aL * 0.26, wy = ry - Math.sin(arm) * aL + side * Math.cos(arm) * aL * dz;
    let tx = wx - Math.cos(hand) * hL * 0.3 - hL * 0.5, ty = wy - Math.sin(hand) * hL + side * Math.cos(hand) * hL * dz * 0.92;
    // folded: wings lie along the back, tips past the tail like a resting swallow
    const ex = lerp(wx, -14, fold), ey = lerp(wy, -3.2 + side * 0.6, fold);
    tx = lerp(tx, -38, fold); ty = lerp(ty, -3.6 + side * 0.9, fold);
    return { S: [8, -1.8], E: [ex, ey], T: [tx, ty] };
  }
  function wingBlades(c, o, side, cols, al, ink) {
    const fold = o.fold || 0, spread = o.spread || 0;
    const g = wingFrame(side > 0 ? o.arm : o.arm * 0.96, side > 0 ? o.hand : o.hand * 0.96, fold, side, o.bankW == null ? o.bank : o.bankW);
    let ax = g.T[0] - g.E[0], ay = g.T[1] - g.E[1];
    const L = Math.hypot(ax, ay) || 1; ax /= L; ay /= L;
    let n = [ay, -ax]; if (-n[0] + n[1] * 0.6 < 0) n = [-ay, ax]; // towards the trailing edge
    const open = 1 - fold * 0.82, gap = (1.5 + spread * 2.4) * open + fold * 0.75, back = (4.2 - spread * 1.8) * open + fold * 3.2;
    for (let i = 3; i >= 0; i--) {
      const k = i / 3;
      const T = [g.T[0] - ax * i * back + n[0] * i * gap * 2.3, g.T[1] - ay * i * back + n[1] * i * gap * 2.3];
      const R = [lerp(g.S[0], -9, k * 0.75), lerp(g.S[1], 1, k * 0.75)];
      const E = [g.E[0] + n[0] * i * gap * 1.3, g.E[1] + n[1] * i * gap * 1.3];
      const C = [2 * E[0] - (R[0] + T[0]) / 2 - n[0] * 0.8, 2 * E[1] - (R[1] + T[1]) / 2 - n[1] * 0.8];
      const w = (i ? 4.4 - i * 0.7 : 5.4) * lerp(1, 0.78, fold);
      c.beginPath(); c.moveTo(R[0], R[1]);
      c.quadraticCurveTo(C[0], C[1], T[0], T[1]);
      c.quadraticCurveTo(C[0] + n[0] * w * 2, C[1] + n[1] * w * 2, R[0] + n[0] * w * 0.5, R[1] + n[1] * w * 0.5);
      c.closePath();
      const gr = c.createLinearGradient(E[0] - n[0], E[1] - n[1], E[0] + n[0] * w * 1.5, E[1] + n[1] * w * 1.5);
      gr.addColorStop(0, rgb(cols.lead, al)); gr.addColorStop(0.42, rgb(cols.mid, al));
      gr.addColorStop(1, rgb(o.accent && i === 0 ? GREEN : cols.deep, al));
      c.fillStyle = gr; c.fill();
      c.lineWidth = 0.75; c.strokeStyle = rgb(ink, al * 0.9); c.stroke();
    }
    return g.T;
  }
  function body(c, tail) {
    c.beginPath();
    c.moveTo(27.2, 1.5);                      // hooked beak
    c.quadraticCurveTo(26.7, -2.1, 22.6, -3.6);
    c.quadraticCurveTo(18, -5.1, 13, -4.1);
    c.quadraticCurveTo(4, -3.3, -14, -1.4);
    c.lineTo(-45 - tail * 2, -6.9 - tail * 3.4); // upper tail blade
    c.lineTo(-24.5, -tail * 0.8);                // the fork
    c.lineTo(-43 - tail, 6.6 - tail * 2);        // lower tail blade
    c.lineTo(-13, 2);
    c.quadraticCurveTo(-1, 4.8, 9, 3.8);
    c.quadraticCurveTo(17, 3, 21.5, 1.2);
    c.quadraticCurveTo(24.6, 0.1, 25.7, 0.7);
    c.closePath();
  }
  // Legs hang straight down whatever the pitch; the feet meet y = 9.5, the perch line.
  function legs(c, pitch, k, col, al) {
    if (k <= 0.02) return;
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    c.save(); c.rotate(-pitch);
    c.strokeStyle = rgb(col, al * Math.min(1, k * 1.6)); c.lineWidth = 1.3; c.lineJoin = "miter"; c.lineCap = "butt";
    for (const [lx, ly, off] of [[2, 3.2, 1], [-1.2, 2.9, -1]]) {
      const hx = cp * lx - sp * ly, hy = sp * lx + cp * ly;
      const fx = lerp(hx - 7, hx - 1 + off, k), fy = lerp(hy + 1.2, 9.5, k);
      const kx = (hx + fx) / 2 - 2.3 * k, ky = (hy + fy) / 2;
      c.beginPath(); c.moveTo(hx, hy); c.lineTo(kx, ky); c.lineTo(fx, fy);
      c.moveTo(fx - 2 * k, fy); c.lineTo(fx + 3.6 * k, fy); c.moveTo(fx + 3.6 * k, fy); c.lineTo(fx + 4.4 * k, fy + 0.9 * k);
      c.stroke();
    }
    c.restore();
  }
  // Where the near wingtip and the tail tips are on screen (for the motion trails).
  function tipsOf(x, y, o) {
    const s = o.s || 1, f = o.f == null ? 1 : o.f, p = o.pitch || 0, cp = Math.cos(p), sp = Math.sin(p);
    const w = ([lx, ly]) => [x + s * f * (cp * lx - sp * ly), y + s * (sp * lx + cp * ly)];
    const T = wingFrame(o.arm == null ? 0.2 : o.arm, o.hand == null ? 0.12 : o.hand, o.fold || 0, 1, o.bankW == null ? o.bank : o.bankW).T;
    return { tip: w(T), tail: w([-44, -6 - (o.tail || 0) * 3]), tail2: w([-42, 6]) };
  }
  /* o: { s scale, f facing -1..1 (near 0 = edge-on, mid-turn), pitch, arm, hand, fold, tone 0 white..1 dark,
          alpha, accent (an ambassador's own bird), tail, legs 0..1, spread 0..1 (feathers fanned to brake),
          bank -1..1 (roll in a turn), bankW (the wings' own, lagging roll), sq (landing squash), shadow } */
  function drawBird(c, x, y, o) {
    const s = o.s || 1, fold = o.fold || 0, a = o.alpha == null ? 1 : o.alpha;
    if (a <= 0.01 || s <= 0.01) return null;
    let f = o.f == null ? 1 : o.f;
    if (Math.abs(f) < 0.12) f = f < 0 ? -0.12 : 0.12;
    const dark = (o.tone || 0) > 0.5;
    const tone = mix(WHITE, DARK, o.tone || 0), under = mix(tone, dark ? WHITE : SHADE, 0.55);
    const deep = mix(tone, dark ? PAPER : DARK, 0.8), ink = dark ? PAPER : DARK;
    const q = Object.assign({}, o, { arm: o.arm == null ? 0.2 : o.arm, hand: o.hand == null ? 0.12 : o.hand });
    if (o.shadow) { // soft contact shadow on whatever it's perched on
      c.save(); c.translate(x - 2 * s, y + 10 * s); c.scale(s * 1.6, s * 0.32);
      const g = c.createRadialGradient(0, 0, 0, 0, 0, 16); g.addColorStop(0, `rgba(0,0,0,${0.45 * a})`); g.addColorStop(1, "rgba(0,0,0,0)");
      c.fillStyle = g; c.beginPath(); c.arc(0, 0, 16, 0, TAU); c.fill(); c.restore();
    }
    const one = (ox, oy, al) => {
      c.save();
      c.translate(x + ox, y + oy);
      if (o.sq) { c.translate(0, 9.5 * s); c.scale(1 + o.sq * 0.5, 1 - o.sq); c.translate(0, -9.5 * s); } // squash from the feet
      c.scale(s * f, s);
      c.rotate(o.pitch || 0);
      wingBlades(c, q, -1, { lead: mix(tone, deep, 0.28), mid: mix(tone, deep, 0.55), deep }, al, ink);
      legs(c, o.pitch || 0, o.legs || 0, tone, al);
      c.save(); if (o.bank) c.scale(1, 1 - Math.abs(o.bank) * 0.14);
      body(c, o.tail || 0);
      const bg = c.createLinearGradient(0, -5, 0, 5);
      bg.addColorStop(0, rgb(tone, al)); bg.addColorStop(1, rgb(under, al));
      c.fillStyle = bg; c.fill();
      c.lineWidth = 0.75; c.strokeStyle = rgb(ink, al * 0.9); c.stroke();
      // the cut line that splits the body blade, and the eye
      c.beginPath(); c.moveTo(14, 0.5); c.lineTo(-22, 0.9); c.lineTo(-22, 1.9); c.closePath();
      c.fillStyle = rgb(ink, al * 0.75); c.fill();
      c.beginPath(); c.moveTo(20.8, -2.5); c.lineTo(18, -2.1); c.lineTo(19.9, -1.2); c.closePath();
      c.fillStyle = rgb(ink, al * 0.9); c.fill();
      c.restore();
      wingBlades(c, q, 1, { lead: tone, mid: mix(tone, under, 0.5), deep }, al, ink);
      c.restore();
    };
    if (o.blur) { one(-o.blur[0] * 2, -o.blur[1] * 2, a * 0.1); one(-o.blur[0], -o.blur[1], a * 0.2); }
    one(0, 0, a);
    return tipsOf(x, y, q);
  }
  // Controlled motion trails: thin tapering hairlines behind the wingtip and the tail.
  function drawTrail(c, pts, k, col, s, oy) {
    if (k < 0.03 || pts.length < 3) return;
    c.save(); c.lineCap = "butt";
    for (let i = 1; i < pts.length; i++) {
      const u = i / (pts.length - 1);
      c.strokeStyle = rgb(col, Math.pow(u, 1.6) * 0.34 * k);
      c.lineWidth = Math.max(0.4, 1.5 * s * u);
      c.beginPath(); c.moveTo(pts[i - 1][0], pts[i - 1][1] - oy); c.lineTo(pts[i][0], pts[i][1] - oy); c.stroke();
    }
    c.restore();
  }
  // Touchdown: a few short angular streaks kick out from the feet and a hairline flashes on the ledge.
  function drawImpact(c, x, y, t, s, col) {
    if (t < 0 || t > 0.5) return;
    const k = t / 0.5, al = (1 - k) * (1 - k);
    c.save(); c.strokeStyle = rgb(col, 0.55 * al); c.lineWidth = Math.max(0.6, 1.1 * s); c.lineCap = "butt";
    for (const [dir, ang, len] of [[1, 0.18, 1], [1, 0.42, 0.7], [-1, 0.2, 0.9], [-1, 0.5, 0.6], [1, 0.75, 0.45]]) {
      const r0 = (4 + 16 * ease(k)) * s, r1 = r0 + (8 - 5 * k) * s * len;
      c.beginPath();
      c.moveTo(x + dir * Math.cos(ang) * r0, y - Math.sin(ang) * r0);
      c.lineTo(x + dir * Math.cos(ang) * r1, y - Math.sin(ang) * r1);
      c.stroke();
    }
    c.strokeStyle = rgb(col, 0.35 * al); c.lineWidth = 1;
    c.beginPath(); c.moveTo(x - (10 + 26 * k) * s, y + 0.5); c.lineTo(x + (10 + 26 * k) * s, y + 0.5); c.stroke();
    c.restore();
  }

  /* Wing beats that never repeat exactly: rate and depth change a little every beat,
     the downstroke is quicker than the upstroke, and the hand trails the arm. */
  function Flapper() {
    return { ph: rand(0, TAU), rate: 5, amp: 1, gl: 0, glide: false, arm: 0.2, hand: 0.1, beats: 0 };
  }
  function flap(w, dt, effort, canGlide) {
    // effort: 0 cruising .. 1 climbing / landing / taking off
    if (canGlide && !w.glide && w.beats <= 0 && effort < 0.35) { w.glide = true; w.gl = rand(0.6, 1.5); }
    if (w.glide) {
      w.gl -= dt;
      if (w.gl <= 0 || effort > 0.45 || !canGlide) { w.glide = false; w.beats = Math.round(rand(3, 6)); }
      w.arm = lerp(w.arm, 0.5, damp(6, dt)); w.hand = lerp(w.hand, 0.38, damp(6, dt));
      return;
    }
    const before = w.ph;
    const down = Math.cos(w.ph) > 0; // sin falling: downstroke
    w.ph += dt * TAU * w.rate * (down ? 1.18 : 0.86);
    if (Math.floor(before / TAU) !== Math.floor(w.ph / TAU)) {
      w.beats--; w.rate = lerp(4.4, 6.8, effort) * rand(0.92, 1.08); w.amp = rand(0.86, 1.08) * lerp(0.85, 1.12, effort);
    }
    const sn = Math.sin(w.ph);
    w.arm = 0.66 + 0.54 * sn * w.amp;
    w.hand = 0.6 + 0.78 * Math.sin(w.ph - 0.85) * w.amp;
  }

  /* ---------- A mini scene for small canvases (the ambassador dashboard) ---------- */
  function vScene(canvas, opts) {
    const c = canvas.getContext("2d");
    const n = Math.max(0, Math.min(opts.count | 0, 40));
    let w = 0, h = 0, raf = 0, seen = true, last = 0;
    const birds = Array.from({ length: n + 1 }, () => ({ fl: Flapper(), ph: rand(0, TAU) }));
    const fit = () => { const d = Math.min(devicePixelRatio || 1, 2); w = canvas.clientWidth; h = canvas.clientHeight; canvas.width = w * d; canvas.height = h * d; c.setTransform(d, 0, 0, d, 0, 0); };
    const frame = (t) => {
      const dt = Math.min(0.05, (t - last) / 1000 || 0.016); last = t;
      c.clearRect(0, 0, w, h);
      const k0 = Math.ceil(n / 2) || 1, gap = Math.min(40, (w * 0.64) / (k0 + 1), (h * 0.8) / k0 / 1.1);
      for (let i = n; i >= 0; i--) {
        const b = birds[i], k = Math.ceil(i / 2), side = i % 2 ? -1 : 1, tt = t / 1000;
        if (!RM) flap(b.fl, dt, 0.2, true);
        drawBird(c, w * 0.72 - k * gap + Math.sin(tt * 0.7 + b.ph) * 2, h * 0.42 + (i ? side * k * gap * 0.55 : 0) + Math.sin(tt * 1.3 + b.ph) * 3,
          { s: (i ? 0.42 - Math.min(0.12, k * 0.008) : 0.62) * (Math.min(h, 200) / 150), arm: b.fl.arm, hand: b.fl.hand, accent: i === 0, alpha: i ? 0.82 : 1 });
      }
      if (!RM && seen) raf = requestAnimationFrame(frame);
    };
    fit(); new ResizeObserver(() => { fit(); if (RM) frame(0); }).observe(canvas);
    if ("IntersectionObserver" in window) new IntersectionObserver(([e]) => { seen = e.isIntersecting; cancelAnimationFrame(raf); if (seen) raf = requestAnimationFrame(frame); }).observe(canvas);
    raf = requestAnimationFrame(frame);
  }

  /* ---------- The reel: the bird's full action, art-directed on a timeline ----------
     One take in five acts, following the 24-frame blueprint:
       1–6 flight · 7–12 banking turn · 13–18 descent and braking · 19–21 landing · 22–24 final pose.
     Every value is a keyed track with smooth (Catmull-Rom) in-betweens, and the wing beat is
     integrated from a changing rate, so the beats slow down naturally into the braking strokes.
     World units: a 1000 × 600 stage; the ledge top is at y = 470. */
  const REEL = (() => {
    const LEN = 7.6, HZ = 120, GROUND = 470, S0 = 3.1;
    const K = {
      x:      [[0, -120], [0.6, 90], [1.2, 270], [1.8, 420], [2.4, 540], [3.0, 640], [3.6, 700], [4.0, 716], [4.3, 720], [LEN, 720]],
      y:      [[0, 380], [0.6, 320], [1.2, 250], [1.8, 196], [2.4, 178], [3.0, 222], [3.6, 330], [4.0, 410], [4.3, GROUND - 9.5 * S0], [LEN, GROUND - 9.5 * S0]],
      s:      [[0, 0.78], [1.2, 0.86], [2.0, 1.08], [2.6, 1.14], [3.4, 1.04], [4.3, 1], [LEN, 1]],
      f:      [[0, 1], [1.6, 1], [2.1, 0.5], [2.5, 0.36], [3.0, 0.78], [3.4, 1], [LEN, 1]],
      bank:   [[0, 0], [1.4, 0], [1.85, 0.9], [2.5, 0.55], [3.1, 0.05], [LEN, 0]],
      bankW:  [[0, 0], [1.6, 0], [2.15, 0.8], [2.8, 0.5], [3.3, 0], [LEN, 0]],
      pitch:  [[0, -0.3], [1.2, -0.34], [1.9, -0.12], [2.6, 0.06], [3.1, -0.05], [3.6, -0.42], [4.0, -0.7], [4.3, -0.52], [4.9, -0.56], [LEN, -0.56]],
      rate:   [[0, 5.4], [1.2, 5.6], [2.0, 4.4], [2.8, 3.6], [3.5, 3.0], [4.3, 2.6], [LEN, 2.6]],
      amp:    [[0, 1.05], [1.2, 1.1], [1.9, 0.75], [2.5, 0.4], [2.9, 0.75], [3.5, 0.95], [LEN, 1]],
      brake:  [[0, 0], [2.9, 0], [3.5, 0.65], [3.9, 1], [LEN, 1]],
      spread: [[0, 0], [1.8, 0.2], [2.5, 0.5], [3.2, 0.45], [3.8, 1], [4.3, 1], [4.8, 0.15], [5.4, 0], [LEN, 0]],
      legs:   [[0, 0], [3.3, 0], [3.85, 0.85], [4.15, 1], [LEN, 1]],
      trail:  [[0, 0.55], [1.2, 0.65], [1.9, 1], [2.6, 0.85], [3.3, 0.35], [3.9, 0], [LEN, 0]],
      alpha:  [[0, 1], [7.05, 1], [7.5, 0], [LEN, 0]],
    };
    const LAND = 4.3;
    function track(keys, t) {
      if (t <= keys[0][0]) return keys[0][1];
      const n = keys.length;
      if (t >= keys[n - 1][0]) return keys[n - 1][1];
      let i = 0; while (keys[i + 1][0] < t) i++;
      const [t0, v0] = keys[i], [t1, v1] = keys[i + 1], u = (t - t0) / (t1 - t0);
      const m = (j) => { // Catmull-Rom tangents in value per second, flattened at holds
        const a = keys[Math.max(0, j - 1)], b = keys[Math.min(n - 1, j + 1)];
        return b[0] === a[0] ? 0 : (b[1] - a[1]) / (b[0] - a[0]);
      };
      const h = t1 - t0, m0 = v0 === v1 ? 0 : m(i) * h, m1 = v0 === v1 ? 0 : m(i + 1) * h;
      const u2 = u * u, u3 = u2 * u;
      return (2 * u3 - 3 * u2 + 1) * v0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * v1 + (u3 - u2) * m1;
    }
    // integrate the wing beat once: faster downstroke, slower upstroke, rate changing over time
    const N = Math.ceil(LEN * HZ) + 1, PH = new Float32Array(N);
    for (let i = 1; i < N; i++) {
      const p = PH[i - 1], t = i / HZ;
      PH[i] = p + (1 / HZ) * TAU * track(K.rate, t) * (Math.cos(p) > 0 ? 1.18 : 0.86);
    }
    function state(t) {
      t = clamp(t, 0, LEN);
      const g = (k) => track(K[k], t), ph = PH[Math.round(t * HZ)];
      const amp = g("amp"), brake = g("brake");
      let arm = lerp(0.66 + 0.54 * Math.sin(ph) * amp, 1.2 + 0.38 * Math.sin(ph), brake);
      let hand = lerp(0.6 + 0.78 * Math.sin(ph - 0.85) * amp, 1.38 + 0.42 * Math.sin(ph - 0.6), brake);
      let fold = 0, sq = 0, tail = 0.22 * (0.5 + 0.5 * Math.sin(ph + 2.2)) * (1 - brake);
      let pitch = g("pitch") + 0.035 * Math.sin(ph) * (1 - brake);
      if (t >= LAND) { // touchdown, the wing flick, the settle, then the breathing pose
        const tt = t - LAND, up = ease(clamp(tt / 0.1, 0, 1)), down = ease(clamp((tt - 0.1) / 0.55, 0, 1));
        arm = lerp(lerp(arm, 1.45, up), 0, down); hand = lerp(lerp(hand, 1.5, up), 0, down);
        fold = down; sq = 0.085 * Math.exp(-tt * 10) * Math.cos(tt * 18);
        tail = 0.5 * Math.exp(-tt * 5);
        if (tt > 0.9) { sq += Math.sin((tt - 0.9) * 1.9 * 1.6) * 0.012 * ease(clamp((tt - 0.9) / 0.6, 0, 1)); }
        const flick = t - 6.3; if (flick > 0) tail += 0.7 * Math.exp(-flick * 4) * Math.sin(Math.min(flick * 12, Math.PI));
      }
      return {
        x: g("x"), y: g("y"), s: S0 * g("s"), f: g("f"), pitch, bank: g("bank"), bankW: g("bankW"),
        arm, hand, fold, sq, tail, legs: g("legs"), spread: g("spread"), alpha: g("alpha"), trail: g("trail"),
      };
    }
    // the frame times that match the 24-frame blueprint
    const FRAMES = [0.1, 0.3, 0.5, 0.7, 0.9, 1.1, 1.45, 1.65, 1.85, 2.05, 2.25, 2.45, 2.85, 3.05, 3.25, 3.45, 3.65, 3.85, 4.28, 4.36, 4.5, 4.9, 5.6, 6.0];
    return { LEN, GROUND, LAND, state, FRAMES };
  })();

  // The stage: dark, a forest wedge, and a cut ledge with a green blade, in the site's language.
  function reelStage(c, k, light) {
    c.fillStyle = "#0b0b0a"; c.fillRect(0, 0, 1000, 600);
    const g = c.createLinearGradient(0, 0, 1000, 600); g.addColorStop(0, "#14301f"); g.addColorStop(1, "#0b0b0a");
    c.fillStyle = g; c.beginPath(); c.moveTo(0, 0); c.lineTo(560, 0); c.lineTo(300, 600); c.lineTo(0, 600); c.closePath(); c.fill();
    c.fillStyle = "rgba(61,220,132,.5)"; c.beginPath(); c.moveTo(560, 0); c.lineTo(562.5, 0); c.lineTo(302.5, 600); c.lineTo(300, 600); c.closePath(); c.fill();
    const G = REEL.GROUND;
    c.fillStyle = "#161614"; c.beginPath(); c.moveTo(560, G); c.lineTo(1000, G); c.lineTo(1000, 600); c.lineTo(500, 600); c.lineTo(500, G + 60); c.closePath(); c.fill();
    c.fillStyle = "rgba(255,255,255,.22)"; c.fillRect(560, G, 440, 1);
    c.fillStyle = "#3ddc84"; c.beginPath(); c.moveTo(640, G); c.lineTo(800, G); c.lineTo(796, G + 4); c.lineTo(636, G + 4); c.closePath(); c.fill();
  }
  function reelDraw(c, t, opt) {
    const st = REEL.state(t);
    // trails: where the wingtip and the tail were a moment ago
    if (st.trail > 0.03) {
      const A = [], Bt = [];
      for (let j = 10; j >= 0; j--) { const p = REEL.state(t - j / 60), q = tipsOf(p.x, p.y, p); A.push(q.tail); Bt.push(q.tail2); }
      drawTrail(c, A, st.trail * st.alpha, WHITE, st.s * 0.7, 0);
      drawTrail(c, Bt, st.trail * st.alpha * 0.7, WHITE, st.s * 0.7, 0);
    }
    drawBird(c, st.x, st.y, Object.assign({}, st, { shadow: t > REEL.LAND + 0.2 }));
    drawImpact(c, st.x, REEL.GROUND, t - REEL.LAND, st.s, WHITE);
    return st;
  }
  function reel(canvas, opts) {
    opts = opts || {};
    const c = canvas.getContext("2d");
    let w = 0, h = 0, d = 1, t0 = performance.now(), speed = 1, paused = false, now = 0, raf = 0;
    const fit = () => { d = Math.min(devicePixelRatio || 1, 2); w = canvas.clientWidth; h = canvas.clientHeight; canvas.width = w * d; canvas.height = h * d; };
    function paint(t) {
      const k = Math.max(w / 1000, h / 600);
      c.setTransform(d * k, 0, 0, d * k, d * (w - 1000 * k) / 2, d * (h - 600 * k) / 2);
      reelStage(c);
      reelDraw(c, t);
      if (opts.onFrame) opts.onFrame(t, REEL);
    }
    let last = performance.now();
    const frame = (n) => {
      const dt = Math.min(0.05, (n - last) / 1000); last = n;
      if (!paused) now = (now + dt * speed) % REEL.LEN;
      paint(now);
      raf = requestAnimationFrame(frame);
    };
    fit(); new ResizeObserver(() => { fit(); paint(now); }).observe(canvas);
    if (RM) { now = REEL.LEN - 1; paint(now); }
    else raf = requestAnimationFrame(frame);
    return {
      play() { paused = false; }, pause() { paused = true; }, get paused() { return paused; },
      speed(v) { speed = v; }, seek(t) { now = clamp(t, 0, REEL.LEN - 0.001); paint(now); }, get time() { return now; }, len: REEL.LEN,
    };
  }
  // The 24 key frames laid out as a contact sheet, each framed on the bird like the blueprint.
  function reelStrip(canvas, cols) {
    const c = canvas.getContext("2d");
    const draw = () => {
      const d = Math.min(devicePixelRatio || 1, 2), w = canvas.clientWidth, n = REEL.FRAMES.length;
      cols = cols || 6; const rows = Math.ceil(n / cols), cw = w / cols, ch = cw;
      canvas.style.height = rows * ch + "px"; canvas.width = w * d; canvas.height = rows * ch * d;
      c.setTransform(d, 0, 0, d, 0, 0); c.fillStyle = "#0b0b0a"; c.fillRect(0, 0, w, rows * ch);
      REEL.FRAMES.forEach((t, i) => {
        const cx = (i % cols) * cw, cy = Math.floor(i / cols) * ch, st = REEL.state(t), k = cw / 330;
        c.save(); c.beginPath(); c.rect(cx + 1, cy + 1, cw - 2, ch - 2); c.clip();
        c.translate(cx + cw / 2, cy + ch / 2); c.scale(k, k);
        c.translate(-st.x + 10, -(t > REEL.LAND - 0.2 ? REEL.GROUND - 70 : st.y));
        reelStage(c); reelDraw(c, t);
        c.restore();
        c.fillStyle = "#3ddc84"; c.font = "700 11px 'JetBrains Mono',monospace"; c.fillText(String(i + 1).padStart(2, "0"), cx + 8, cy + 16);
      });
    };
    draw(); new ResizeObserver(draw).observe(canvas);
  }

  window.BBBird = { drawBird, vScene, reel, reelStrip, ready: false, depart: (cb) => cb() };

  const mode = document.body.dataset.bird || "solo";
  if (mode === "off") return;

  /* ---------- The sky: one fixed canvas for every bird on the page ---------- */
  const cv = document.createElement("canvas");
  cv.className = "bb-sky"; cv.setAttribute("aria-hidden", "true");
  document.body.appendChild(cv);
  const ctx = cv.getContext("2d");
  let W = 0, H = 0, SY = scrollY;
  function size() {
    const d = Math.min(devicePixelRatio || 1, SMALL ? 1.5 : 2);
    W = innerWidth; H = innerHeight;
    cv.width = Math.round(W * d); cv.height = Math.round(H * d);
    ctx.setTransform(d, 0, 0, d, 0, 0);
  }

  let me = null;
  try { me = JSON.parse(localStorage.getItem("bb_flock_me") || "null"); } catch (e) {}
  const personal = !!(me && me.name) && document.body.dataset.personal !== "off";
  const BASE = SMALL ? 0.66 : 1;

  /* ---------- Perches ---------- */
  let perches = [], meEl = null, flybys = [];
  const asPerch = (el) => ({ el, fx: parseFloat(el.dataset.perch || "0.5") || 0.5, scale: parseFloat(el.dataset.perchScale || "1") || 1, tone: el.dataset.perchTone === "ink" ? 1 : 0 });
  function scan() {
    perches = [...document.querySelectorAll("[data-perch]")].filter((el) => !(SMALL && el.hasAttribute("data-perch-desktop"))).map(asPerch);
    meEl = document.querySelector("[data-perch-me]");
    flybys = [...document.querySelectorAll("[data-flyby]")];
  }
  // where the bird's feet go, in page coordinates (the nav is fixed, so its perch moves with the camera)
  function spot(p) {
    const r = p.el.getBoundingClientRect();
    const fixed = !!p.el.closest(".nav");
    return { x: r.left + r.width * p.fx, y: r.top + SY - 9.5 * p.scale * BASE, fixed, ok: r.width > 0 };
  }

  /* ---------- The bird ---------- */
  const B = {
    st: "hidden", x: 0, y: 0, sp: 0, ang: 0, f: 1, s: BASE, ts: BASE, alpha: 0, ta: 1, tone: 0, tt: 0,
    pitch: 0, fold: 0, tail: 0, perch: null, t: 0, from: null, fl: Flapper(), idleAt: 0, timer: 0, out: null, blur: null, leaving: false,
    legs: 0, bank: 0, bankW: 0, sq: 0, spread: 0, brake: 0, bp: 0, trI: 0, trA: [], trB: [], hit: null,
  };
  const CRUISE = SMALL ? 360 : 470, ACC = SMALL ? 620 : 760, TURN = 2.6, LAND_D = SMALL ? 150 : 220;

  function goTo(p) {
    if (B.perch && B.perch.el === p.el && B.st !== "away" && B.st !== "hidden") return;
    B.perch = p; B.ts = p.scale * BASE; B.tt = p.tone; B.ta = 1; B.leaving = false;
    if (B.st === "hidden") enter(p);
    else if (B.st === "perched" || B.st === "touchdown") takeOff();
    else if (B.st === "landing" || B.st === "away") B.st = "flying";
    wake();
  }
  function enter(p) {
    const t = spot(p), fromLeft = t.x > W / 2 ? Math.random() < 0.75 : Math.random() < 0.25;
    B.x = fromLeft ? -70 : W + 70;
    B.y = SY + clamp(t.y - SY - rand(80, 200), H * 0.08, H * 0.6);
    B.ang = fromLeft ? rand(-0.15, 0.2) : Math.PI + rand(-0.2, 0.15); B.sp = CRUISE * 0.9; B.f = fromLeft ? 1 : -1;
    B.s = BASE * 0.75; B.alpha = 1; B.ta = 1; B.st = "flying"; B.fold = 0; B.legs = 0; B.sq = 0; B.trA = []; B.trB = [];
  }
  function takeOff() { B.st = "takeoff"; B.t = 0; B.sp = 0; }
  // Leave the scene: climb away into the distance, smaller and fainter, then rest.
  function away() {
    if (B.st === "hidden" || B.st === "away") return;
    if (B.st === "perched" || B.st === "touchdown" || B.st === "takeoff") { if (B.st !== "takeoff") takeOff(); B.leaving = true; wake(); return; }
    B.perch = null; B.st = "away";
    B.out = { x: B.x < W / 2 ? W * rand(0.62, 0.85) : W * rand(0.15, 0.38), y: H * rand(0.04, 0.12) };
    B.ts = BASE * 0.16; B.ta = 0; wake();
  }

  function chooser() {
    if (flockMode) return;
    let best = null, bd = 1e9;
    for (const p of perches) {
      const r = p.el.getBoundingClientRect();
      if (!r.width || r.top < H * 0.14 || r.top > H * 0.8) continue;
      const d = Math.abs(r.top - H * 0.42);
      if (d < bd) { bd = d; best = p; }
    }
    // hysteresis: stay where we are while it's still comfortably on screen
    if (B.perch && perches.includes(B.perch)) {
      const r = B.perch.el.getBoundingClientRect();
      if (r.width && r.top > H * 0.08 && r.top < H * 0.88 && (!best || Math.abs(r.top - H * 0.42) < bd + H * 0.3)) best = B.perch;
    }
    if (!best && personal && meEl && meEl.getBoundingClientRect().width) {
      best = B.perch && B.perch.el === meEl ? B.perch : Object.assign(asPerch(meEl), { fx: 0.5, scale: 0.55 });
    }
    if (best) goTo(best); else away();
  }

  function stepBird(dt) {
    if (B.st === "hidden") return false;
    B.alpha = lerp(B.alpha, B.ta, damp(B.st === "away" ? 1.6 : 6, dt));
    B.s = lerp(B.s, B.ts, damp(B.st === "away" ? 1.2 : 2.5, dt));
    B.tone = lerp(B.tone, B.tt, damp(3, dt));
    B.tail = lerp(B.tail, 0, damp(5, dt));

    if (B.st === "touchdown" || B.st === "perched") {
      const t = spot(B.perch);
      if (!t.ok) { away(); return true; }
      B.x = t.x; B.y = t.y; B.sp = 0; B.legs = 1; B.spread = lerp(B.spread, 0, damp(6, dt));
      B.bank = lerp(B.bank, 0, damp(8, dt)); B.bankW = lerp(B.bankW, 0, damp(6, dt));
      B.f = lerp(B.f, B.f >= 0 ? 1 : -1, damp(5, dt)); // keeps facing the way it landed
    }
    if (B.st === "touchdown") {
      // Landing with weight: a small compression that settles in one soft rebound, the wings flick up
      // with the impact, then fold down along the back.
      B.t += dt;
      const tt = B.t;
      B.sq = 0.085 * Math.exp(-tt * 10) * Math.cos(tt * 18);
      const up = ease(clamp(tt / 0.1, 0, 1)), down = ease(clamp((tt - 0.1) / 0.5, 0, 1));
      B.fl.arm = lerp(lerp(B.fl.arm, 1.45, up), 0, down); B.fl.hand = lerp(lerp(B.fl.hand, 1.5, up), 0, down);
      B.fold = down; B.pitch = lerp(B.pitch, -0.42, damp(5, dt));
      if (tt >= 0.65) { B.st = "perched"; B.sq = 0; B.idleAt = performance.now() + rand(2500, 5000); }
      return true;
    }
    if (B.st === "perched") {
      B.fold = lerp(B.fold, 1, damp(3, dt)); B.pitch = lerp(B.pitch, -0.42, damp(3, dt));
      B.fl.arm = lerp(B.fl.arm, 0, damp(4, dt)); B.fl.hand = lerp(B.fl.hand, 0, damp(4, dt));
      // small signs of life: a tail flick or a wing settle now and then
      if (performance.now() >= B.idleAt) {
        B.idleAt = performance.now() + rand(3500, 9000);
        if (Math.random() < 0.55) B.tail = rand(0.6, 1); else { B.fold = 0.55; B.fl.arm = 0.5; B.fl.hand = 0.4; }
      }
      // a very slight breath, so the resting mark is alive without moving from its pose
      B.sq = Math.sin(performance.now() / 1000 * 1.9) * 0.012;
      const busy = B.fold < 0.995 || B.tail > 0.02 || B.fl.arm > 0.01 || Math.abs(B.pitch + 0.42) > 0.004 || Math.abs(Math.abs(B.f) - 1) > 0.01;
      // at rest only the breath moves: the loop drops to a slow tick instead of every frame
      if (!busy) { clearTimeout(B.timer); B.timer = setTimeout(wake, 45); }
      return busy;
    }

    if (B.st === "takeoff") {
      B.t += dt;
      if (B.t < 0.14) { B.fold = lerp(B.fold, 0.8, damp(20, dt)); B.pitch = lerp(B.pitch, 0.1, damp(20, dt)); B.sq = 0.05 * Math.sin(B.t / 0.14 * Math.PI); return true; } // a small crouch
      B.sq = 0;
      B.ang = B.f >= 0 ? -0.75 : Math.PI + 0.75; B.sp = 230;
      B.st = "flying"; B.fold = 0.6;
      if (B.leaving) { B.leaving = false; B.st = "flying"; away(); }
    }

    // target in page coordinates
    let tx, ty, landing = false;
    if (B.st === "away") { tx = B.out.x; ty = B.out.y + SY; }
    else if (B.perch) { const t = spot(B.perch); if (!t.ok) { away(); return true; } tx = t.x; ty = t.y; landing = true; }
    else { away(); return true; }

    const dx = tx - B.x, dy = ty - B.y, d = Math.hypot(dx, dy);

    // The reader jumped far down the page? The bird is off screen anyway, so it slips out
    // and comes back in from the side, instead of racing across the whole page.
    const sy = B.y - SY;
    if (landing && d > H * 1.3 && (sy < -60 || sy > H + 60)) { B.st = "hidden"; enter(B.perch); return true; }

    if (B.st === "landing") {
      // Descent and final approach. The path is a curve that leaves with the bird's own momentum and
      // drops onto the perch from slightly above; speed falls away as it brakes. The wings change from
      // flight beats to big, slow braking strokes with the feathers fanned, the body tilts up and the
      // legs come down.
      B.t += dt / B.land;
      const t = clamp(B.t, 0, 1), u = 1 - Math.pow(1 - t, 1.8), v = 1 - u, F = B.from;
      const c1x = F.x + F.vx * B.land / 5.4, c1y = F.y + F.vy * B.land / 5.4;
      const c2x = tx - (tx >= F.x ? 1 : -1) * 26 * B.s, c2y = ty - 48 * B.s;
      B.x = v * v * v * F.x + 3 * v * v * u * c1x + 3 * v * u * u * c2x + u * u * u * tx;
      B.y = v * v * v * F.y + 3 * v * v * u * c1y + 3 * v * u * u * c2y + u * u * u * ty;
      B.f = lerp(B.f, F.x <= tx ? 1 : -1, damp(8, dt));
      const flare = ease(clamp((t - 0.55) / 0.35, 0, 1));
      B.pitch = lerp(B.pitch, lerp(lerp(-0.15, -0.7, ease(clamp(t / 0.7, 0, 1))), -0.48, flare), damp(9, dt));
      B.brake = ease(clamp((t - 0.25) / 0.35, 0, 1)); B.spread = B.brake;
      B.legs = ease(clamp((t - 0.4) / 0.4, 0, 1));
      B.bank = lerp(B.bank, 0, damp(5, dt)); B.bankW = lerp(B.bankW, 0, damp(4, dt));
      B.trI = lerp(B.trI, 0, damp(5, dt));
      flap(B.fl, dt, 1, false);
      B.bp += dt * TAU * lerp(3.4, 2.6, t);
      B.fl.arm = lerp(B.fl.arm, 1.2 + 0.38 * Math.sin(B.bp), B.brake);
      B.fl.hand = lerp(B.fl.hand, 1.38 + 0.42 * Math.sin(B.bp - 0.6), B.brake);
      B.fold = 0;
      if (B.t >= 1) { B.st = "touchdown"; B.t = 0; B.x = tx; B.y = ty; B.tail = 0.5; B.blur = null; B.hit = { x: tx, y: ty, t0: performance.now(), s: B.s }; }
      return true;
    }

    // Steering: speed and heading change gradually (limited acceleration and turn rate),
    // so the path is always a smooth arc. It slows as it nears its perch.
    const wantA = Math.atan2(dy, dx);
    const wantS = B.st === "away" ? CRUISE * 0.85 : CRUISE * clamp(d / 260, 0.32, 1);
    const turn = TURN * (B.sp < 220 ? 1.6 : 1);
    const da = clamp(angDiff(B.ang, wantA), -turn * dt, turn * dt);
    B.ang += da;
    B.sp += clamp(wantS - B.sp, -ACC * dt, ACC * dt);
    const weave = d > 180 && B.st !== "away" ? Math.sin(performance.now() / 900) * 0.08 : 0; // a slow, organic weave
    const vx = Math.cos(B.ang + weave) * B.sp, vy = Math.sin(B.ang + weave) * B.sp;
    B.x += vx * dt; B.y += vy * dt;

    // body language: face the way it flies (turning through edge-on), pitch with the path
    B.f = lerp(B.f, vx >= 0 ? 1 : -1, damp(Math.abs(vx) > 60 ? 4.5 : 1.5, dt));
    const climb = Math.atan2(vy, Math.abs(vx) + 1);
    B.pitch = lerp(B.pitch, clamp(climb, -0.55, 0.55), damp(6, dt));
    B.fold = lerp(B.fold, 0, damp(9, dt));
    B.legs = lerp(B.legs, 0, damp(6, dt)); B.spread = lerp(B.spread, 0, damp(4, dt)); B.brake = 0;
    // banking: the body rolls into the turn first and the wings follow a moment later
    const rate = da / Math.max(dt, 0.001);
    B.bank = lerp(B.bank, clamp(rate * 0.42, -1, 1) * (B.f >= 0 ? 1 : -1), damp(7, dt));
    B.bankW = lerp(B.bankW, B.bank, damp(3.2, dt));
    B.trI = lerp(B.trI, B.st === "away" ? 0 : clamp((B.sp / CRUISE - 0.55) * 1.5 + Math.abs(rate) * 0.3, 0, 1), damp(4, dt));
    const effort = clamp((vy < -40 ? 0.5 : 0) + (B.sp < CRUISE * 0.6 ? 0.45 : 0) + Math.abs(da / dt) * 0.12, 0, 1);
    flap(B.fl, dt, effort, B.sp > CRUISE * 0.7 && vy > -40);
    B.blur = null; // the old ghost copies are replaced by the motion trails

    if (landing && d < LAND_D * B.s / BASE + 40) { B.st = "landing"; B.t = 0; B.bp = 0; B.from = { x: B.x, y: B.y, vx, vy }; B.land = clamp(d / 250, 0.7, 1.05); }
    if (B.st === "away" && (B.alpha < 0.03 || d < 12)) { B.st = "hidden"; B.alpha = 0; return false; }
    return true;
  }
  function drawMain() {
    if (B.st === "hidden") return;
    const col = mix(WHITE, DARK, B.tone);
    drawTrail(ctx, B.trA, B.trI * B.alpha, col, B.s, SY);
    drawTrail(ctx, B.trB, B.trI * B.alpha * 0.7, col, B.s, SY);
    const flying = B.st === "flying" || B.st === "away";
    const beat = flying && !B.fl.glide ? 1 - B.fold : 0;
    const tips = drawBird(ctx, B.x, B.y - SY, { s: B.s, f: B.f, pitch: B.pitch + 0.035 * Math.sin(B.fl.ph) * beat, arm: B.fl.arm, hand: B.fl.hand, fold: B.fold, tone: B.tone,
      alpha: B.alpha, accent: personal, tail: B.tail + 0.22 * (0.5 + 0.5 * Math.sin(B.fl.ph + 2.2)) * beat, legs: B.legs, spread: B.spread,
      bank: B.bank, bankW: B.bankW, sq: B.sq, shadow: B.st === "perched" && B.fold > 0.8 });
    if (tips && B.trI > 0.03) {
      B.trA.push([tips.tail[0], tips.tail[1] + SY]); B.trB.push([tips.tail2[0], tips.tail2[1] + SY]);
      if (B.trA.length > 10) { B.trA.shift(); B.trB.shift(); }
    } else if (B.trA.length) { B.trA.shift(); B.trB.shift(); }
    if (B.hit) {
      const ht = (performance.now() - B.hit.t0) / 1000;
      drawImpact(ctx, B.hit.x, B.hit.y + 9.5 * B.hit.s - SY, ht, B.hit.s, col);
      if (ht > 0.5) B.hit = null;
    }
  }

  /* ---------- Fly-bys: a few birds cross the sky once ---------- */
  const guests = [];
  function flyby(n) {
    if (RM) return;
    n = SMALL ? Math.min(n, 4) : n;
    const ltr = Math.random() < 0.6, y0 = H * rand(0.1, 0.22);
    for (let i = 0; i < n; i++) {
      const s = BASE * rand(0.3, 0.55), sp = rand(260, 340) * (0.6 + s);
      guests.push({ x: ltr ? -40 - i * rand(30, 70) : W + 40 + i * rand(30, 70), y: y0 + rand(-40, 40), vx: ltr ? sp : -sp, s, fl: Flapper(), alpha: rand(0.4, 0.75), drift: rand(-12, 6) });
    }
    wake();
  }

  /* ---------- The flock: a choreographed formation driven by smoothed scroll progress ---------- */
  const flockMode = mode === "flock" && !personal;
  let flock = [], stage = [], prog = 0, progS = 0, flockT = 0;
  function makeFlock() {
    const n = SMALL ? 11 : 24;
    flock = Array.from({ length: n }, (_, i) => {
      const r = Math.sqrt(Math.random()), th = rand(0, TAU), depth = i === 0 ? 1 : rand(0, 1);
      return {
        cx: Math.cos(th) * r, cy: Math.sin(th) * r * 0.5,   // place in the loose cloud
        k: Math.ceil(i / 2), side: i % 2 ? -1 : 1,           // place in the V
        x: -60 - rand(0, 260), y: H * rand(0.12, 0.4), vx: 0, vy: 0, f: 1, pitch: 0,
        s: BASE * (i === 0 ? 0.78 : lerp(0.36, 0.62, depth)), alpha: i === 0 ? 1 : lerp(0.5, 0.92, depth),
        fl: Flapper(), wob: rand(0, TAU), wr: rand(0.6, 1.1), lag: rand(0, 0.25),
      };
    });
  }
  function readProgress() {
    // 0 = top of the page, 1 = the end of the last flock stage reaches the middle of the screen
    if (!stage.length) return 1.6;
    const top = stage[0].getBoundingClientRect().top + SY, lastR = stage[stage.length - 1].getBoundingClientRect();
    const end = lastR.bottom + SY - H * 0.5;
    return clamp((SY - top) / Math.max(1, end - top), -0.2, 1.6);
  }
  function stepFlock(dt) {
    flockT += dt;
    prog = readProgress();
    progS = lerp(progS, prog, damp(2.4, dt)); // the camera eases, so a flick of the wheel never yanks the birds
    const p = progS;
    const hero = SMALL ? { x: W * 0.5, y: H * 0.14 } : { x: W * 0.7, y: H * 0.36 };
    const mid = SMALL ? { x: W * 0.5, y: H * 0.13 } : { x: W * 0.5, y: H * 0.2 };
    const k1 = ease(clamp(p / 0.6, 0, 1)), k2 = ease(clamp((p - 0.72) / 0.45, 0, 1));
    let ax = lerp(hero.x, mid.x, k1), ay = lerp(hero.y, mid.y, k1);
    // a lazy figure of eight while on stage, so the flock is always flying, never hovering
    const orbit = (1 - k2) * (SMALL ? 0.55 : 1);
    ax += Math.sin(flockT * 0.3) * W * 0.1 * orbit; ay += Math.sin(flockT * 0.6) * H * 0.03 * orbit;
    // leaving: the whole formation flies out of frame, up and to the right
    ax = lerp(ax, W + 300, k2); ay = lerp(ay, -H * 0.15, k2);
    const headTo = k2 > 0.05 ? -0.3 : Math.cos(flockT * 0.3) >= 0 ? 0 : Math.PI;
    const spread = (SMALL ? W * 0.34 : W * 0.15) * lerp(1, 1.45, ease(clamp((p - 0.25) / 0.35, 0, 1))) * lerp(1, 0.6, k2);
    const vee = ease(clamp((p - 0.45) / 0.35, 0, 1));
    const gap = SMALL ? 19 : 30, ch = Math.cos(headTo), sh = Math.sin(headTo);
    let any = false;
    for (const b of flock) {
      const ox = lerp(b.cx * spread, -b.k * gap, vee), oy = lerp(b.cy * spread, b.side * b.k * gap * 0.62, vee);
      const tx = ax + ox * ch - oy * sh + Math.sin(flockT * b.wr + b.wob) * 7;
      const ty = ay + ox * sh + oy * ch + Math.cos(flockT * b.wr * 1.3 + b.wob) * 5;
      // critically damped spring: smooth arrival, no overshoot, no shaking
      const kk = 5.5 - b.lag * 6, c = 2 * Math.sqrt(kk);
      b.vx += ((tx - b.x) * kk - b.vx * c) * dt; b.vy += ((ty - b.y) * kk - b.vy * c) * dt;
      const sp = Math.hypot(b.vx, b.vy), lim = 560;
      if (sp > lim) { b.vx *= lim / sp; b.vy *= lim / sp; }
      b.x += b.vx * dt; b.y += b.vy * dt;
      // face the direction of travel; while drifting slowly, face the way the flock heads
      const dirx = Math.abs(b.vx) > 25 ? Math.sign(b.vx) : (Math.cos(headTo) >= 0 ? 1 : -1);
      b.f = lerp(b.f, dirx, damp(3, dt));
      b.pitch = lerp(b.pitch, clamp(Math.atan2(b.vy, Math.abs(b.vx) + 40), -0.5, 0.5), damp(4, dt));
      flap(b.fl, dt, clamp((b.vy < -30 ? 0.5 : 0.1) + (sp > 300 ? 0.3 : 0), 0, 1), sp < 320);
      if (b.x > -80 && b.x < W + 80 && b.y > -80 && b.y < H + 80) any = true;
    }
    return any || prog < 1.25;
  }
  function drawFlock() {
    for (let i = flock.length - 1; i >= 0; i--) {
      const b = flock[i];
      if (b.x < -90 || b.x > W + 90 || b.y < -90 || b.y > H + 90) continue;
      drawBird(ctx, b.x, b.y, { s: b.s, f: b.f, pitch: b.pitch, arm: b.fl.arm, hand: b.fl.hand, alpha: b.alpha });
    }
  }

  /* ---------- Main loop: runs only while something is moving ---------- */
  let raf = 0, last = 0;
  function wake() { if (!raf && !document.hidden) { last = performance.now(); raf = requestAnimationFrame(tick); } }
  function tick(now) {
    raf = 0;
    const dt = Math.min(0.04, (now - last) / 1000 || 0.016); last = now;
    SY = scrollY;
    let moving = false;
    ctx.clearRect(0, 0, W, H);
    if (flockMode) { moving = stepFlock(dt); drawFlock(); }
    else { moving = stepBird(dt); drawMain(); }
    for (let i = guests.length - 1; i >= 0; i--) {
      const g = guests[i];
      g.x += g.vx * dt; g.y += g.drift * dt;
      flap(g.fl, dt, 0.2, true);
      drawBird(ctx, g.x, g.y, { s: g.s, f: g.vx > 0 ? 1 : -1, pitch: 0.04, arm: g.fl.arm, hand: g.fl.hand, alpha: g.alpha });
      if (g.x < -140 || g.x > W + 140) guests.splice(i, 1);
      moving = true;
    }
    if (moving) raf = requestAnimationFrame(tick);
  }

  /* ---------- Reduced motion: one still bird resting on the first perch ---------- */
  function still() {
    SY = scrollY;
    ctx.clearRect(0, 0, W, H);
    if (flockMode) {
      if (readProgress() > 1) return;
      for (let i = 0; i < 9; i++) {
        const k = Math.ceil(i / 2), side = i % 2 ? -1 : 1;
        drawBird(ctx, (SMALL ? W * 0.62 : W * 0.68) - k * 30, (SMALL ? H * 0.14 : H * 0.32) + (i ? side * k * 18 : 0), { s: BASE * (i ? 0.45 : 0.7), alpha: i ? 0.8 : 1 });
      }
      return;
    }
    let p = perches.find((q) => { const r = q.el.getBoundingClientRect(); return r.width && r.top > 80 && r.top < H - 40; });
    if (!p && personal && meEl) p = Object.assign(asPerch(meEl), { fx: 0.5, scale: 0.55 });
    if (!p) return;
    const t = spot(p);
    drawBird(ctx, t.x, t.y - SY, { s: p.scale * BASE, f: t.x > W * 0.55 ? -1 : 1, pitch: -0.42, fold: 1, legs: 1, tone: p.tone, accent: personal, shadow: true });
  }

  /* ---------- Wiring ---------- */
  let queued = false;
  function onScroll() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false; SY = scrollY;
      if (RM) return still();
      for (const el of flybys) {
        if (el.dataset.flown) continue;
        const r = el.getBoundingClientRect();
        if (r.top < H * 0.55 && r.bottom > H * 0.3) { el.dataset.flown = "1"; flyby(parseInt(el.dataset.flyby, 10) || 5); }
      }
      chooser();
      wake();
    });
  }
  function start() {
    size(); scan();
    stage = [...document.querySelectorAll("[data-flock-stage]")];
    addEventListener("resize", () => { size(); scan(); if (RM) still(); else { chooser(); wake(); } });
    addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) wake(); });
    if (RM) { still(); window.BBBird.ready = true; return; }
    if (flockMode) { makeFlock(); progS = readProgress(); }
    let back = null;
    try { back = JSON.parse(sessionStorage.getItem("bb-bird") || "null"); sessionStorage.removeItem("bb-bird"); } catch (e) {}
    const delay = back && Date.now() - back.t < 8000 ? 200 : parseInt(document.body.dataset.birdDelay || "900", 10);
    setTimeout(() => { chooser(); wake(); }, delay);
    window.BBBird.ready = true;
  }

  // Leaving the page: the bird lifts off and climbs away; the next page brings it back in.
  window.BBBird.depart = (cb) => {
    try { sessionStorage.setItem("bb-bird", JSON.stringify({ t: Date.now() })); } catch (e) {}
    if (RM) return cb();
    if (!flockMode && B.st !== "hidden") away();
    setTimeout(cb, 300);
  };
  window.BBBird.flyby = flyby;
  window.BBBird.rescan = () => { scan(); chooser(); };
  window.BBBird._debug = () => ({ st: B.st, x: B.x, y: B.y, sp: B.sp, ang: B.ang, prog, progS, flock: flock.map((b) => [b.x, b.y, b.vx, b.vy, b.f]) });

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
