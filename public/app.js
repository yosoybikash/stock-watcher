import { sparkline, detailChart } from "/chart.js";
import { recentChanges } from "/changes.js";

const $ = (id) => document.getElementById(id);
let token = localStorage.getItem("token") || "";
let watchlist = [];

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast.t);
  toast.t = setTimeout(() => el.classList.remove("show"), 3000);
}

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) { showLogin(); throw new Error("Please sign in"); }
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

function showLogin() {
  $("login").hidden = false;
  $("app").hidden = true;
}

async function showApp() {
  $("login").hidden = true;
  $("app").hidden = false;
  await Promise.all([loadQuotes(), updateNotifyUi()]);
}

// ---- Charts ----
let chartCache = new Map(); // "SYM|RANGE" -> { points, previousClose, source }
let openSymbol = null;
let openRange = "1D";
let lastQuotes = [];

async function getHistory(symbol, range) {
  const key = `${symbol}|${range}`;
  if (!chartCache.has(key)) {
    chartCache.set(key, api(`/api/history?symbol=${encodeURIComponent(symbol)}&range=${range}`));
  }
  try {
    return await chartCache.get(key);
  } catch (err) {
    chartCache = new Map([...chartCache].filter(([k]) => k !== key)); // allow retry
    throw err;
  }
}

async function fillSparkline(holder, q) {
  try {
    const h = await getHistory(q.symbol, "1D");
    holder.replaceChildren(sparkline(h.points, h.previousClose ?? q.previousClose));
  } catch { /* leave empty */ }
}

// The 1-day series, ending at the latest quote so it matches the price in the row.
function withLatest(points, q) {
  const pts = points.slice();
  const last = pts[pts.length - 1];
  if (last && typeof q.price === "number" && last[1] !== q.price && q.time && q.time > last[0]) pts.push([q.time, q.price]);
  return pts;
}

async function renderStats(detail, q) {
  const box = detail.querySelector(".stats");
  try {
    const h = await getHistory(q.symbol, "1D");
    const changes = recentChanges(withLatest(h.points, q), h.previousClose ?? q.previousClose);
    box.replaceChildren(...changes.map((c) => {
      const tile = document.createElement("div");
      tile.className = "stat";
      const label = document.createElement("span");
      label.className = "label";
      label.textContent = c.label;
      const value = document.createElement("strong");
      if (c.change === null) {
        value.textContent = "—";
      } else {
        const down = c.change < 0;
        value.className = down ? "down" : c.change > 0 ? "up" : "";
        value.textContent = `${down ? "−" : c.change > 0 ? "+" : ""}${Math.abs(c.change).toFixed(2)}%`;
      }
      tile.append(label, value);
      if (c.partial) {
        const note = document.createElement("span");
        note.className = "note";
        note.textContent = "since open";
        tile.append(note);
      }
      tile.title = c.from ? `From $${c.from.toFixed(2)}` : "";
      return tile;
    }));
  } catch {
    box.replaceChildren();
  }
}

async function renderDetail(detail, q) {
  const plot = detail.querySelector(".plot");
  const period = detail.querySelector(".period");
  const source = detail.querySelector(".source");
  detail.querySelectorAll(".ranges button").forEach((b) => b.classList.toggle("on", b.dataset.range === openRange));
  plot.classList.add("loading");
  try {
    const h = await getHistory(q.symbol, openRange);
    const isDay = openRange === "1D";
    const prev = isDay ? (h.previousClose ?? q.previousClose) : null;
    const pts = isDay ? withLatest(h.points, q) : h.points;
    const base = prev ?? pts[0][1];
    const refs = isDay && prev ? [
      { value: prev, label: "Prev close", kind: "prev" },
      { value: prev * (1 - q.dropPercent / 100), label: `Alert −${q.dropPercent}%`, kind: "alert" },
    ] : [];
    // Price levels, only when close enough to the chart that they don't flatten it.
    const lo = Math.min(...pts.map((p) => p[1])), hi = Math.max(...pts.map((p) => p[1]));
    const near = (v) => v >= lo - (hi - lo) * 1.5 && v <= hi + (hi - lo) * 1.5 && v >= lo * 0.9;
    if (q.watchBelow && near(q.watchBelow)) refs.push({ value: q.watchBelow, label: "📉 First", kind: "wall" });
    if (q.buyBelow && near(q.buyBelow)) refs.push({ value: q.buyBelow, label: "🚨 Invest", kind: "buy" });
    detailChart(plot, pts, { range: openRange, baseline: base, refs });
    const chg = ((pts[pts.length - 1][1] - base) / base) * 100;
    period.textContent = `${chg >= 0 ? "+" : ""}${chg.toFixed(2)}% ${isDay ? "today" : `over ${openRange}`}`;
    period.className = `period ${chg < 0 ? "down" : "up"}`;
    source.textContent = h.source === "recorded" ? "Prices recorded by this app every 5 minutes" : "";
  } catch (err) {
    plot.replaceChildren(Object.assign(document.createElement("div"), { className: "msg", textContent: err.message }));
    period.textContent = "";
  } finally {
    plot.classList.remove("loading");
  }
}

