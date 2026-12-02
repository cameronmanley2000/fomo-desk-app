/* Canvas drawing for the desk app. No libraries. Every canvas is devicePixelRatio aware.
   DeskChart.line     balance line + dashed start line + marks (a later mark moves up a row, never overlaps)
   DeskChart.candles  1-minute candles + the orange dashed exit line
   DeskChart.audit    the coin as 8 discs, a cyan beam reads each layer in turn */
(function () {
  "use strict";
  var GREEN = "#00d35a", RED = "#ff453a", ORANGE = "#ff9f0a", CYAN = "#64d2ff", BLUE = "#0a84ff", T2 = "rgba(235,235,245,0.6)", T3 = "rgba(235,235,245,0.3)", C2 = "#2c2c2e";
  var MARK = { buy: BLUE, win: GREEN, loss: RED };
  var FONT = "-apple-system, 'SF Pro Text', system-ui, sans-serif";

  function setup(canvas) {
    var dpr = window.devicePixelRatio || 1, w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return null;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    var g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    return { g: g, w: w, h: h };
  }

  /* ---------------------------------------------------------------- balance line */
  function line(canvas, o) {
    var c = setup(canvas); if (!c) return;
    var g = c.g, w = c.w, h = c.h, all = o.pts || [];
    if (!all.length) return;
    var t0 = o.t0, t1 = Math.max(o.t1, t0 + 60);
    var pts = all.filter(function (p) { return p[0] >= t0; });
    var before = all.filter(function (p) { return p[0] < t0; });
    if (before.length) pts.unshift(before[before.length - 1]);
    if (!pts.length) pts = [all[all.length - 1]];
    var prog = o.progress == null ? 1 : o.progress, dp = pts.slice();
    if (prog < 1 && pts.length > 1) {                                // the newest point slides in
      var a = pts[pts.length - 2], b = pts[pts.length - 1];
      dp[dp.length - 1] = [a[0] + (b[0] - a[0]) * prog, a[1] + (b[1] - a[1]) * prog];
    }
    var lo = o.start, hi = o.start;
    pts.forEach(function (p) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; });
    var span = (hi - lo) || Math.max(0.5, hi * 0.02);
    lo -= span * 0.12; hi += span * 0.12;
    var padT = 52, padB = 8, padL = 4, padR = 10;
    function X(t) { return padL + (w - padL - padR) * Math.max(0, Math.min(1, (t - t0) / (t1 - t0))); }
    function Y(v) { return padT + (h - padT - padB) * (1 - (v - lo) / (hi - lo)); }
    var ys = Y(o.start);
    g.save(); g.setLineDash([4, 5]); g.strokeStyle = T3; g.lineWidth = 1; g.beginPath(); g.moveTo(0, ys); g.lineTo(w, ys); g.stroke(); g.restore();
    var grad = g.createLinearGradient(0, padT, 0, h);
    grad.addColorStop(0, "rgba(0,211,90,0.28)"); grad.addColorStop(1, "rgba(0,211,90,0)");
    g.beginPath();
    dp.forEach(function (p, i) { var x = X(p[0]), y = Y(p[1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    var last = dp[dp.length - 1];
    g.lineTo(X(last[0]), h); g.lineTo(X(dp[0][0]), h); g.closePath(); g.fillStyle = grad; g.fill();
    g.beginPath(); g.lineJoin = "round"; g.lineCap = "round"; g.lineWidth = 2.25; g.strokeStyle = GREEN;
    dp.forEach(function (p, i) { var x = X(p[0]), y = Y(p[1]); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
    g.stroke();
    g.beginPath(); g.arc(X(last[0]), Y(last[1]), 4, 0, 6.2832); g.fillStyle = GREEN; g.fill();
    g.font = "600 11px " + FONT; g.textBaseline = "alphabetic";
    var placed = [];
    (o.marks || []).filter(function (m) { return m.t >= t0 && m.t <= t1; }).sort(function (a, b) { return a.t - b.t; }).forEach(function (m) {
      var near = pts[0];
      pts.forEach(function (p) { if (Math.abs(p[0] - m.t) < Math.abs(near[0] - m.t)) near = p; });
      var x = X(m.t), y = Y(near[1]), tw = g.measureText(m.text).width;
      var left = Math.max(2, Math.min(w - tw - 2, x - tw / 2)), row = 0, yy;
      for (;;) {
        yy = y - 12 - row * 15;
        var clash = placed.some(function (r) { return Math.abs(r.y - yy) < 14 && left < r.x + r.w + 3 && left + tw + 3 > r.x; });
        if (!clash || yy < 12) break;
        row++;
      }
      placed.push({ x: left, w: tw, y: yy });
      g.fillStyle = MARK[m.kind] || "#fff"; g.fillText(m.text, left, yy);
      g.beginPath(); g.arc(x, y, 2.5, 0, 6.2832); g.fill();
    });
  }

  /* ---------------------------------------------------------------- candles */
  var SUBD = "₀₁₂₃₄₅₆₇₈₉";
  function priceLabel(p) {
    if (p >= 1) return p.toFixed(2);
    if (p >= 0.01) return p.toFixed(4);
    var s = p.toFixed(14).slice(2), z = 0;
    while (z < s.length && s[z] === "0") z++;
    var sig = s.slice(z, z + 3).replace(/0+$/, "") || "0";
    return z >= 3 ? "0.0" + String(z).split("").map(function (d) { return SUBD[+d]; }).join("") + sig : "0." + s.slice(0, z) + sig;
  }
  function candles(canvas, o) {
    var c = setup(canvas); if (!c) return;
    var g = c.g, w = c.w, h = c.h, cs = o.candles || [];
    if (!cs.length) return;
    var lo = Infinity, hi = -Infinity;
    cs.forEach(function (k) { if (k.l < lo) lo = k.l; if (k.h > hi) hi = k.h; });
    if (o.stop != null) { lo = Math.min(lo, o.stop); hi = Math.max(hi, o.stop); }
    var span = (hi - lo) || hi * 0.02 || 1e-9; lo -= span * 0.08; hi += span * 0.08;
    var padL = 4, padR = 54, padT = 8, padB = 18;
    function Y(v) { return padT + (h - padT - padB) * (1 - (v - lo) / (hi - lo)); }
    var n = Math.max(cs.length, 20), cw = (w - padL - padR) / n, bw = Math.max(2, cw * 0.62);
    g.font = "500 10px " + FONT; g.textBaseline = "middle"; g.fillStyle = T3; g.strokeStyle = "rgba(84,84,88,0.35)"; g.lineWidth = 1;
    for (var i = 0; i < 4; i++) {                                   // faint price grid, labels on the right
      var v = lo + (hi - lo) * (i + 0.5) / 4, y = Y(v);
      g.beginPath(); g.moveTo(0, y); g.lineTo(w - padR + 6, y); g.stroke();
      g.fillText(priceLabel(v), w - padR + 8, y);
    }
    var off = (n - cs.length) * cw;
    cs.forEach(function (k, j) {
      var x = padL + off + j * cw + cw / 2, up = k.c >= k.o, col = up ? GREEN : RED;
      g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1.2;
      g.beginPath(); g.moveTo(x, Y(k.h)); g.lineTo(x, Y(k.l)); g.stroke();
      var y1 = Y(Math.max(k.o, k.c)), y2 = Y(Math.min(k.o, k.c));
      g.fillRect(x - bw / 2, y1, bw, Math.max(1.5, y2 - y1));
    });
    if (o.stop != null) {                                           // the exit line
      var ys = Y(o.stop);
      g.save(); g.setLineDash([5, 4]); g.strokeStyle = ORANGE; g.lineWidth = 1.4; g.beginPath(); g.moveTo(0, ys); g.lineTo(w - padR + 6, ys); g.stroke(); g.restore();
      g.fillStyle = ORANGE; g.font = "600 10px " + FONT; g.textBaseline = "bottom"; g.fillText(o.stopLabel || "Exit", 6, ys - 3);
    }
  }

  /* ---------------------------------------------------------------- audit discs */
  var DWELL = 300;                                                  // ms the beam stays on each layer
  function auditDraw(canvas, layers, label, t, reduce) {
    var c = setup(canvas); if (!c) return false;
    var g = c.g, w = c.w, h = c.h, cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - 34, r = 24;
    var step = Math.min(layers.length, Math.floor(t / DWELL)), done = reduce || t >= layers.length * DWELL + 200;
    g.lineWidth = 1; g.strokeStyle = "rgba(84,84,88,0.55)"; g.beginPath(); g.arc(cx, cy, R, 0, 6.2832); g.stroke();
    if (!done) {                                                    // the beam: a thin cyan line and a faint wedge
      var cur = Math.min(layers.length - 1, step), ang = -Math.PI / 2 + cur * 2 * Math.PI / layers.length + Math.min(1, (t % DWELL) / DWELL) * 0.2;
      g.fillStyle = "rgba(100,210,255,0.10)"; g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, R + 4, ang - 0.38, ang + 0.1); g.closePath(); g.fill();
      g.strokeStyle = CYAN; g.lineWidth = 2; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(ang) * (R + 4), cy + Math.sin(ang) * (R + 4)); g.stroke();
    }
    layers.forEach(function (L, i) {
      var a = -Math.PI / 2 + i * 2 * Math.PI / layers.length, x = cx + Math.cos(a) * R, y = cy + Math.sin(a) * R;
      var shown = done || i < step;
      var col = !shown ? C2 : (L.pass === true ? GREEN : L.pass === false ? RED : "#48484a");
      g.beginPath(); g.arc(x, y, r, 0, 6.2832); g.fillStyle = col; g.fill();
      if (!done && i === step) { g.lineWidth = 2; g.strokeStyle = CYAN; g.beginPath(); g.arc(x, y, r + 3, 0, 6.2832); g.stroke(); }
      g.strokeStyle = "#fff"; g.fillStyle = "#fff"; g.lineWidth = 2.6; g.lineCap = "round"; g.lineJoin = "round";
      if (!shown) { g.font = "600 13px " + FONT; g.textAlign = "center"; g.textBaseline = "middle"; g.fillStyle = T2; g.fillText(String(i + 1), x, y); }
      else if (L.pass === true) { g.beginPath(); g.moveTo(x - 8, y + 1); g.lineTo(x - 2.5, y + 6.5); g.lineTo(x + 8, y - 6); g.stroke(); }
      else if (L.pass === false) { g.beginPath(); g.moveTo(x - 6.5, y - 6.5); g.lineTo(x + 6.5, y + 6.5); g.moveTo(x + 6.5, y - 6.5); g.lineTo(x - 6.5, y + 6.5); g.stroke(); }
      else { g.beginPath(); g.moveTo(x - 6, y); g.lineTo(x + 6, y); g.stroke(); }
    });
    g.beginPath(); g.arc(cx, cy, 44, 0, 6.2832); g.fillStyle = "#1c1c1e"; g.fill();       // the coin in the middle
    g.fillStyle = "#fff"; g.font = "700 15px " + FONT; g.textAlign = "center"; g.textBaseline = "middle"; g.fillText((label || "?").slice(0, 6), cx, cy);
    g.textAlign = "start";
    return done;
  }
  function audit(canvas, layers, label, reduce) {
    var t0 = performance.now(), raf = 0, stopped = false;
    function frame(now) {
      if (stopped) return;
      var done = auditDraw(canvas, layers, label, now - t0, reduce);
      if (!done) raf = requestAnimationFrame(frame);
    }
    if (reduce) auditDraw(canvas, layers, label, 1e9, true); else raf = requestAnimationFrame(frame);
    return function () { stopped = true; cancelAnimationFrame(raf); };
  }

  window.DeskChart = { line: line, candles: candles, audit: audit, priceLabel: priceLabel };
})();
