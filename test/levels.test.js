import { describe, it, expect } from "vitest";
import { evaluateLevels, formatLevelAlert, parseWatchlist, levelKey } from "../src/alerts.js";

// 2026-11-20 15:00 UTC = 10:00 New York (Friday)
const T = Date.UTC(2026, 10, 20, 15, 0) / 1000;
const rule = { symbol: "NVDA", dropPercent: 3, watchBelow: 125, buyBelow: 120 };
const W = levelKey("NVDA", "2026-11-20", "watch");
const B = levelKey("NVDA", "2026-11-20", "buy");

describe("evaluateLevels", () => {
  it("does nothing above the first wall", () => {
    expect(evaluateLevels(rule, { c: 126, pc: 128, t: T }, [])).toEqual([]);
  });
  it("sends the first-wall alert at or below the first price", () => {
    const [a] = evaluateLevels(rule, { c: 125, pc: 128, t: T }, []);
    expect(a).toMatchObject({ level: "watch", threshold: 125, keys: [W] });
  });
  it("then sends the invest alert at the deeper price, once", () => {
    expect(evaluateLevels(rule, { c: 123, pc: 128, t: T }, [W])).toEqual([]);
    const [a] = evaluateLevels(rule, { c: 119.5, pc: 128, t: T }, [W]);
    expect(a).toMatchObject({ level: "buy", threshold: 120, message: "INVEST NOW!" });
    expect(evaluateLevels(rule, { c: 118, pc: 128, t: T }, [W, B])).toEqual([]);
  });
  it("sends only the invest alert when the price gaps below both", () => {
    const out = evaluateLevels(rule, { c: 110, pc: 128, t: T }, []);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ level: "buy", keys: [B, W] });
  });
  it("works with only one level set", () => {
    expect(evaluateLevels({ symbol: "NVDA", dropPercent: 3, buyBelow: 100 }, { c: 99, pc: 101, t: T }, [])[0].level).toBe("buy");
    expect(evaluateLevels({ symbol: "NVDA", dropPercent: 3 }, { c: 1, pc: 101, t: T }, [])).toEqual([]);
  });
  it("uses a custom invest message", () => {
    const [a] = evaluateLevels({ ...rule, buyMessage: "Buy the dip" }, { c: 119, pc: 128, t: T }, []);
    expect(formatLevelAlert(a).title).toBe("🚨 NVDA under $120: Buy the dip");
  });
});

describe("formatLevelAlert", () => {
  it("words the two levels differently", () => {
    const [w] = evaluateLevels(rule, { c: 124.3, pc: 128, t: T }, []);
    expect(formatLevelAlert(w)).toMatchObject({ title: "📉 NVDA broke below $125", body: "Now $124.30. First wall breached (−2.9% today)." });
    const [b] = evaluateLevels(rule, { c: 119.5, pc: 128, t: T }, [W]);
    expect(formatLevelAlert(b).title).toBe("🚨 NVDA under $120: INVEST NOW!");
    expect(formatLevelAlert(b).body).toBe("Now $119.50, below your $120 level (−6.6% today).");
  });
});

describe("parseWatchlist with price levels", () => {
  it("keeps valid levels and drops empty ones", () => {
    expect(parseWatchlist([{ symbol: "nvda", dropPercent: 3, watchBelow: "125", buyBelow: 120, buyMessage: " Go! " }]))
      .toEqual([{ symbol: "NVDA", dropPercent: 3, watchBelow: 125, buyBelow: 120, buyMessage: "Go!" }]);
    expect(parseWatchlist([{ symbol: "AAPL", dropPercent: 3, watchBelow: "", buyBelow: null }]))
      .toEqual([{ symbol: "AAPL", dropPercent: 3 }]);
  });
  it("rejects an invest price that isn't below the first price", () => {
    expect(() => parseWatchlist([{ symbol: "NVDA", dropPercent: 3, watchBelow: 120, buyBelow: 125 }])).toThrow(/below/);
    expect(() => parseWatchlist([{ symbol: "NVDA", dropPercent: 3, watchBelow: -5 }])).toThrow(/price/);
  });
});
