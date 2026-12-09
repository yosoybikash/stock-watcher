// Pure alert logic: no network, no storage. Easy to unit test.

const NY_TZ = "America/New_York";

/** Percent change from previous close, e.g. -3.2 for a 3.2% drop. */
export function percentChange(current, previousClose) {
  if (!previousClose) return 0;
  return ((current - previousClose) / previousClose) * 100;
}

/** Date (YYYY-MM-DD) in New York for a Unix timestamp in seconds. */
export function nyDate(unixSeconds) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: NY_TZ, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date(unixSeconds * 1000));
}

/**
 * True during regular US market hours (Mon–Fri, 9:30–16:00 New York time).
 * Holidays are not tracked here; on a holiday the quote doesn't change and
 * the per-trading-day dedupe in evaluate() stops repeat alerts.
 */
export function isMarketOpen(date = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: NY_TZ, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(date).map((p) => [p.type, p.value]),
  );
  if (parts.weekday === "Sat" || parts.weekday === "Sun") return false;
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  return minutes >= 9 * 60 + 30 && minutes < 16 * 60;
}

/**
 * Decide whether a quote should trigger an alert.
 * @param {{symbol:string, dropPercent:number}} rule
 * @param {{c:number, pc:number, t:number}} quote  Finnhub quote (c=current, pc=previous close, t=unix secs)
 * @param {Set<string>|string[]} alreadyAlerted  keys of alerts already sent
 * @returns {null | {key:string, symbol:string, price:number, previousClose:number, change:number, tradingDay:string}}
 */
export function evaluate(rule, quote, alreadyAlerted) {
  if (!quote || !quote.c || !quote.pc || !quote.t) return null;
  const change = percentChange(quote.c, quote.pc);
  if (change > -Math.abs(rule.dropPercent)) return null;
  const tradingDay = nyDate(quote.t);
  const key = alertKey(rule.symbol, tradingDay);
  const sent = alreadyAlerted instanceof Set ? alreadyAlerted : new Set(alreadyAlerted);
  if (sent.has(key)) return null;
  return { key, symbol: rule.symbol, price: quote.c, previousClose: quote.pc, change, tradingDay };
}

export function alertKey(symbol, tradingDay) {
  return `alerted:${tradingDay}:${symbol}`;
}

export function formatAlert(a) {
  return {
    title: `${a.symbol} is down ${Math.abs(a.change).toFixed(1)}%`,
    body: `$${a.price.toFixed(2)}, down from $${a.previousClose.toFixed(2)} at yesterday's close.`,
    tag: a.key,
    url: "/",
  };
}

export const DEFAULT_BUY_MESSAGE = "INVEST NOW!";

export function levelKey(symbol, tradingDay, level) {
  return `alerted:${tradingDay}:${symbol}:${level}`;
}

/**
 * Price-level alerts. `watchBelow` is the first wall (e.g. $125); `buyBelow` is the
 * deeper level (e.g. $120) with its own message (default "INVEST NOW!").
 * Each level alerts at most once per trading day. If one check finds the price
 * already under both, only the deeper alert is sent and both are marked sent.
 * @returns {Array<{key:string, keys:string[], level:"watch"|"buy", symbol:string, price:number, previousClose:number, change:number, threshold:number, message?:string, tradingDay:string}>}
 */
export function evaluateLevels(rule, quote, alreadyAlerted) {
  if (!quote || !quote.c || !quote.t) return [];
  const sent = alreadyAlerted instanceof Set ? alreadyAlerted : new Set(alreadyAlerted);
  const tradingDay = nyDate(quote.t);
  const base = { symbol: rule.symbol, price: quote.c, previousClose: quote.pc, change: percentChange(quote.c, quote.pc), tradingDay };
  const watchKey = levelKey(rule.symbol, tradingDay, "watch");
  const buyKey = levelKey(rule.symbol, tradingDay, "buy");
  if (rule.buyBelow && quote.c <= rule.buyBelow && !sent.has(buyKey)) {
    const keys = rule.watchBelow ? [buyKey, watchKey] : [buyKey];
    return [{ ...base, key: buyKey, keys, level: "buy", threshold: rule.buyBelow, message: rule.buyMessage || DEFAULT_BUY_MESSAGE }];
  }
  if (rule.watchBelow && quote.c <= rule.watchBelow && !sent.has(watchKey)) {
    return [{ ...base, key: watchKey, keys: [watchKey], level: "watch", threshold: rule.watchBelow }];
  }
  return [];
}

const money = (n) => `$${n.toFixed(2)}`;
const short = (n) => (Number.isInteger(n) ? `$${n}` : money(n));
const todayNote = (a) => (a.previousClose ? ` (${a.change >= 0 ? "+" : "−"}${Math.abs(a.change).toFixed(1)}% today)` : "");

export function formatLevelAlert(a) {
  if (a.level === "buy") {
    return {
      title: `🚨 ${a.symbol} under ${short(a.threshold)}: ${a.message}`,
      body: `Now ${money(a.price)}, below your ${short(a.threshold)} level${todayNote(a)}.`,
      tag: a.key,
      url: "/",
    };
  }
  return {
    title: `📉 ${a.symbol} broke below ${short(a.threshold)}`,
    body: `Now ${money(a.price)}. First wall breached${todayNote(a)}.`,
    tag: a.key,
    url: "/",
  };
}

function optionalPrice(value, label, symbol) {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  if (!(n > 0 && n < 1e6)) throw new Error(`${label} for ${symbol} must be a price above $0`);
  return Math.round(n * 100) / 100;
}

/** Normalise a user-supplied watchlist. Throws on bad input. */
export function parseWatchlist(input) {
  if (!Array.isArray(input) || input.length === 0) throw new Error("Watchlist must be a non-empty list");
  if (input.length > 50) throw new Error("Watchlist is limited to 50 stocks");
  const seen = new Set();
  return input.map((item) => {
    const symbol = String(item.symbol || "").trim().toUpperCase();
    const dropPercent = Number(item.dropPercent);
    if (!/^[A-Z][A-Z0-9.\-]{0,9}$/.test(symbol)) throw new Error(`Invalid symbol: ${item.symbol}`);
    if (!(dropPercent > 0 && dropPercent <= 50)) throw new Error(`Drop % for ${symbol} must be between 0 and 50`);
    if (seen.has(symbol)) throw new Error(`Duplicate symbol: ${symbol}`);
    seen.add(symbol);
    const watchBelow = optionalPrice(item.watchBelow, "First alert price", symbol);
    const buyBelow = optionalPrice(item.buyBelow, "Invest price", symbol);
    if (watchBelow && buyBelow && buyBelow >= watchBelow) {
      throw new Error(`For ${symbol}, the invest price must be below the first alert price`);
    }
    const out = { symbol, dropPercent };
    if (watchBelow) out.watchBelow = watchBelow;
    if (buyBelow) {
      out.buyBelow = buyBelow;
      const msg = String(item.buyMessage || "").trim().slice(0, 40);
      if (msg && msg !== DEFAULT_BUY_MESSAGE) out.buyMessage = msg;
    }
    return out;
  });
}
