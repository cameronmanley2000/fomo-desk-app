/* Desk app. Reads live state from a secret gist (address lives only in this device's localStorage,
   delivered once through the URL fragment #d=<user>/<gistid>). Polls every 15s. */
(function () {
  "use strict";
  var POLL_MS = 15000, STALE_S = 60, LIVE_FRAME_S = 20;
  var LS_D = "desk.d", LS_LAST = "desk.last", LS_SEEN = "desk.seen";
  var $ = function (id) { return document.getElementById(id); };
  var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  var BOT_COL = { scanner: "#64d2ff", analyst: "#ffd60a", brain: "#bf5af2", executor: "#00d35a", risk: "#ff6b9a" };

  var S = { d: null, state: null, frame: null, frameTs: 0, range: "live", fails: 0, nextAt: 0, lastOk: 0, query: "", chartAnim: null };

  /* ---------- connection address ---------- */
  function parseD(s) {
    if (!s) return null;
    s = String(s).trim();
    var i = s.indexOf("#d="); if (i >= 0) s = s.slice(i + 3);
    else if (s.indexOf("d=") === 0) s = s.slice(2);
    try { s = decodeURIComponent(s); } catch (e) {}
    return /^[A-Za-z0-9-]{1,39}\/[0-9a-fA-F]{16,64}$/.test(s) ? s : null;
  }
  function initAddress() {
    var fromHash = parseD(location.hash);
    if (fromHash) { try { localStorage.setItem(LS_D, fromHash); } catch (e) {} }
    var d = fromHash; if (!d) { try { d = localStorage.getItem(LS_D); } catch (e) {} }
    S.d = parseD(d);
  }

  /* ---------- odometer ---------- */
  var odo = { el: null, txt: null };
  function odoBuild(el, text) {
    el.innerHTML = "";
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (c >= "0" && c <= "9") {
        var sl = document.createElement("span"); sl.className = "sl";
        var col = document.createElement("span"); col.className = "col";
        for (var k = 0; k < 10; k++) { var s = document.createElement("span"); s.textContent = k; col.appendChild(s); }
        col.style.transform = "translateY(-" + c + "em)";
        sl.appendChild(col); el.appendChild(sl);
      } else { var ch = document.createElement("span"); ch.className = "ch"; ch.textContent = c; el.appendChild(ch); }
    }
  }
  function odoSet(el, text) {
    if (odo.txt === text && odo.el === el) return;
    var shape = function (t) { return t.replace(/[0-9]/g, "0"); };
    if (reduce || odo.txt == null || shape(odo.txt) !== shape(text)) { odoBuild(el, text); }
    else {
      var cols = el.querySelectorAll(".col"), ci = 0;
      for (var i = 0; i < text.length; i++) {
        if (text[i] >= "0" && text[i] <= "9") {
          if (text[i] !== odo.txt[i]) {
            var col = cols[ci];
            col.style.transition = "transform 600ms cubic-bezier(.16,.84,.3,1) " + (ci * 30) + "ms";
            col.style.transform = "translateY(-" + text[i] + "em)";
          }
          ci++;
        }
      }
    }
    odo.txt = text; odo.el = el; el.setAttribute("aria-label", text);
  }

  /* ---------- helpers ---------- */
  function money(v) { return "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function clock(ts) { return new Date(ts * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }); }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function safeUrl(u) { return typeof u === "string" && /^https:\/\/fomo\.family\//.test(u) ? u : null; }
  function nowS() { return Date.now() / 1000; }

  /* ---------- tabs ---------- */
  function go(name) {
    ["home", "bots", "activity", "account"].forEach(function (t) { $(t).classList.toggle("on", t === name); });
    document.querySelectorAll("#tabbar button").forEach(function (b) { b.classList.toggle("on", b.dataset.go === name); });
    window.scrollTo(0, 0);
    if (name === "activity") markSeen();
    if (S.state) drawChart();
  }
  document.addEventListener("click", function (e) {
    var t = e.target.closest("[data-go]"); if (t) go(t.dataset.go);
  });

  /* ---------- rendering ---------- */
  function actRow(a) {
    var col = BOT_COL[(a.bot || "").toLowerCase()] || "#64d2ff";
    var cls = "val mu", v = a.value || "";
    if (/^\+/.test(v)) cls = "val up"; else if (/^-/.test(v)) cls = "val dn";
    var url = safeUrl(a.coin_url);
    var tag = url ? "a" : "div";
    return "<" + tag + " class='item'" + (url ? " href='" + esc(url) + "' target='_blank' rel='noopener'" : "") + ">" +
      "<span class='ico' style='color:" + col + "'>" + esc((a.bot || "?")[0]) + "</span>" +
      "<span class='it'><b>" + esc(a.title) + (a.demo ? "<span class='dtag'>DEMO</span>" : "") + "</b><small>" + esc(a.sub) + "</small></span>" +
      "<span class='" + cls + "'>" + esc(v) + "</span></" + tag + ">";
  }
  function filterActs(list) {
    var q = S.query.trim().toLowerCase(); if (!q) return list;
    return list.filter(function (a) { return (a.title + " " + a.sub).toLowerCase().indexOf(q) >= 0; });
  }
  function renderLists(st) {
    var acts = filterActs(st.activity || []);
    $("homeAct").innerHTML = acts.length ? acts.slice(0, 5).map(actRow).join("") : "<div class='empty'>" + (S.query ? "No matches" : "Waiting for the first trade") + "</div>";
    $("actList").innerHTML = acts.length ? acts.map(actRow).join("") : "<div class='empty'>" + (S.query ? "No matches" : "Nothing yet tonight") + "</div>";
  }
  function renderBots(st) {
    var bots = st.bots || [], rules = st.rules || {};
    var running = bots.filter(function (b) { return b.ok; }).length;
    $("botsCount").textContent = running;
    $("carousel").innerHTML = bots.map(function (b) {
      var pills = "";
      if (b.id === "risk" && rules.stop_pct != null) pills = "<span class='pill r'>stop -" + esc(rules.stop_pct) + "%</span><span class='pill g'>trail " + esc(rules.trail_pct) + "%</span>";
      return "<div class='bcard'><div class='bname'><i class='bdot' style='background:" + (b.ok ? b.color : "var(--t3)") + "'></i>" + esc(b.name) + "</div><div class='bline'>" + esc(b.line) + "</div><div class='bsub'>" + (b.ok ? "Running" : "No heartbeat") + "</div>" + pills + "</div>";
    }).join("");
    var acts = st.activity || [];
    $("botList").innerHTML = bots.map(function (b) {
      var mine = acts.filter(function (a) { return (a.bot || "").toLowerCase() === b.id; }).slice(0, 20);
      return "<div class='bfull'><div class='top'><i class='bdot' style='background:" + (b.ok ? "var(--green)" : "var(--red)") + "'></i><b style='color:" + b.color + "'>" + esc(b.name) + "</b><span class='sw " + (b.ok ? "on" : "") + "' title='Read-only'></span></div>" +
        "<div class='bline'>" + esc(b.line) + "</div>" +
        (mine.length ? "<div class='dec'>" + mine.map(function (a) { var u = safeUrl(a.coin_url); return (u ? "<a href='" + esc(u) + "' target='_blank' rel='noopener' style='color:var(--blue)'>" + esc(a.title) + "</a>" : esc(a.title)) + " · " + esc(a.value); }).join("<br>") + "</div>" : "<div class='dec'>No decisions yet</div>") + "</div>";
    }).join("");
  }
  function renderAccount(st) {
    var ac = st.account || {};
    $("acCash").textContent = ac.paper_start_cash != null ? money(ac.paper_start_cash) : "—";
    $("acTs").textContent = clock(st.ts);
    $("acDemo").textContent = st.demo ? "DEMO (simulated)" : "PAPER engine";
    var p = safeUrl(ac.profile_url); if (p) $("acProfile").href = p;
    S.invite = safeUrl(ac.signup_url);
  }
  function renderHero(st) {
    odoSet($("bal"), money(st.balance));
    var pct = st.today_pct, el = $("pct");
    el.textContent = (pct >= 0 ? "+" : "") + pct.toFixed(2) + "%"; el.className = "pct " + (pct >= 0 ? "up" : "dn");
    var m = $("mult"); m.hidden = false; m.textContent = Number(st.multiplier).toFixed(2) + "×";
    $("paperBadge").hidden = st.mode !== "PAPER";
    $("demoBanner").hidden = !st.demo;
    if (st.demo && st.demo_note) $("demoBanner").textContent = st.demo_note;
    var seen = +(localStorage.getItem(LS_SEEN) || 0), maxId = 0;
    (st.activity || []).forEach(function (a) { if (a.id > maxId) maxId = a.id; });
    $("bellDot").hidden = !(maxId > seen); S.maxId = maxId;
  }
  function markSeen() { try { localStorage.setItem(LS_SEEN, S.maxId || 0); } catch (e) {} $("bellDot").hidden = true; }
  function renderLive(st) {
    var lane = st.lane, txt = st.lane_text || "Idle";
    var ln = $("lane"); ln.textContent = txt; ln.style.color = BOT_COL[lane] || "var(--t2)";
    var lo = st.last_order;
    $("loText").textContent = lo ? lo.text : "No orders yet";
    $("loChecks").innerHTML = lo ? [["screen", lo.screen], ["api", lo.api], ["chain", lo.chain]].map(function (c) { return "<i class='" + (c[1] ? "" : "no") + "' title='" + c[0] + "'>" + (c[1] ? "✓" : "·") + "</i>"; }).join("") : "";
  }
  function liveDot() {
    var d = $("ldot"), t = $("ltxt");
    if (!S.frameTs) { d.className = "ldot"; t.textContent = "Waiting for a frame"; return; }
    var live = nowS() - S.frameTs < LIVE_FRAME_S;
    d.className = "ldot" + (live ? " live" : "");
    t.textContent = live ? "Live · Bot's computer" : "Last frame " + clock(S.frameTs);
  }
  function showFrame(fr) {
    if (!fr || !fr.b64 || fr.ts === S.frameTs) return;
    var a = $("imgA"), b = $("imgB"), cur = a.classList.contains("on") ? a : b, nxt = cur === a ? b : a;
    var src = "data:" + (fr.mime || "image/jpeg") + ";base64," + fr.b64;
    nxt.onload = function () { nxt.classList.add("on"); cur.classList.remove("on"); $("screenSk").style.display = "none"; $("fullImg").src = src; };
    nxt.src = src; S.frameTs = fr.ts; liveDot();
  }

  /* ---------- chart ---------- */
  function drawChart(progress) {
    var st = S.state; if (!st) return;
    var pts = st.chart || [];
    $("chartEmpty").hidden = pts.length > 1 || (st.activity || []).length > 0;
    DeskChart.draw($("chart"), { pts: pts, marks: st.marks, start: st.night_start, range: S.range, now: Math.max(nowS(), pts.length ? pts[pts.length - 1][0] : 0), progress: progress });
  }
  function animateChart() {
    if (reduce) { drawChart(1); return; }
    var t0 = performance.now();
    var step = function (t) { var p = Math.min(1, (t - t0) / 250); drawChart(1 - Math.pow(1 - p, 3)); if (p < 1) S.chartAnim = requestAnimationFrame(step); };
    cancelAnimationFrame(S.chartAnim); S.chartAnim = requestAnimationFrame(step);
  }
  $("ranges").addEventListener("click", function (e) {
    var b = e.target.closest("button"); if (!b) return;
    S.range = b.dataset.r;
    document.querySelectorAll("#ranges button").forEach(function (x) { x.classList.toggle("on", x === b); });
    drawChart(1);
  });
  window.addEventListener("resize", function () { drawChart(1); });

  /* ---------- error row ---------- */
  function errTick() {
    var el = $("err"), stale = S.state && (nowS() - S.state.ts > STALE_S);
    var bad = S.fails > 0 || stale;
    if (!bad) { el.hidden = true; return; }
    var n = Math.max(0, Math.ceil((S.nextAt - Date.now()) / 1000));
    el.hidden = false;
    el.textContent = "Desk offline · retrying in " + n + "s · last update " + (S.state ? clock(S.state.ts) : "never");
  }

  /* ---------- data ---------- */
  function base() { return "https://gist.githubusercontent.com/" + S.d + "/raw/"; }
  function getJSON(name) {
    var ctl = new AbortController(), to = setTimeout(function () { ctl.abort(); }, 10000);
    return fetch(base() + name + "?t=" + Date.now(), { cache: "no-store", signal: ctl.signal }).then(function (r) {
      clearTimeout(to); if (!r.ok) throw new Error("HTTP " + r.status); return r.json();
    }, function (e) { clearTimeout(to); throw e; });
  }
  function apply(st, animate) {
    var prevLast = S.state && S.state.chart && S.state.chart.length ? S.state.chart[S.state.chart.length - 1][0] : null;
    S.state = st;
    renderHero(st); renderLive(st); renderBots(st); renderLists(st); renderAccount(st);
    var last = st.chart && st.chart.length ? st.chart[st.chart.length - 1][0] : null;
    if (animate && prevLast != null && last !== prevLast) animateChart(); else drawChart(1);
    $("foot").textContent = "Updated " + clock(st.ts) + " · refreshes every 15s";
  }
  var polling = false, timer = null;
  function poll() {
    if (polling || !S.d) return;
    polling = true; clearTimeout(timer);
    getJSON("state.json").then(function (st) {
      if (!st || st.schema !== 1) throw new Error("bad state");
      S.fails = 0; S.lastOk = Date.now();
      var had = !!S.state; apply(st, had);
      try { localStorage.setItem(LS_LAST, JSON.stringify(st)); } catch (e) {}
      return getJSON("frame.json").then(showFrame, function () {});
    }).catch(function () { S.fails++; }).then(function () {
      polling = false; S.nextAt = Date.now() + POLL_MS; errTick();
      timer = setTimeout(poll, POLL_MS);
    });
  }

  /* ---------- skeletons ---------- */
  function skeletons() {
    $("carousel").innerHTML = [1, 2, 3].map(function () { return "<div class='bcard'><span class='sk' style='width:100%;height:84px'></span></div>"; }).join("");
    var row = "<div class='item'><span class='sk' style='width:36px;height:36px;border-radius:18px'></span><span class='it'><span class='sk' style='width:60%;height:14px'></span></span></div>";
    $("homeAct").innerHTML = row + row + row;
  }

  /* ---------- misc UI ---------- */
  $("searchBtn").addEventListener("click", function () {
    var s = $("search"); s.hidden = !s.hidden; if (!s.hidden) s.focus(); else { s.value = ""; S.query = ""; if (S.state) renderLists(S.state); }
  });
  $("search").addEventListener("input", function (e) { S.query = e.target.value; if (S.state) renderLists(S.state); });
  $("bellBtn").addEventListener("click", function () { markSeen(); go("activity"); });
  $("screen").addEventListener("click", function () { if (S.frameTs) $("full").hidden = false; });
  $("fullClose").addEventListener("click", function () { $("full").hidden = true; });
  function toast(t) { $("toast").textContent = t; setTimeout(function () { $("toast").textContent = ""; }, 2500); }
  $("acInvite").addEventListener("click", function () {
    var u = S.invite; if (!u) return;
    if (navigator.share) navigator.share({ url: u }).catch(function () {});
    else if (navigator.clipboard) navigator.clipboard.writeText(u).then(function () { toast("Link copied"); }); else toast(u);
  });
  $("acForget").addEventListener("click", function () { try { localStorage.removeItem(LS_D); localStorage.removeItem(LS_LAST); } catch (e) {} location.href = location.pathname; });
  function connectPasted() {
    var d = parseD($("pasteIn").value); if (!d) { $("pasteIn").value = ""; $("pasteIn").placeholder = "That link doesn't look right"; return; }
    try { localStorage.setItem(LS_D, d); } catch (e) {} location.reload();
  }
  $("pasteBtn").addEventListener("click", connectPasted);

  /* ---------- boot ---------- */
  initAddress();
  if (!S.d) { $("setup").hidden = false; }
  else {
    skeletons();
    try { var cached = JSON.parse(localStorage.getItem(LS_LAST) || "null"); if (cached && cached.schema === 1) { apply(cached, false); } } catch (e) {}
    poll();
    setInterval(function () { liveDot(); errTick(); }, 1000);
    document.addEventListener("visibilitychange", function () { if (!document.hidden && Date.now() - S.lastOk > 5000) poll(); });
  }
  if ("serviceWorker" in navigator) window.addEventListener("load", function () { navigator.serviceWorker.register("sw.js").catch(function () {}); });
})();
