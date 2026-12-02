/* Canvas line chart, devicePixelRatio aware. No libraries. */
(function () {
  var COL = { buy: "#0a84ff", win: "#00d35a", loss: "#ff453a" };
  var RANGE_S = { live: 1800, "1h": 3600, "4h": 14400, "1d": 86400, "1w": 604800 };

  function windowFor(range, pts, now) {
    if (range === "all" || !RANGE_S[range]) return [pts.length ? pts[0][0] : now - 60, now];
    return [now - RANGE_S[range], now];
  }

  function draw(canvas, o) {
    var dpr = window.devicePixelRatio || 1;
    var w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    var g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    var all = o.pts || [];
    if (!all.length) return;
    var now = o.now, win = windowFor(o.range, all, now);
    var t0 = win[0], t1 = Math.max(win[1], t0 + 60);
    var pts = all.filter(function (p) { return p[0] >= t0; });
    // keep the point just before the window so the line enters from the left edge
    var before = all.filter(function (p) { return p[0] < t0; });
    if (before.length) pts.unshift(before[before.length - 1]);
    if (!pts.length) pts = [all[all.length - 1]];
    // slide-in of the newest point
    var prog = o.progress == null ? 1 : o.progress;
    var draw_pts = pts.slice();
    if (prog < 1 && pts.length > 1) {
      var a = pts[pts.length - 2], b = pts[pts.length - 1];
      draw_pts[draw_pts.length - 1] = [a[0] + (b[0] - a[0]) * prog, a[1] + (b[1] - a[1]) * prog];
    }
    var lo = o.start, hi = o.start;
    pts.forEach(function (p) { if (p[1] < lo) lo = p[1]; if (p[1] > hi) hi = p[1]; });
    var span = (hi - lo) || Math.max(0.5, hi * 0.02);
    lo -= span * 0.12; hi += span * 0.12;
    var padT = 52, padB = 8, padL = 4, padR = 10;
    function X(t) { return padL + (w - padL - padR) * Math.max(0, Math.min(1, (t - t0) / (t1 - t0))); }
    function Y(v) { return padT + (h - padT - padB) * (1 - (v - lo) / (hi - lo)); }
    // dashed start line
    var ys = Y(o.start);
    g.save(); g.setLineDash([4, 5]); g.strokeStyle = "rgba(235,235,245,0.3)"; g.lineWidth = 1;
    g.beginPath(); g.moveTo(0, ys); g.lineTo(w, ys); g.stroke(); g.restore();
    // gradient under the line
    var grad = g.createLinearGradient(0, padT, 0, h);
    grad.addColorStop(0, "rgba(0,211,90,0.28)"); grad.addColorStop(1, "rgba(0,211,90,0)");
    g.beginPath();
    draw_pts.forEach(function (p, i) { var x = X(p[0]), y = Y(p[1]); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    var last = draw_pts[draw_pts.length - 1];
    g.lineTo(X(last[0]), h); g.lineTo(X(draw_pts[0][0]), h); g.closePath(); g.fillStyle = grad; g.fill();
    // line
    g.beginPath(); g.lineJoin = "round"; g.lineCap = "round"; g.lineWidth = 2.25; g.strokeStyle = "#00d35a";
    draw_pts.forEach(function (p, i) { var x = X(p[0]), y = Y(p[1]); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke();
    var lx = X(last[0]), ly = Y(last[1]);
    g.beginPath(); g.arc(lx, ly, 4, 0, 6.2832); g.fillStyle = "#00d35a"; g.fill();
    // marks above the line; a later mark moves up a row, never overlaps
    g.font = "600 11px -apple-system, system-ui, sans-serif"; g.textBaseline = "alphabetic";
    var placed = [];
    (o.marks || []).filter(function (m) { return m.t >= t0 && m.t <= now; }).sort(function (a, b) { return a.t - b.t; }).forEach(function (m) {
      var near = pts[0];
      pts.forEach(function (p) { if (Math.abs(p[0] - m.t) < Math.abs(near[0] - m.t)) near = p; });
      var x = X(m.t), y = Y(near[1]), tw = g.measureText(m.text).width;
      var left = Math.max(2, Math.min(w - tw - 2, x - tw / 2));
      var row = 0, yy;
      for (;;) {
        yy = y - 12 - row * 15;
        var clash = placed.some(function (r) { return Math.abs(r.y - yy) < 14 && left < r.x + r.w + 3 && left + tw + 3 > r.x; });
        if (!clash || yy < 12) break;
        row++;
      }
      placed.push({ x: left, w: tw, y: yy });
      g.fillStyle = COL[m.kind] || "#fff"; g.fillText(m.text, left, yy);
      g.beginPath(); g.arc(x, y, 2.5, 0, 6.2832); g.fill();
    });
  }
  window.DeskChart = { draw: draw };
})();