const DEFAULT_BUY_MESSAGE = "INVEST NOW!";

function buildLevelsForm(q) {
  const form = document.createElement("form");
  form.className = "levels";
  form.innerHTML = `
    <label>📊 Drop alert %<input name="dropPercent" type="number" min="0.1" max="50" step="0.1" required></label>
    <label>📉 First alert below $<input name="watchBelow" type="number" min="0.01" step="0.01" placeholder="e.g. 125"></label>
    <label>🚨 Second alert below $<input name="buyBelow" type="number" min="0.01" step="0.01" placeholder="e.g. 120"></label>
    <label>Second alert message<input name="buyMessage" maxlength="40" placeholder="${DEFAULT_BUY_MESSAGE}"></label>
    <div class="save"><span class="muted small">Empty price = off</span><button type="submit">Save alerts</button></div>`;
  form.dropPercent.value = q.dropPercent;
  form.watchBelow.value = q.watchBelow ?? "";
  form.buyBelow.value = q.buyBelow ?? "";
  form.buyMessage.value = q.buyMessage ?? "";
  form.onclick = (e) => e.stopPropagation();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = form.elements;
    const updated = {
      symbol: q.symbol,
      dropPercent: Number(f.dropPercent.value),
      watchBelow: f.watchBelow.value || undefined,
      buyBelow: f.buyBelow.value || undefined,
      buyMessage: f.buyMessage.value.trim() || undefined,
    };
    if (await saveWatchlist(watchlist.map((w) => (w.symbol === q.symbol ? updated : w)))) toast(`Alerts saved for ${q.symbol}`);
  };
  return form;
}

function buildDetail(q) {
  const detail = document.createElement("li");
  detail.className = "detail";
  const ranges = document.createElement("div");
  ranges.className = "ranges";
  for (const r of ["1D", "5D", "1M", "6M", "1Y"]) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = r;
    b.dataset.range = r;
    b.onclick = () => { openRange = r; renderDetail(detail, q); };
    ranges.append(b);
  }
  const period = document.createElement("span");
  period.className = "period";
  ranges.append(period);
  const plot = document.createElement("div");
  plot.className = "plot";
  const source = document.createElement("div");
  source.className = "source";
  const stats = document.createElement("div");
  stats.className = "stats";
  detail.append(buildLevelsForm(q), stats, ranges, plot, source);
  renderStats(detail, q);
  return detail;
}

function render(quotes) {
  lastQuotes = quotes;
  const list = $("list");
  list.innerHTML = "";
  for (const q of quotes) {
    const li = document.createElement("li");
    const hasPrice = typeof q.price === "number";
    const chg = hasPrice ? q.change : 0;
    const alerting = hasPrice && chg <= -q.dropPercent;
    const badges = [];
    if (hasPrice && q.buyBelow && q.price <= q.buyBelow) badges.push(["buy", `🚨 ${q.buyMessage || DEFAULT_BUY_MESSAGE}`]);
    else if (hasPrice && q.watchBelow && q.price <= q.watchBelow) badges.push(["wall", `📉 Below $${q.watchBelow}`]);
    if (alerting) badges.push(["", "ALERT"]);
    const sub = [`−${q.dropPercent}%`];
    if (q.watchBelow) sub.push(`📉 $${q.watchBelow}`);
    if (q.buyBelow) sub.push(`🚨 $${q.buyBelow}`);
    li.innerHTML = `
      <div><span class="sym"></span><span class="badges"></span><div class="sub">Alerts: ${sub.map((t) => `<span class="nw">${t}</span>`).join(" · ")}</div></div>
      <div class="sparkholder"></div>
      <div class="price">${hasPrice ? `$${q.price.toFixed(2)}<div class="chg ${chg < 0 ? "down" : "up"}">${chg >= 0 ? "+" : ""}${chg.toFixed(2)}%</div>` : `<span class="muted small">${q.error ? "No data" : "…"}</span>`}</div>
      <button class="icon" aria-label="Remove">✕</button>`;
    li.querySelector(".sym").textContent = q.symbol;
    li.querySelector(".badges").append(...badges.map(([kind, text]) =>
      Object.assign(document.createElement("span"), { className: `alerting ${kind}`.trim(), textContent: text })));
    li.querySelector("button.icon").onclick = (e) => {
      e.stopPropagation();
      saveWatchlist(watchlist.filter((w) => w.symbol !== q.symbol));
    };
    li.onclick = () => {
      openSymbol = openSymbol === q.symbol ? null : q.symbol;
      openRange = "1D";
      render(lastQuotes);
    };
    list.appendChild(li);
    if (hasPrice) fillSparkline(li.querySelector(".sparkholder"), q);
    if (openSymbol === q.symbol) {
      li.classList.add("open");
      const detail = buildDetail(q);
      list.appendChild(detail);
      renderDetail(detail, q);
    }
  }
}

