import { evaluate, evaluateLevels, alertKey, levelKey, formatAlert, formatLevelAlert, nyDate } from "./alerts.js";
import { getQuote } from "./finnhub.js";
import { sendToAll } from "./push.js";
import { appendIntraday } from "./history.js";

/** One watcher pass: fetch quotes, decide alerts, push them. */
export async function runCheck(env, store, { fetchFn = fetch, now = new Date() } = {}) {
  const watchlist = await store.getWatchlist();
  const today = nyDate(Math.floor(now.getTime() / 1000));
  const sent = await store.sentAlertKeys(watchlist.flatMap((r) => [
    alertKey(r.symbol, today), levelKey(r.symbol, today, "watch"), levelKey(r.symbol, today, "buy"),
  ]));

  const results = [];
  const readings = [];
  for (const rule of watchlist) {
    try {
      const quote = await getQuote(rule.symbol, env.FINNHUB_API_KEY, fetchFn);
      readings.push({ symbol: rule.symbol, t: quote.t, price: quote.c });
      const drop = evaluate(rule, quote, sent);
      const levels = evaluateLevels(rule, quote, sent);
      const toSend = [
        ...levels.map((a) => ({ keys: a.keys, message: formatLevelAlert(a), level: a.level })),
        ...(drop ? [{ keys: [drop.key], message: formatAlert(drop), level: "drop" }] : []),
      ];
      results.push({
        symbol: rule.symbol, price: quote.c, change: quote.pc ? ((quote.c - quote.pc) / quote.pc) * 100 : 0,
        alerted: toSend.length > 0, alerts: toSend.map((a) => a.level),
      });
      if (!toSend.length) continue;
      let subs = await store.getSubscriptions();
      const { privateJwk } = await store.getVapidKeys(env);
      for (const a of toSend) {
        const { gone } = await sendToAll(subs, a.message, { privateJwk, contact: env.VAPID_CONTACT }, fetchFn);
        if (gone.length) {
          await store.removeSubscriptions(gone);
          subs = subs.filter((s) => !gone.includes(s.endpoint));
        }
        for (const k of a.keys) await store.markAlertSent(k);
      }
    } catch (err) {
      console.warn(err.message);
      results.push({ symbol: rule.symbol, error: err.message });
    }
  }
  if (readings.length) {
    try {
      await store.setIntraday(today, appendIntraday(await store.getIntraday(today), readings));
    } catch (err) {
      console.warn("Could not record prices:", err.message);
    }
  }
  return results;
}
