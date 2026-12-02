/* Desk app (STEP 10). Reads the desk's shapes (state, chart, activity, bots, coin, audit, account, settings, frame) from a secret gist
   whose address lives only in this device's localStorage (delivered once through the URL fragment #d=<user>/<gistid>).
   Polls every 15s. Nothing is ever written to the desk from here unless a desk API link was added (#api=...): in Plan B it is
   read-only and the Sell sheet says so. Every FOMO link comes from the data (links.py on the box); this file never builds one. */
(function () {
  "use strict";
  var POLL_MS = 15000, STALE_S = 60;
  var LS_D = "desk.d", LS_API = "desk.api", LS_LAST = "desk.last", LS_SEEN = "desk.seen";
  var $ = function (id) { return document.getElementById(id); };
  var reduce = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  var BOT_COL = { scanner: "#64d2ff", analyst: "#ffd60a", brain: "#bf5af2", executor: "#00d35a", risk: "#ff6b9a" };
  var BOT_IDS = ["scanner", "analyst", "brain", "executor", "risk"];
  var MINT_RE = /^[A-Za-z0-9_-]{1,64}$/;
  var TABS = ["home", "bots", "activity", "account"];
  var PRESETS = [25, 50, 100];

  var S = { d: null, api: null, state: null, chart: null, act: null, frameTs: 0, range: "LIVE", fails: 0, nextAt: 0, lastOk: 0, query: "", chartAnim: null,
            r: "home", pushed: 0, cache: { coin: {}, audit: {}, bots: {}, account: null, settings: null }, missing: {}, stopAudit: null, sell: null, openGroup: null };

  /* ---------------------------------------------------------------- pure helpers (also exported for the node tests) */
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function safeUrl(u) { return typeof u === "string" && /^https:\/\/fomo\.family\//.test(u) ? u : null; }
  function nowS() { return Date.now() / 1000; }
  function money(v) { return v == null || isNaN(v) ? "—" : "$" + Number(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function signedMoney(v) { return v == null ? "—" : (v < 0 ? "-" : "+") + "$" + Math.abs(v).toFixed(2); }
  function pctText(v, d) { return v == null || isNaN(v) ? "—" : (v >= 0 ? "+" : "") + Number(v).toFixed(d == null ? 2 : d) + "%"; }
  var SUB = "₀₁₂₃₄₅₆₇₈₉";
  function fmtPrice(p) {
    if (p == null || isNaN(p)) return "—";
    p = Number(p);
    if (p >= 1) return "$" + p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    if (p >= 0.01) return "$" + p.toFixed(4);
    if (p <= 0) return "$0";
    var s = p.toFixed(14).slice(2), z = 0;
    while (z < s.length && s[z] === "0") z++;
    var sig = s.slice(z, z + 3).replace(/0+$/, "") || "0";
    if (z >= 3) return "$0.0" + String(z).split("").map(function (d) { return SUB[+d]; }).join("") + sig;
    return "$0." + s.slice(0, z) + sig;
  }
  function fmtBig(v) {
    if (v == null || isNaN(v)) return "—";
    v = Number(v);
    if (v >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return "$" + (v / 1e6).toFixed(2) + "M";
    if (v >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
    return "$" + v.toFixed(0);
  }
  function ageText(min) {
    if (min == null || isNaN(min)) return null;
    if (min < 60) return Math.max(1, Math.round(min)) + "m old";
    if (min < 2880) return Math.round(min / 60) + "h old";
    return Math.round(min / 1440) + "d old";
  }
  function clock(ts) { return new Date(ts * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" }); }
  function hm(ts) { return new Date(ts * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }); }
  function hashParams(h) {
    var o = {}; String(h || "").replace(/^#/, "").split("&").forEach(function (kv) {
      var i = kv.indexOf("="); if (i > 0) { var v = kv.slice(i + 1); try { v = decodeURIComponent(v); } catch (e) {} o[kv.slice(0, i)] = v; }
    }); return o;
  }
  function isLocalHost() { return /^(localhost|127\.0\.0\.1)$/.test(location.hostname); }
  function parseD(s) {
    if (!s) return null;
    s = String(s).trim();
    var i = s.indexOf("#d="); if (i >= 0) s = s.slice(i + 3); else if (s.indexOf("d=") === 0) s = s.slice(2);
    var j = s.indexOf("&"); if (j > 0) s = s.slice(0, j);
    try { s = decodeURIComponent(s); } catch (e) {}
    if (s === "dev") return isLocalHost() ? "dev" : null;                // test harness only: same-origin /d/ on localhost
    return /^[A-Za-z0-9-]{1,39}\/[0-9a-fA-F]{16,64}$/.test(s) ? s : null;
  }
  function parseApi(s) {
    try {
      var j = JSON.parse(atob(String(s).replace(/-/g, "+").replace(/_/g, "/")));
      var okBase = typeof j.b === "string" && (/^https:\/\/[A-Za-z0-9.-]+(:\d+)?$/.test(j.b) || (/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(j.b)));
      return okBase && typeof j.k === "string" && j.k.length >= 16 && j.k.length <= 200 ? { b: j.b, k: j.k } : null;
    } catch (e) { return null; }
  }
  function parseRoute(r) {
    r = String(r || "home"); var p = r.split("/"), name = p[0];
    if (TABS.indexOf(name) >= 0 && p.length === 1) return { name: name, arg: "" };
    if ((name === "coin" || name === "audit") && p[1] && MINT_RE.test(p.slice(1).join("/"))) return { name: name, arg: p.slice(1).join("/") };
    return { name: "home", arg: "" };
  }
  function niceStep(lo, hi, isInt) {
    var span = hi - lo; if (!(span > 0)) return 1;
    var raw = span / 200, pow = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / pow;
    var step = (f < 1.5 ? 1 : f < 3.5 ? 2 : f < 7.5 ? 5 : 10) * pow;
    if (isInt) step = Math.max(1, Math.round(step));
    return +step.toPrecision(2);
  }
  var UNITS = { pct: "%", usd: "$", s: "s", min: "min", h: "h", x: "×" };
  function labelOf(key) {
    var w = key.split(".").pop().split("_"), unit = "";
    if (w.length > 1 && UNITS[w[w.length - 1]]) { unit = UNITS[w[w.length - 1]]; w.pop(); }
    var t = w.join(" "); return { text: t.charAt(0).toUpperCase() + t.slice(1), unit: unit };
  }
  function markText(m, stopPct) {
    var v = String(m.value || "").split(" ")[0];
    if (m.kind === "bought") return { t: m.t, text: m.title || "Bought", kind: "buy" };
    if (m.kind === "stopped") return { t: m.t, text: "-" + (stopPct != null ? stopPct : "") + "% · " + v, kind: "loss" };
    if (m.kind === "sold") return { t: m.t, text: v, kind: v.charAt(0) === "-" ? "loss" : "win" };
    return null;
  }
  function liveThreshold(st) { var h = st && st.hosting; return h && h.frame_every_s ? h.frame_every_s * 2 + 5 : 5; }
  window.DeskUtil = { esc: esc, safeUrl: safeUrl, fmtPrice: fmtPrice, fmtBig: fmtBig, ageText: ageText, parseD: parseD, parseApi: parseApi, parseRoute: parseRoute,
                      niceStep: niceStep, labelOf: labelOf, markText: markText, liveThreshold: liveThreshold, pctText: pctText, signedMoney: signedMoney, hashParams: hashParams };

  /* ---------------------------------------------------------------- odometer (changed digits roll 600ms, 30ms stagger) */
  function odoBuild(el, text) {
    el.innerHTML = "";
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (c >= "0" && c <= "9") {
        var sl = document.createElement("span"); sl.className = "sl";
        var col = document.createElement("span"); col.className = "col";
        for (var k = 0; k < 10; k++) { var s = document.createElement("span"); s.textContent = k; col.appendChild(s); }
        col.style.transform = "translateY(-" + c + "em)"; sl.appendChild(col); el.appendChild(sl);
      } else { var ch = document.createElement("span"); ch.className = "ch"; ch.textContent = c; el.appendChild(ch); }
    }
  }
  function odoSet(el, text) {
    if (el._t === text) return;
    var shape = function (t) { return t.replace(/[0-9]/g, "0"); };
    if (reduce || el._t == null || shape(el._t) !== shape(text)) odoBuild(el, text);
    else {
      var cols = el.querySelectorAll(".col"), ci = 0;
      for (var i = 0; i < text.length; i++) if (text[i] >= "0" && text[i] <= "9") {
        if (text[i] !== el._t[i]) { var col = cols[ci]; col.style.transition = "transform 600ms cubic-bezier(.16,.84,.3,1) " + (ci * 30) + "ms"; col.style.transform = "translateY(-" + text[i] + "em)"; }
        ci++;
      }
    }
    el._t = text; el.setAttribute("aria-label", text);
  }

  /* ---------------------------------------------------------------- connection */
  function initAddress() {
    var hp = hashParams(location.hash), d = parseD(hp.d ? "d=" + hp.d : "");
    if (d) { try { localStorage.setItem(LS_D, d); } catch (e) {} }
    var a = hp.api ? parseApi(hp.api) : null;
    if (a) { try { localStorage.setItem(LS_API, JSON.stringify(a)); } catch (e) {} }
    if (!d) { try { d = parseD("d=" + (localStorage.getItem(LS_D) || "")); } catch (e) {} }
    S.d = d;
    try { S.api = a || JSON.parse(localStorage.getItem(LS_API) || "null"); if (S.api && !parseApi(btoa(JSON.stringify(S.api)))) S.api = null; } catch (e) { S.api = null; }
    S.r = hp.r || "home";
    try { history.replaceState(null, "", "#r=" + S.r); } catch (e) {}              // the private address never stays in the URL bar
  }
  function base() { return S.d === "dev" ? "/d/" : "https://gist.githubusercontent.com/" + S.d + "/raw/"; }
  function getJSON(name) {
    var ctl = new AbortController(), to = setTimeout(function () { ctl.abort(); }, 10000);
    return fetch(base() + name + "?t=" + Date.now(), { cache: "no-store", signal: ctl.signal }).then(function (r) {
      clearTimeout(to); if (!r.ok) { var e = new Error("HTTP " + r.status); e.status = r.status; throw e; } return r.json();
    }, function (e) { clearTimeout(to); throw e; });
  }
  function apiCall(method, path, body) {
    if (!S.api) return Promise.reject(new Error("no desk link"));
    return fetch(S.api.b + path, { method: method, cache: "no-store", headers: { "Authorization": "Bearer " + S.api.k, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { if (!r.ok) throw new Error(j.error || ("HTTP " + r.status)); return j; }); });
  }

  /* ---------------------------------------------------------------- router */
  function curRoute() { return parseRoute(S.r); }
  function nav(path) { S.pushed++; try { history.pushState(null, "", "#r=" + path); } catch (e) {} S.r = path; show(true); }
  function back() { if (S.pushed > 0) { S.pushed--; history.back(); } else nav("home"); }
  window.addEventListener("popstate", function () { S.r = hashParams(location.hash).r || "home"; show(true); });
  function show(reset) {
    var r = curRoute();
    ["home", "bots", "activity", "account", "coin", "audit"].forEach(function (t) { $(t).classList.toggle("on", t === r.name); });
    var tab = TABS.indexOf(r.name) >= 0 ? r.name : "home";
    document.querySelectorAll("#tabbar button").forEach(function (b) { b.classList.toggle("on", b.dataset.go === tab); });
    if (reset) window.scrollTo(0, 0);
    if (S.stopAudit) { S.stopAudit(); S.stopAudit = null; }
    if (r.name === "activity") markSeen();
    render(); fetchView();
  }

  /* ---------------------------------------------------------------- render */
  function modeIsPaper() { return !S.state || S.state.mode === "PAPER"; }
  function demoBanners() {
    var st = S.state, on = !!(st && st.demo), note = (st && st.demo_note) || "DEMO DATA · simulated PAPER ticks on fake DEMO coins, not market data";
    document.querySelectorAll(".demo").forEach(function (el) { el.hidden = !on; el.textContent = note; });
  }
  function chk(v, name) { return "<i class='" + (v === true ? "ok" : v === false ? "bad" : "na") + "' title='" + name + (v == null ? " n/a" : "") + "'>" + (v === true ? "✓" : v === false ? "✕" : "–") + "</i>"; }
  function fomoLink(url, cls) { var u = safeUrl(url); return u ? "<a class='fomo " + (cls || "") + "' href='" + esc(u) + "' target='_blank' rel='noopener'>Open on FOMO ↗</a>" : ""; }

  function actRow(a) {
    var col = BOT_COL[(a.bot || "").toLowerCase()] || "#64d2ff", v = a.value || "", cls = "val mu";
    if (/^\+/.test(v)) cls = "val up"; else if (/^-/.test(v)) cls = "val dn";
    var open = a.mint && MINT_RE.test(a.mint) ? (a.kind === "rejected" ? "audit/" : "coin/") + a.mint : "";
    return "<div class='item' " + (open ? "data-open='" + esc(open) + "' role='button'" : "") + ">" +
      "<span class='ico' style='color:" + col + "'>" + esc((a.bot || "?")[0]) + "</span>" +
      "<span class='it'><b>" + esc(a.title) + "</b><small>" + esc(a.sub) + "</small></span>" +
      "<span class='rt'><span class='" + cls + "'>" + esc(v) + "</span>" + (a.coin_url ? fomoLink(a.coin_url) : (/^DEMO-/.test(a.mint || "") ? "<span class='dtag'>DEMO coin</span>" : "")) + "</span></div>";
  }
  function filterActs(list) {
    var q = S.query.trim().toLowerCase(); if (!q) return list;
    return list.filter(function (a) { return (a.title + " " + a.sub + " " + (a.mint || "")).toLowerCase().indexOf(q) >= 0; });
  }
  function renderLists() {
    var rows = (S.act && S.act.rows) || null;
    if (!rows) { return; }
    var acts = filterActs(rows);
    $("homeAct").innerHTML = acts.length ? acts.slice(0, 5).map(actRow).join("") : "<div class='empty'>" + (S.query ? "No matches" : "Waiting for the first trade") + "</div>";
    $("actList").innerHTML = acts.length ? acts.map(actRow).join("") : "<div class='empty'>" + (S.query ? "No matches" : "Nothing yet tonight") + "</div>";
  }

  /* --- bot cards on Home */
  function ring(score) {
    var r = 22, c = 2 * Math.PI * r, v = Math.max(0, Math.min(100, score || 0)), col = score >= 70 ? "var(--green)" : "var(--orange)";
    return "<svg class='ring' viewBox='0 0 56 56'><circle cx='28' cy='28' r='" + r + "' fill='none' stroke='#2c2c2e' stroke-width='6'/><circle cx='28' cy='28' r='" + r + "' fill='none' stroke='" + col +
      "' stroke-width='6' stroke-linecap='round' stroke-dasharray='" + (c * v / 100).toFixed(1) + " " + c.toFixed(1) + "' transform='rotate(-90 28 28)'/><text x='28' y='33' text-anchor='middle' class='rtxt'>" + (score == null ? "–" : Math.round(score)) + "</text></svg>";
  }
  function botCard(b) {
    var x = b.x || {}, col = b.color || BOT_COL[b.id], head, body = "";
    var dot = "<i class='bdot' style='background:" + (b.ok ? col : "var(--t3)") + "'></i>";
    if (b.id === "scanner") {
      head = b.count + (b.count === 1 ? " pool" : " pools");
      body = "<div class='feed'>" + ((x.feed || []).slice(0, 3).map(function (f) {
        return f.verdict === "passed" ? "<div class='fl'><span>" + esc(f.symbol) + "</span><em style='color:var(--cyan)'>→ Analyst</em></div>"
          : "<div class='fl kill'><s>" + esc(f.symbol) + "</s><span>" + esc(f.reason) + "</span></div>";
      }).join("") || "<div class='fl kill'><span>No pools yet</span></div>") + "</div>";
    } else if (b.id === "analyst") {
      head = b.count + " taken apart";
      var ls = x.layers;
      body = "<div class='arow'>" + ring(x.score) + "<div class='strips'>" + (ls ? ls.map(function (p, i) { return "<i class='" + (p === true ? "g" : p === false ? "r" : "n") + "' title='" + (i + 1) + "'></i>"; }).join("") : "<span class='bsub'>No audit yet</span>") + "</div></div>" +
        "<div class='bsub'>" + (x.symbol ? esc(x.symbol) + (x.passed === false ? " · refused" : "") : "") + "</div>";
    } else if (b.id === "brain") {
      head = "Sizing";
      body = x.size_usd != null ? "<div class='bline2'>$" + Number(x.size_usd).toFixed(2) + " · " + (x.pct_of_cash == null ? "" : Math.round(x.pct_of_cash) + "% of cash") + "</div><div class='bsub'>" + esc(x.rule || (x.full_size_score + "+ = full size")) + "</div>" : "<div class='bsub'>Nothing sized yet</div><div class='bsub'>" + esc(x.full_size_score) + "+ = full size</div>";
    } else if (b.id === "executor") {
      head = b.count + (b.count === 1 ? " trade" : " trades");
      body = "<div class='bar " + (x.phase === "clicking" ? "busy" : "") + "'><span>" + esc(x.bar || "Waiting for an order") + "</span></div>";
    } else {
      head = b.line || "Guarding";
      var rl = (S.state && S.state.rules) || {};
      body = "<div><span class='pill r'>stop -" + esc(x.stop_pct != null ? x.stop_pct : rl.stop_pct) + "%</span><span class='pill g'>trail " + esc(x.trail_pct != null ? x.trail_pct : rl.trail_pct) + "%</span></div>";
    }
    return "<div class='bcard'><div class='bname'>" + dot + "<span style='color:" + col + "'>" + esc(b.name) + "</span></div><div class='bhead'>" + esc(head) + "</div>" + body + "</div>";
  }
  function renderBotsHome() {
    var bots = (S.state && S.state.bots) || [];
    $("botsCount").textContent = bots.filter(function (b) { return b.ok; }).length;
    $("carousel").innerHTML = bots.map(botCard).join("");
  }

  /* --- Bots tab */
  function decRow(id, d) {
    var sym = d.symbol || "", open = d.mint && MINT_RE.test(d.mint) ? ((id === "executor" || id === "risk") ? "coin/" : "audit/") + d.mint : "", txt;
    if (id === "scanner") txt = "<b>" + esc(sym) + "</b> " + esc(d.verdict) + (d.reason ? " · " + esc(d.reason) : "");
    else if (id === "analyst") txt = "<b>" + esc(sym) + "</b> " + (d.score != null ? "score " + Math.round(d.score) : "refused") + (d.reason ? " · " + esc(d.reason) : "");
    else if (id === "brain") txt = "<b>" + esc(sym) + "</b> " + (d.skipped ? "skipped" : "$" + Number(d.sizeUsd || 0).toFixed(2) + (d.pctOfCash != null ? " · " + Math.round(d.pctOfCash) + "% of cash" : "")) + (d.reason ? " · " + esc(d.reason) : "");
    else txt = "<b>" + (d.side === "buy" ? "Bought " : d.side === "sell" ? "Sold " : "") + esc(sym) + "</b>" + (d.usd != null ? " · $" + Number(d.usd).toFixed(2) : "") + " · " + esc(d.status) + (d.reason ? " · " + esc(d.reason) : "");
    return "<div class='drow' " + (open ? "data-open='" + esc(open) + "' role='button'" : "") + "><span class='dt'>" + (d.t ? hm(d.t) : "") + "</span><span class='dx'>" + txt + "</span>" + (d.coin_url ? fomoLink(d.coin_url, "sm") : "") + "</div>";
  }
  function renderBotsTab() {
    var bots = (S.state && S.state.bots) || [], npos = ((S.state && S.state.positions) || []).length;
    $("botList").innerHTML = bots.map(function (b) {
      var locked = b.id === "risk" && npos > 0, ds = S.cache.bots[b.id];
      var sw = "<button class='sw " + (b.ok && !b.paused ? "on" : "") + (locked ? " locked" : "") + "' data-pause='" + b.id + "' aria-label='" + esc(b.name) + (b.paused ? " paused" : " running") + "' " + (locked ? "aria-disabled='true'" : "") + "></button>";
      return "<div class='bfull'><div class='top'><i class='bdot' style='background:" + (b.ok ? b.color : "var(--red)") + "'></i><b style='color:" + b.color + "'>" + esc(b.name) + "</b>" + sw + "</div>" +
        "<div class='bline'><span class='bn'>" + b.count + "</span> " + esc({ scanner: "decided tonight", analyst: "taken apart", brain: "sized", executor: "trades", risk: npos ? "open" : "open positions" }[b.id]) + "</div>" +
        (locked ? "<div class='lockrow'>🔒 Risk can't be paused while a position is open</div>" : "") +
        "<div class='dec'>" + (ds ? (ds.length ? ds.slice(0, 20).map(function (d) { return decRow(b.id, d); }).join("") : "<div class='bsub'>No decisions yet</div>") : "<span class='sk' style='width:100%;height:44px'></span>") + "</div>" +
        "<button class='setlink' data-settings='" + b.id + "'>Settings ›</button></div>";
    }).join("") || "<div class='bfull'><span class='sk' style='width:100%;height:120px'></span></div>";
    $("botsNote").textContent = S.api ? "" : "Plan B: this app only reads the desk, so the pause switches are read-only. Pause from Telegram once it is connected.";
  }

  /* --- Home hero + live */
  function renderHero(st) {
    odoSet($("bal"), money(st.balance));
    var pct = st.today_pct, el = $("pct");
    el.textContent = pctText(pct); el.className = "pct " + (pct >= 0 ? "up" : "dn");
    var m = $("mult"); m.hidden = false; m.textContent = Number(st.multiplier).toFixed(2) + "×";
    $("paperBadge").hidden = st.mode !== "PAPER";
    var seen = +(localStorage.getItem(LS_SEEN) || 0), maxId = 0;
    ((S.act && S.act.rows) || []).forEach(function (a) { if (a.id > maxId) maxId = a.id; });
    $("bellDot").hidden = !(maxId > seen); S.maxId = maxId;
  }
  function markSeen() { try { localStorage.setItem(LS_SEEN, S.maxId || 0); } catch (e) {} $("bellDot").hidden = true; }
  function renderLive(st) {
    var ln = st.lane || {}, el = $("lane");
    el.textContent = ln.text || "Idle"; el.style.color = BOT_COL[ln.bot] || "var(--t2)";
    var lo = st.last_order;
    $("loText").textContent = lo ? lo.text : "No orders yet";
    $("loChecks").innerHTML = lo ? chk(lo.screen, "screen") + chk(lo.api, "api") + chk(lo.chain, "chain") : "";
  }
  function liveDot() {
    var d = $("ldot"), t = $("ltxt");
    if (!S.frameTs) { d.className = "ldot"; t.textContent = "Waiting for a frame"; return; }
    var live = nowS() - S.frameTs < liveThreshold(S.state);
    d.className = "ldot" + (live ? " live" : ""); t.textContent = live ? (S.state && S.state.demo ? "Live · Demo frame" : (S.state && S.state.frame_kind === "status" ? "Live · Desk status (PAPER)" : "Live · Bot's computer")) : "Last frame " + clock(S.frameTs);
  }
  function showFrame(fr) {
    if (!fr || !fr.b64 || fr.ts === S.frameTs) return;
    var a = $("imgA"), b = $("imgB"), cur = a.classList.contains("on") ? a : b, nxt = cur === a ? b : a;
    var src = "data:" + (fr.mime || "image/jpeg") + ";base64," + fr.b64;
    nxt.onload = function () { nxt.classList.add("on"); cur.classList.remove("on"); $("screenSk").style.display = "none"; $("fullImg").src = src; };   // double buffered: never flashes
    nxt.src = src; S.frameTs = fr.ts; liveDot();
  }

  /* --- chart */
  function drawChart(progress) {
    var st = S.state; if (!st) return;
    var c = S.chart && S.chart[S.range], pts = (c && c.points) || [];
    $("chartSk").style.display = S.chart ? "none" : "";
    $("chartEmpty").hidden = !S.chart || pts.length > 1 || ((S.act && S.act.rows) || []).length > 0;
    if (!c) return;
    var marks = (c.marks || []).map(function (m) { return markText(m, st.rules && st.rules.stop_pct); }).filter(Boolean);
    var t0 = c.start != null ? c.start : (pts.length ? pts[0][0] : c.end - 60);
    DeskChart.line($("chart"), { pts: pts, marks: marks, start: st.night_start, t0: t0, t1: c.end, progress: progress });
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
  window.addEventListener("resize", function () { if (curRoute().name === "home") drawChart(1); redrawCoin(); });

  /* --- Coin screen */
  function posOf(c) { return c && c.position && !c.position.closed_t ? c.position : null; }
  function redrawCoin() {
    var r = curRoute(); if (r.name !== "coin") return;
    var c = S.cache.coin[r.arg], cv = $("coinChart"); if (!c || !cv) return;
    var p = posOf(c), rl = (S.state && S.state.rules) || {};
    DeskChart.candles(cv, { candles: c.candles, stop: p && p.stop_price ? p.stop_price : null, stopLabel: p && p.stop_price ? "Exit · stop -" + (rl.stop_pct != null ? rl.stop_pct : "") + "%" : null });
  }
  function stat(label, val) { return "<div class='stat'><small>" + label + "</small><b>" + val + "</b></div>"; }
  function renderCoin() {
    var r = curRoute(); if (r.name !== "coin") return;
    var c = S.cache.coin[r.arg], body = $("coinBody");
    $("coinPaper").hidden = !(S.state && S.state.mode === "PAPER");
    if (!c) {
      $("coinTitle").textContent = "";
      body.innerHTML = S.missing["coin/" + r.arg] ? "<div class='empty'>No data for that coin yet</div>" : "<div class='sk' style='width:60%;height:34px'></div><div class='sk' style='width:100%;height:90px;margin-top:14px'></div><div class='sk' style='width:100%;height:240px;margin-top:14px'></div>";
      return;
    }
    var p = c.position, open = posOf(c), sym = c.symbol || r.arg.slice(0, 6);
    $("coinTitle").innerHTML = "<b>" + esc(c.name || sym) + "</b><small>" + esc(sym) + " · Solana" + (ageText(c.age_min) ? " · " + ageText(c.age_min) : "") + "</small>";
    var sh = c.shield, shieldChip = sh ? "<button class='shield " + (sh.passed === sh.total ? "ok" : sh.passed < sh.checked ? "bad" : "mid") + "' data-open='audit/" + esc(r.arg) + "'><svg viewBox='0 0 24 24'><path d='M12 3l7 3v5c0 5-3 8-7 10-4-2-7-5-7-10V6z'/></svg>" + sh.passed + "/" + sh.total + "</button>" : "";
    var chg = open ? open.pct : (p && p.pct != null ? p.pct : null);
    var since = chg == null ? "" : "<div class='since " + (chg >= 0 ? "up" : "dn") + "'>" + (chg >= 0 ? "▲" : "▼") + " " + Math.abs(chg).toFixed(2) + "% since entry</div>";
    var posCard = "";
    if (open) posCard = "<div class='card poscard'><div><small>Your position</small><b>$" + Number(open.size_usd).toFixed(2) + " in · Executor</b></div><div class='posv'><b>" + money(open.value_usd) + "</b><small class='" + (open.pct >= 0 ? "up" : "dn") + "'>" + pctText(open.pct) + "</small></div></div>";
    else if (p) posCard = "<div class='card poscard'><div><small>Closed position</small><b>$" + Number(p.size_usd).toFixed(2) + " in · " + esc(p.exit_reason || "closed") + "</b></div><div class='posv'><b class='" + (p.pnl_usd >= 0 ? "up" : "dn") + "'>" + signedMoney(p.pnl_usd) + "</b></div></div>";
    else posCard = "<div class='card poscard'><div><small>Your position</small><b>None</b></div></div>";
    var sellOk = !!open && modeIsPaper();
    body.innerHTML = "<div class='coinhead'>" + shieldChip + "</div>" +
      "<div class='bigp'><span id='coinPrice' class='odo big'></span></div>" + since +
      "<canvas id='coinChart' class='candles'></canvas>" +
      "<div class='stats'>" + stat("Market cap", fmtBig(c.mcap_usd)) + stat("Liquidity", fmtBig(c.liquidity_usd)) + stat("Holders", c.holders == null ? "—" : Number(c.holders).toLocaleString("en-US")) + "</div>" +
      posCard +
      "<div class='btnrow'>" + (safeUrl(c.coin_url) ? "<a class='btn blue' href='" + esc(safeUrl(c.coin_url)) + "' target='_blank' rel='noopener'>Open on FOMO</a>" : "<span class='btn off'>Demo coin · no FOMO page</span>") +
      "<button class='btn " + (sellOk ? "red" : "off") + "' id='sellBtn' " + (sellOk ? "" : "disabled") + ">Sell now</button></div>" +
      (open && !modeIsPaper() ? "<p class='note'>Sells from the app are PAPER only.</p>" : "");
    odoSet($("coinPrice"), fmtPrice(c.price));
    requestAnimationFrame(redrawCoin);
  }

  /* --- Audit screen */
  function renderAudit() {
    var r = curRoute(); if (r.name !== "audit") return;
    var a = S.cache.audit[r.arg], body = $("auditBody");
    if (S.stopAudit) { S.stopAudit(); S.stopAudit = null; }
    if (!a) {
      $("auditTitle").textContent = "";
      body.innerHTML = S.missing["audit/" + r.arg] ? "<div class='empty'>No audit for that coin yet</div>" : "<div class='sk' style='width:100%;height:300px'></div><div class='sk' style='width:100%;height:200px;margin-top:14px'></div>";
      return;
    }
    var sym = a.symbol || r.arg.slice(0, 6), sc = a.score, soc = a.social || {};
    $("auditTitle").innerHTML = "<b>Audit · " + esc(sym) + "</b><small>" + (sc && sc.score != null ? "Score " + Math.round(sc.score) + (sc.passed ? " · passed" : " · refused") : (sc && sc.reason ? esc(sc.reason) : "")) + "</small>";
    var rows = a.layers.map(function (L) {
      return "<div class='lrow'><i class='lic " + (L.pass === true ? "ok" : L.pass === false ? "bad" : "na") + "'>" + (L.pass === true ? "✓" : L.pass === false ? "✕" : "–") + "</i><span class='ln'>" + esc(L.name) + "</span><span class='lv " + (L.pass === false ? "dn" : L.pass == null ? "mu" : "") + "'>" + esc(L.value) + "</span></div>";
    }).join("");
    var social;
    if (soc.on && soc.pts != null) {
      social = "Social " + (soc.pts >= 0 ? "+" : "") + Math.round(soc.pts) + (soc.u15 != null ? " · " + soc.u15 + " accounts in 15m" : "") + (soc.smart != null ? " · " + soc.smart + " top traders hold" : "");
    } else social = "Social: off";
    body.innerHTML = "<canvas id='discs' class='discs'></canvas><div class='card lcard'>" + rows + "</div><div class='card social'>" + esc(social) + "</div>" +
      "<div class='btnrow'>" + (safeUrl(a.coin_url) ? "<a class='btn blue' href='" + esc(safeUrl(a.coin_url)) + "' target='_blank' rel='noopener'>Open on FOMO</a>" : "<span class='btn off'>Demo coin · no FOMO page</span>") +
      "<button class='btn gray' data-open='coin/" + esc(r.arg) + "'>Coin</button></div>";
    var cv = $("discs"); if (cv) requestAnimationFrame(function () { S.stopAudit = DeskChart.audit(cv, a.layers.map(function (L) { return { pass: L.pass }; }), sym.replace(/^DEMO/, ""), reduce); });
  }

  /* --- Account tab */
  var GROUPS = ["scanner", "analyst", "social", "brain", "executor", "risk", "desk"];
  var TIME_KEYS = /\.(night_start|lock_time|report_time)$/;
  function settingHint(k, set) {
    var ef = set.effective && set.effective[k];
    return ef && ef.note ? "<div class='shint'>" + esc(ef.note) + "</div>" : "";
  }
  function settingRow(k, v, set, canEdit) {
    var lab = labelOf(k), range = (set.ranges || {})[k], en = (set.enums || {})[k], priv = (set.private || []).indexOf(k) >= 0, dis = canEdit ? "" : " disabled";
    if (k === "desk.mode") return "";
    if (priv) return "<div class='srow'><div class='sl1'><span>" + esc(lab.text) + "</span><span class='mu'>" + (v ? "set" : "not set") + "</span></div></div>";
    if (typeof v === "boolean") return "<div class='srow'><div class='sl1'><span>" + esc(lab.text) + "</span><button class='sw " + (v ? "on" : "") + "' data-bool='" + esc(k) + "'" + dis + " aria-label='" + esc(lab.text) + "'></button></div></div>";
    if (en) return "<div class='srow'><div class='sl1'><span>" + esc(lab.text) + "</span><select class='nbox' data-enum='" + esc(k) + "'" + dis + ">" + en.map(function (o) { return "<option" + (o === v ? " selected" : "") + ">" + esc(o) + "</option>"; }).join("") + "</select></div></div>";
    if (TIME_KEYS.test(k)) return "<div class='srow'><div class='sl1'><span>" + esc(lab.text) + "</span><input class='nbox' type='time' value='" + esc(v) + "' data-time='" + esc(k) + "'" + dis + "></div></div>";
    if (typeof v === "number" && range) {
      var isInt = Number.isInteger(v) && Number.isInteger(range[0]) && Number.isInteger(range[1]);
      var step = niceStep(range[0], range[1], isInt);
      return "<div class='srow'><div class='sl1'><span>" + esc(lab.text) + "</span><span class='nwrap'><input class='nbox' type='number' inputmode='decimal' value='" + v + "' min='" + range[0] + "' max='" + range[1] + "' step='any' data-num='" + esc(k) + "'" + dis + "><em>" + esc(lab.unit) + "</em></span></div>" +
        "<input class='rng' type='range' min='" + range[0] + "' max='" + range[1] + "' step='" + step + "' value='" + v + "' data-rng='" + esc(k) + "'" + dis + " aria-label='" + esc(lab.text) + "'></div>" + settingHint(k, set);
    }
    return "<div class='srow'><div class='sl1'><span>" + esc(lab.text) + "</span><span class='mu'>" + esc(v) + "</span></div></div>" + settingHint(k, set);
  }
  function renderAccount() {
    var st = S.state, ac = S.cache.account || {}, set = S.cache.settings, el = $("acBody");
    if (!st) { el.innerHTML = "<div class='sk' style='width:100%;height:180px'></div>"; return; }
    var canEdit = !!S.api, paper = st.mode === "PAPER";
    var h = "<div class='card group'>" +
      "<div class='rowi'><span>Mode</span><div class='seg' id='modeSeg'><button class='" + (paper ? "on" : "") + "' data-mode='PAPER'>PAPER</button><button class='" + (!paper ? "on" : "") + "' data-mode='LIVE'>LIVE</button></div></div>" +
      "<div class='rowi'><span>PAPER start cash</span><span class='nwrap'><em>$</em><input class='nbox' type='number' inputmode='decimal' id='cashIn' value='" + (ac.paper_start_cash != null ? ac.paper_start_cash : "") + "' step='any' " + (canEdit ? "" : "disabled") + "></span></div>" +
      "<div class='rowi'><span>Last update</span><span class='num'>" + clock(st.ts) + "</span></div>" +
      "<div class='rowi'><span>Data</span><span>" + (st.demo ? "DEMO (simulated)" : "PAPER engine") + "</span></div></div>";
    var prof = safeUrl(ac.profile_url);
    h += "<div class='card group'>" +
      (prof ? "<a class='rowi lnk' href='" + esc(prof) + "' target='_blank' rel='noopener'><span>Your FOMO profile</span><span class='chev'>›</span></a>" : "<div class='rowi'><span>Your FOMO profile</span><span class='mu'>—</span></div>") +
      "<button class='rowi lnk' id='acInvite'><span>Invite a friend</span><span class='chev'>›</span></button></div>";
    h += "<div class='card group'>" +
      "<div class='rowi'><span>Pushes</span><span>" + (ac.push && ac.push.telegram ? "Telegram connected" : "Telegram: not connected") + "</span></div>" +
      "<button class='rowi lnk' id='testPush' disabled><span>Send test push</span><span class='mu'>" + (ac.push && ac.push.telegram ? "from the desk" : "needs Telegram") + "</span></button>" +
      "<button class='rowi lnk' disabled><span>Enable notifications</span><span class='mu'>Plan B: Telegram only</span></button>" +
      "<button class='rowi lnk' disabled><span>Watch in Grok Bot</span><span class='mu'>not linked yet</span></button></div>";
    h += "<div class='card group'><div class='rowi'><span>Copy picks</span><div class='seg sm off'><button class='on'>off</button><button disabled>24h</button><button disabled>12h</button><button disabled>6h</button></div></div>" +
      "<div class='rowi'><span>Time</span><input class='nbox' type='time' value='08:00' disabled></div></div><p class='note'>Copy picks is added by the chapter 3 prompt. It is off until then.</p>";
    h += "<h2 class='sec'>Settings</h2>" + (canEdit ? "" : "<p class='note'>Read-only in Plan B: the desk takes changes from Telegram once it is connected. Sliders and numbers show what the bots use now.</p>");
    if (set && set.settings) {
      h += GROUPS.map(function (g) {
        var keys = Object.keys(set.settings).filter(function (k) { return k.split(".")[0] === g; });
        if (!keys.length) return "";
        return "<details class='card sgroup' data-g='" + g + "'" + (S.openGroup === g ? " open" : "") + "><summary><b style='color:" + (BOT_COL[g] || "var(--tx)") + "'>" + g.charAt(0).toUpperCase() + g.slice(1) + "</b><span class='mu'>" + keys.length + "</span></summary>" +
          keys.map(function (k) { return settingRow(k, set.settings[k], set, canEdit); }).join("") + "</details>";
      }).join("");
    } else h += "<div class='sk' style='width:100%;height:160px'></div>";
    var ch = (set && set.changes) || [];
    if (ch.length) {
      h += "<h2 class='sec'>Recent changes</h2><div class='card group'>" + ch.map(function (c) {
        var name = (c.key || "").split(".").pop();
        return "<div class='rowi'><span>" + esc(name) + " " + esc(String(c.old)) + " → " + esc(String(c.new)) + "</span><span class='mu'>" + esc(c.who || "") + "</span></div>";
      }).join("") + "</div>";
    }
    h += "<div class='card group' style='margin-top:14px'>" +
      "<div class='rowi'><span>Desk link</span><span>" + (S.api ? "connected" : "Plan B · read only") + "</span></div>" +
      (S.api ? "<button class='rowi lnk' id='apiOff'><span class='red'>Remove desk link</span><span class='chev'>›</span></button>" : "") +
      "<button class='rowi lnk' id='acForget'><span class='red'>Disconnect this device</span><span class='chev'>›</span></button></div>";
    // keep open groups and scroll while the 15s refresh redraws
    var openG = {}; el.querySelectorAll("details[open]").forEach(function (d) { openG[d.dataset.g] = 1; });
    var focusKey = document.activeElement && document.activeElement.dataset ? (document.activeElement.dataset.num || document.activeElement.dataset.rng) : null;
    if (focusKey && el.contains(document.activeElement)) return;                      // never redraw under a finger
    el.innerHTML = h;
    el.querySelectorAll("details").forEach(function (d) { if (openG[d.dataset.g] || S.openGroup === d.dataset.g) d.open = true; });
  }

  /* --- sheets */
  function openSheet(html) { $("sheet").innerHTML = html; $("sheet").hidden = false; $("sheetBack").hidden = false; document.body.classList.add("sheeted"); requestAnimationFrame(function () { $("sheet").classList.add("shown"); }); }
  function closeSheet() { $("sheet").classList.remove("shown"); $("sheet").hidden = true; $("sheetBack").hidden = true; document.body.classList.remove("sheeted"); S.sell = null; }
  $("sheetBack").addEventListener("click", closeSheet);
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeSheet(); });

  function sellSheet(mint) {
    var c = S.cache.coin[mint], p = posOf(c), sym = (c && c.symbol) || mint.slice(0, 6);
    if (!p) return;
    S.sell = { mint: mint, pct: null };
    var h = "<div class='grab'></div><div class='sh-t'><b>Sell " + esc(sym) + "</b><span class='paper'>PAPER</span></div>" +
      "<p class='sh-s'>Paper sell. No real money moves. " + (S.api ? "Executor clicks it." : "") + "</p>" +
      "<div class='seg big' id='pctSeg'>" + PRESETS.map(function (n) { return "<button data-pct='" + n + "'>" + n + "%</button>"; }).join("") + "</div>" +
      "<div class='sh-est' id='sellEst'>Pick how much to sell</div>" +
      "<div class='sh-msg' id='sellMsg' hidden></div>" +
      "<button class='btn red wide' id='sellGo' disabled>Confirm sell</button><button class='btn gray wide' id='sellCancel'>Cancel</button>";
    openSheet(h);
  }
  function sellUpdate() {
    var s = S.sell; if (!s) return;
    var c = S.cache.coin[s.mint], p = posOf(c);
    document.querySelectorAll("#pctSeg button").forEach(function (b) { b.classList.toggle("on", +b.dataset.pct === s.pct); });
    $("sellGo").disabled = !s.pct || s.busy;
    $("sellEst").textContent = s.pct && p ? "About " + money(p.value_usd * s.pct / 100) + " of " + money(p.value_usd) + " · " + s.pct + "% of your " + (c.symbol || "") : "Pick how much to sell";
  }
  function sellConfirm() {
    var s = S.sell; if (!s || !s.pct) return;
    var c = S.cache.coin[s.mint], sym = (c && c.symbol) || "", msg = $("sellMsg");
    var say = function (t, bad, extra) { msg.hidden = false; msg.className = "sh-msg" + (bad ? " bad" : " ok"); msg.innerHTML = esc(t) + (extra || ""); };
    if (!modeIsPaper()) { say("Sells from the app are PAPER only. Nothing was sent.", true); return; }
    if (!S.api) {
      var cmd = "sell " + sym + " " + s.pct;
      say("Not sent. In Plan B this app only reads the desk, so it can't place the order. Send this to the desk on Telegram and Executor clicks it: ", true, "<code>" + esc(cmd) + "</code> <button class='setlink' id='copyCmd'>Copy</button>");
      $("sellGo").disabled = true;
      var cp = $("copyCmd"); if (cp) cp.onclick = function () { copyText(cmd).then(function () { cp.textContent = "Copied"; }); };
      return;
    }
    s.busy = true; sellUpdate(); say("Sending…", false);
    apiCall("POST", "/api/sell/" + encodeURIComponent(s.mint), { pct: s.pct, confirm: true }).then(function (j) {
      say("Queued · Executor clicks it" + (j && j.pct ? " (" + j.pct + "%)" : ""), false);
      setTimeout(function () { closeSheet(); poll(); }, 1200);
    }, function (e) { s.busy = false; sellUpdate(); say("Not sent: " + e.message, true); });
  }
  function gateRows(g) {
    if (!g) return "<div>The FOMO click lane stays off until the $2 test trade passes (STEP 15, test 9).</div>";
    var rows = [
      [g.paper_nights >= g.needed_nights, g.needed_nights + " full PAPER night in the desk (" + g.paper_nights + " so far)"],
      [!!g.step15_passed, "STEP 15 passed"],
      [!!g.clicks_enabled, "Real clicks switched on by you"],
      [false, "You type LIVE here"]
    ];
    return rows.map(function (r) { return "<div class='grow'><span class='" + (r[0] ? "up" : "dn") + "'>" + (r[0] ? "✓" : "✕") + "</span> " + esc(r[1]) + "</div>"; }).join("");
  }
  function liveSheet() {
    var ac = S.cache.account || {}, locked = ac.live_locked !== false;
    openSheet("<div class='grab'></div><div class='sh-t'><b>Switch to LIVE</b></div>" +
      "<p class='sh-s'>LIVE puts real money behind the click lane. Type LIVE to confirm.</p>" +
      (locked ? "<div class='sh-msg bad'>🔒 LIVE is locked. Still closed:" + gateRows(ac.live_gate) + "</div>" : "") +
      "<input id='liveIn' class='search' placeholder='Type LIVE' autocapitalize='characters' autocorrect='off' spellcheck='false'" + (locked ? " disabled" : "") + ">" +
      "<div class='sh-msg' id='liveMsg' hidden></div>" +
      "<button class='btn red wide' id='liveGo' disabled>Switch to LIVE</button><button class='btn gray wide' id='liveCancel'>Stay on PAPER</button>");
  }
  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(t).catch(function () {});
    return Promise.resolve();
  }
  function toast(t) { var el = $("toast"); el.textContent = t; clearTimeout(toast._t); toast._t = setTimeout(function () { el.textContent = ""; }, 3000); }

  /* ---------------------------------------------------------------- events */
  document.addEventListener("click", function (e) {
    var t = e.target;
    if (t.closest("a")) return;                                                       // links (Open on FOMO) just open
    var el;
    if ((el = t.closest("[data-go]"))) { if (el.dataset.go === curRoute().name) window.scrollTo({ top: 0, behavior: "smooth" }); nav(el.dataset.go); return; }
    if ((el = t.closest("[data-back]"))) { back(); return; }
    if ((el = t.closest("[data-open]"))) { nav(el.dataset.open); return; }
    if ((el = t.closest("[data-settings]"))) { S.openGroup = el.dataset.settings; nav("account"); setTimeout(function () { var d = document.querySelector("details[data-g='" + S.openGroup + "']"); if (d) { d.open = true; d.scrollIntoView({ block: "start" }); } }, 60); return; }
    if ((el = t.closest("[data-pause]"))) {
      var id = el.dataset.pause, b = ((S.state && S.state.bots) || []).filter(function (x) { return x.id === id; })[0];
      if (el.classList.contains("locked")) { toast("Risk can't be paused while a position is open."); return; }
      if (!S.api) { toast("Read-only in Plan B. Pause from Telegram once it is connected."); return; }
      apiCall("POST", "/api/bots/" + id + "/" + (b && b.paused ? "resume" : "pause")).then(function (j) { toast(j.message || "Done"); poll(); }, function (er) { toast(er.message); });
      return;
    }
    if (t.closest("#sellBtn")) { var r = curRoute(); sellSheet(r.arg); return; }
    if ((el = t.closest("#pctSeg button"))) { if (S.sell) { S.sell.pct = +el.dataset.pct; sellUpdate(); } return; }
    if (t.closest("#sellGo")) { sellConfirm(); return; }
    if (t.closest("#sellCancel") || t.closest("#liveCancel")) { closeSheet(); return; }
    if (t.closest("#liveGo")) {
      var lm = $("liveMsg"), lsay = function (x, bad) { lm.hidden = false; lm.className = "sh-msg " + (bad ? "bad" : "ok"); lm.textContent = x; };
      if (!S.api) { lsay("Not sent. In Plan B this app only reads the desk.", true); return; }
      apiCall("POST", "/api/mode", { mode: "LIVE", confirm: "LIVE" }).then(function () { lsay("Switched to LIVE", false); setTimeout(function () { closeSheet(); poll(); }, 900); }, function (er) { lsay("Not switched: " + er.message, true); });
      return;
    }
    if ((el = t.closest("#modeSeg button"))) { if (el.dataset.mode === "LIVE") liveSheet(); return; }
    if (t.closest("#acInvite")) {
      var u = S.cache.account && safeUrl(S.cache.account.signup_url); if (!u) { toast("No invite link yet"); return; }
      if (navigator.share) navigator.share({ url: u }).catch(function () {}); else copyText(u).then(function () { toast("Link copied"); });
      return;
    }
    if (t.closest("#acForget")) { try { localStorage.removeItem(LS_D); localStorage.removeItem(LS_LAST); localStorage.removeItem(LS_API); } catch (er) {} location.href = location.pathname; return; }
    if (t.closest("#apiOff")) { try { localStorage.removeItem(LS_API); } catch (er) {} S.api = null; renderAccount(); toast("Desk link removed"); return; }
    if (t.closest("#fullClose")) { $("full").hidden = true; return; }
  });
  document.addEventListener("input", function (e) {
    var t = e.target;
    if (t.id === "liveIn") { var ok = t.value === "LIVE" && (S.cache.account || {}).live_locked === false; $("liveGo").disabled = !ok; return; }
    if (t.id === "search") { S.query = t.value; renderLists(); renderSearch(); return; }
    var k = t.dataset && (t.dataset.rng || t.dataset.num);
    if (k) {
      var row = t.closest(".srow"), other = row.querySelector(t.dataset.rng ? "[data-num]" : "[data-rng]");
      if (other) other.value = t.value;
      clearTimeout(t._w); t._w = setTimeout(function () { saveSetting(k, parseFloat(t.value)); }, 500);
    }
  });
  document.addEventListener("change", function (e) {
    var t = e.target, d = t.dataset || {};
    if (d.enum) saveSetting(d.enum, t.value);
    else if (d.time) saveSetting(d.time, t.value);
    else if (t.id === "cashIn") saveSetting("desk.paper_start_cash", parseFloat(t.value));
  });
  document.addEventListener("click", function (e) {
    var b = e.target.closest("[data-bool]"); if (!b || b.disabled) return;
    saveSetting(b.dataset.bool, !b.classList.contains("on"));
  });
  function saveSetting(key, value) {
    if (!S.api) return;
    apiCall("POST", "/api/settings", { key: key, value: value }).then(function (j) { toast((j.results && j.results[key]) || "Saved"); poll(); }, function (er) { toast("Not saved: " + er.message); });
  }

  /* search: name, symbol or mint */
  function coinIndex() {
    var m = {}, add = function (mint, sym, name) { if (mint && MINT_RE.test(mint) && !m[mint]) m[mint] = { mint: mint, symbol: sym || mint.slice(0, 6), name: name || "" }; };
    ((S.state && S.state.positions) || []).forEach(function (p) { add(p.mint, p.symbol); });
    ((S.act && S.act.rows) || []).forEach(function (a) { add(a.mint, a.symbol); });
    return Object.keys(m).map(function (k) { return m[k]; });
  }
  function renderSearch() {
    var q = S.query.trim().toLowerCase(), box = $("searchRes");
    if (!q) { box.hidden = true; box.innerHTML = ""; return; }
    var hits = coinIndex().filter(function (c) { return (c.symbol + " " + c.name + " " + c.mint).toLowerCase().indexOf(q) >= 0; }).slice(0, 8);
    var rows = hits.map(function (c) { return "<div class='item' data-open='coin/" + esc(c.mint) + "' role='button'><span class='ico'>" + esc(c.symbol[0]) + "</span><span class='it'><b>" + esc(c.symbol) + "</b><small>" + esc(c.mint.slice(0, 6) + "…" + c.mint.slice(-4)) + "</small></span><span class='chev'>›</span></div>"; });
    if (!hits.length && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(S.query.trim())) rows.push("<div class='item' data-open='coin/" + esc(S.query.trim()) + "' role='button'><span class='ico'>#</span><span class='it'><b>Look up this mint</b><small>" + esc(S.query.trim().slice(0, 6)) + "…</small></span><span class='chev'>›</span></div>");
    if (!rows.length) rows.push("<div class='empty'>No match</div>");
    box.hidden = false; box.innerHTML = rows.join("");
  }
  $("searchBtn").addEventListener("click", function () {
    var s = $("search"); s.hidden = !s.hidden;
    if (!s.hidden) s.focus(); else { s.value = ""; S.query = ""; renderLists(); renderSearch(); }
  });
  $("bellBtn").addEventListener("click", function () { markSeen(); nav("activity"); });
  $("screen").addEventListener("click", function () { if (S.frameTs) { fullShow(); } });
  function fullShow() {
    var st = S.state || {}, u = safeUrl((st.lane && st.lane.coin_url) || (st.last_order && st.last_order.coin_url)), a = $("fullFomo");
    a.hidden = !u; if (u) a.href = u;
    $("fullNote").textContent = u ? "" : ((st.lane && st.lane.mint) || (st.last_order && st.last_order.mint) ? "Demo coin · no FOMO page" : "No coin on screen");
    $("full").hidden = false; zoom.reset();
  }
  /* pinch to zoom + drag on the full screen frame */
  var zoom = (function () {
    var z = { s: 1, x: 0, y: 0 }, p0 = null, img = null;
    function apply() { img = img || $("fullImg"); img.style.transform = "translate(" + z.x + "px," + z.y + "px) scale(" + z.s + ")"; }
    function dist(t) { return Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY); }
    var st = $("fstage");
    st.addEventListener("touchstart", function (e) { if (e.touches.length === 2) p0 = { d: dist(e.touches), s: z.s }; else if (e.touches.length === 1) p0 = { x: e.touches[0].clientX - z.x, y: e.touches[0].clientY - z.y, one: true }; }, { passive: true });
    st.addEventListener("touchmove", function (e) {
      if (!p0) return;
      if (e.touches.length === 2 && p0.d) { z.s = Math.max(1, Math.min(6, p0.s * dist(e.touches) / p0.d)); if (z.s === 1) { z.x = 0; z.y = 0; } apply(); e.preventDefault(); }
      else if (e.touches.length === 1 && p0.one && z.s > 1) { z.x = e.touches[0].clientX - p0.x; z.y = e.touches[0].clientY - p0.y; apply(); e.preventDefault(); }
    }, { passive: false });
    st.addEventListener("dblclick", function () { z.s = z.s > 1 ? 1 : 2.5; z.x = 0; z.y = 0; apply(); });
    return { reset: function () { z.s = 1; z.x = 0; z.y = 0; apply(); } };
  })();
  function connectPasted() {
    var d = parseD($("pasteIn").value); if (!d) { $("pasteIn").value = ""; $("pasteIn").placeholder = "That link doesn't look right"; return; }
    try { localStorage.setItem(LS_D, d); } catch (e) {} location.reload();
  }
  $("pasteBtn").addEventListener("click", connectPasted);

  /* ---------------------------------------------------------------- error row */
  function errTick() {
    var el = $("err"), stale = S.state && (nowS() - S.state.ts > STALE_S), bad = S.fails > 0 || stale;
    if (!bad) { el.hidden = true; return; }
    var n = Math.max(0, Math.ceil((S.nextAt - Date.now()) / 1000));
    el.hidden = false; el.textContent = "Desk offline · retrying in " + n + "s · last update " + (S.state ? clock(S.state.ts) : "never");
  }

  /* ---------------------------------------------------------------- data */
  function render() {
    var st = S.state, r = curRoute();
    demoBanners();
    if (st) {
      renderHero(st); renderLive(st); renderBotsHome();
      if (r.name === "home") drawChart(1);
      renderLists();
      if (r.name === "bots") renderBotsTab();
      if (r.name === "account") renderAccount();
    }
    if (r.name === "coin") renderCoin();
    if (r.name === "audit") renderAudit();
    if (st) $("foot").textContent = "Updated " + clock(st.ts) + " · refreshes every " + ((st.hosting && st.hosting.frame_every_s) || 15) + "s";
  }
  function fetchView() {
    var r = curRoute(), jobs = [];
    var keep = function (store, key, name, after) {
      jobs.push(getJSON(name).then(function (j) { store[key] = j; delete S.missing[name]; }, function (e) { if (e.status === 404) S.missing[name.replace("__", "/").replace(".json", "")] = 1; }).then(after));
    };
    if (r.name === "coin") keep(S.cache.coin, r.arg, "coin__" + r.arg + ".json", function () { renderCoin(); });
    if (r.name === "audit") keep(S.cache.audit, r.arg, "audit__" + r.arg + ".json", function () { renderAudit(); });
    if (r.name === "bots") BOT_IDS.forEach(function (id) { jobs.push(getJSON("bots__" + id + ".json").then(function (j) { S.cache.bots[id] = j.decisions || []; }, function () {})); });
    if (r.name === "bots") Promise.all(jobs).then(renderBotsTab);
    if (r.name === "account") {
      jobs.push(getJSON("account.json").then(function (j) { S.cache.account = j; }, function () {}));
      jobs.push(getJSON("settings.json").then(function (j) { S.cache.settings = j; }, function () {}));
      Promise.all(jobs).then(renderAccount);
    }
    return Promise.all(jobs);
  }
  function apply(st, animate) {
    document.body.classList.remove("loading");
    var prevLast = S.chart && S.chart[S.range] && S.chart[S.range].points.length ? S.chart[S.range].points.slice(-1)[0][0] : null;
    S.state = st;
    render();
    var c = S.chart && S.chart[S.range], last = c && c.points.length ? c.points.slice(-1)[0][0] : null;
    if (curRoute().name === "home" && animate && prevLast != null && last !== prevLast) animateChart();
  }
  var polling = false, timer = null;
  function poll() {
    if (polling || !S.d) return;
    polling = true; clearTimeout(timer);
    getJSON("state.json").then(function (st) {
      if (!st || st.schema !== 2) throw new Error("bad state");
      S.fails = 0; S.lastOk = Date.now();
      var had = !!S.state;
      var side = [
        getJSON("activity.json").then(function (j) { S.act = j; }, function () {}),
        getJSON("chart.json").then(function (j) { S.chart = j; }, function () {}),
        getJSON("frame.json").then(showFrame, function () {}),
        fetchView()
      ];
      return Promise.all(side).then(function () {
        apply(st, had);
        try { localStorage.setItem(LS_LAST, JSON.stringify({ state: st, act: S.act, chart: S.chart })); } catch (e) {}
        var r = curRoute(); if (r.name === "coin") renderCoin(); if (r.name === "audit" && !S.stopAudit) { /* the audit animation plays once per open */ }
      });
    }).catch(function () { S.fails++; }).then(function () {
      polling = false; S.nextAt = Date.now() + POLL_MS; errTick();
      timer = setTimeout(poll, POLL_MS);
    });
  }
  function skeletons() {
    $("carousel").innerHTML = [1, 2, 3].map(function () { return "<div class='bcard'><span class='sk' style='width:100%;height:112px'></span></div>"; }).join("");
    var row = "<div class='item'><span class='sk' style='width:36px;height:36px;border-radius:18px'></span><span class='it'><span class='sk' style='width:60%;height:14px'></span></span></div>";
    $("homeAct").innerHTML = row + row + row; $("actList").innerHTML = row + row + row + row + row;
  }

  /* ---------------------------------------------------------------- boot */
  initAddress();
  if (!S.d) { $("setup").hidden = false; }
  else {
    document.body.classList.add("loading"); skeletons(); show(false);
    try { var cached = JSON.parse(localStorage.getItem(LS_LAST) || "null"); if (cached && cached.state && cached.state.schema === 2) { S.act = cached.act; S.chart = cached.chart || null; S.state = cached.state; document.body.classList.remove("loading"); render(); } } catch (e) {}
    poll();
    setInterval(function () { liveDot(); errTick(); }, 1000);
    document.addEventListener("visibilitychange", function () { if (!document.hidden && Date.now() - S.lastOk > 5000) poll(); });
  }
  if ("serviceWorker" in navigator && location.protocol === "https:") window.addEventListener("load", function () { navigator.serviceWorker.register("sw.js").catch(function () {}); });
})();