async function loadQuotes() {
  try {
    watchlist = await api("/api/watchlist");
    render(watchlist);
    const { marketOpen, quotes } = await api("/api/quotes");
    const m = $("market");
    m.textContent = marketOpen ? "Market open" : "Market closed";
    m.classList.toggle("open", marketOpen);
    // New quotes: refresh the 1-day charts, keep longer ranges cached.
    chartCache = new Map([...chartCache].filter(([k]) => !k.endsWith("|1D")));
    render(quotes);
    const latest = Math.max(0, ...quotes.map((q) => q.time || 0));
    $("asof").textContent = latest
      ? `${marketOpen ? "Last trade" : "Closing price"} · ${new Date(latest * 1000).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`
      : "";
  } catch (err) { toast(err.message); }
}

async function saveWatchlist(list) {
  try {
    watchlist = await api("/api/watchlist", { method: "PUT", body: list });
    await loadQuotes();
    return true;
  } catch (err) { toast(err.message); return false; }
}

// ---- Push notifications ----
const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
const isStandalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;

function urlBase64ToUint8Array(base64) {
  const padded = (base64 + "=".repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

async function currentSubscription() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}

let notifyState = "off"; // on | off | blocked | unsupported

function setBell(state, label) {
  notifyState = state;
  const btn = $("notify-btn");
  btn.hidden = false;
  btn.className = `bell ${state}`;
  btn.setAttribute("aria-label", label);
  btn.title = label;
}

async function updateNotifyUi() {
  $("ios-hint").hidden = !(isIos && !isStandalone);
  if (!("PushManager" in window)) {
    setBell("unsupported", isIos ? "Alerts: add to Home Screen first" : "Alerts: not supported in this browser");
    return;
  }
  const sub = await currentSubscription();
  if (Notification.permission === "denied") setBell("blocked", "Alerts blocked in settings");
  else if (sub) setBell("on", "Alerts on for this device. Tap to turn off");
  else setBell("off", "Alerts off. Tap to turn on");
}

async function toggleNotifications() {
  if (notifyState === "unsupported" || notifyState === "blocked") {
    toast($("notify-btn").title);
    return;
  }
  try {
    const existing = await currentSubscription();
    if (existing) {
      await api("/api/unsubscribe", { method: "POST", body: { endpoint: existing.endpoint } });
      await existing.unsubscribe();
      toast("Alerts turned off on this device");
    } else {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("Notification permission not granted");
      const { vapidPublicKey } = await fetch("/api/config").then((r) => r.json());
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) });
      await api("/api/subscribe", { method: "POST", body: sub.toJSON() });
      toast("Alerts turned on");
    }
  } catch (err) { toast(err.message); }
  await updateNotifyUi();
}

// ---- Wire up ----
$("login-form").onsubmit = async (e) => {
  e.preventDefault();
  token = $("token").value.trim();
  localStorage.setItem("token", token);
  try { await api("/api/watchlist"); await showApp(); } catch (err) { toast(err.message); }
};
$("add-form").onsubmit = (e) => {
  e.preventDefault();
  const symbol = $("add-symbol").value.trim().toUpperCase();
  const dropPercent = Number($("add-drop").value);
  $("add-symbol").value = "";
  saveWatchlist([...watchlist.filter((w) => w.symbol !== symbol), { symbol, dropPercent }]);
};
$("notify-btn").onclick = toggleNotifications;
$("refresh-btn").onclick = loadQuotes;
$("test-btn").onclick = async () => {
  try {
    const { delivered } = await api("/api/test-alert", { method: "POST" });
    toast(delivered ? `Test sent to ${delivered} device(s)` : "No devices have alerts turned on yet");
  } catch (err) { toast(err.message); }
};

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js");
if (token) showApp(); else showLogin();
// Don't redraw while you're typing in a form, or it would wipe what you typed.
const editing = () => document.activeElement?.matches?.("input, textarea, select");
setInterval(() => { if (!document.hidden && token && !editing()) loadQuotes(); }, 60_000);

function greet() {
  const h = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23" }).format(new Date()));
  const part = h < 5 ? "Good evening" : h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
  $("greeting").textContent = `${part} · ${new Date().toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" })}`;
}
greet();
setInterval(greet, 10 * 60_000);
