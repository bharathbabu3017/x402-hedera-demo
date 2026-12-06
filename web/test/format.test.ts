import { describe, it, expect } from "vitest";
import { describeOutcome, failureHasReceipt, formatEarned, formatHbar, receiptLink, formatPrice, formatReputation, formatTotals, hashscanTx, hashscanAccount, relativeTime } from "../src/lib/format.js";

describe("formatHbar", () => {
  it("converts listing prices", () => {
    expect(formatHbar(1_000_000)).toBe("0.01 ℏ");
    expect(formatHbar("2000000")).toBe("0.02 ℏ");
    expect(formatHbar(5_000_000)).toBe("0.05 ℏ");
  });

  it("converts whole HBAR", () => {
    expect(formatHbar(100_000_000)).toBe("1 ℏ");
  });

  it("shows zero earnings", () => {
    expect(formatHbar(0)).toBe("0 ℏ");
  });
});

describe("hashscanTx", () => {
  // The timestamp inside a transaction id is the *valid start*, not the
  // consensus timestamp, so linking it to /transaction/<timestamp> 404s.
  // Link the dashed transaction id instead.
  it("links the dashed transaction id", () => {
    expect(hashscanTx("0.0.7162784@1785548782.002379713")).toBe(
      "https://hashscan.io/testnet/transaction/0.0.7162784-1785548782-002379713",
    );
  });

  it("never emits a bare valid-start timestamp when a payer prefix is present", () => {
    expect(hashscanTx("0.0.7162784@1785548782.002379713")).not.toContain(
      "transaction/1785548782",
    );
  });

  it("passes a bare consensus timestamp through", () => {
    expect(hashscanTx("1785548789.683396104")).toBe(
      "https://hashscan.io/testnet/transaction/1785548789.683396104",
    );
  });
});

describe("hashscanAccount", () => {
  it("builds an account explorer url", () => {
    expect(hashscanAccount("0.0.9864248")).toBe(
      "https://hashscan.io/testnet/account/0.0.9864248",
    );
  });
});

describe("relativeTime", () => {
  it("describes recent timestamps", () => {
    const secondsAgo = new Date(Date.now() - 30_000).toISOString();
    expect(relativeTime(secondsAgo)).toMatch(/^\d+s ago$/);

    const hoursAgo = new Date(Date.now() - 3 * 3_600_000).toISOString();
    expect(relativeTime(hoursAgo)).toBe("3h ago");
  });

  it("never shows a negative age for a row written a moment ago", () => {
    const slightlyFuture = new Date(Date.now() + 500).toISOString();
    expect(relativeTime(slightlyFuture)).toBe("0s ago");
  });
});

describe("formatReputation", () => {
  it("labels an agent with no record as new", () => {
    expect(formatReputation(undefined).tone).toBe("new");
    expect(
      formatReputation({ source: "hcs", attempts: 0, delivered: 0, successRate: null, avgLatencyMs: null }).label,
    ).toBe("new");
  });

  it("grades by delivery rate and names the source", () => {
    const good = formatReputation({ source: "hcs", attempts: 10, delivered: 10, successRate: 1, avgLatencyMs: 800 });
    expect(good).toMatchObject({ label: "100% delivered · 0.8s", tone: "good" });
    expect(good.title).toMatch(/HCS/);
    expect(
      formatReputation({ source: "local", attempts: 4, delivered: 3, successRate: 0.75, avgLatencyMs: null }),
    ).toMatchObject({ label: "75% delivered", tone: "warn" });
    expect(
      formatReputation({ source: "local", attempts: 4, delivered: 1, successRate: 0.25, avgLatencyMs: null }).tone,
    ).toBe("bad");
  });
});

describe("asset formatting", () => {
  it("formats HBAR and USDC prices", () => {
    expect(formatPrice(5_000_000)).toBe("0.05 ℏ");
    expect(formatPrice(20_000, "0.0.429274")).toBe("0.02 USDC");
  });

  it("sums per asset and falls back for older gateways", () => {
    expect(formatTotals({ "0.0.0": 7_000_000, "0.0.429274": 50_000 })).toBe("0.07 ℏ + 0.05 USDC");
    expect(formatTotals(undefined, 2_000_000)).toBe("0.02 ℏ");
    expect(formatEarned({ earnedTinybar: 0, earned: {} })).toBe("0 ℏ");
  });
});

describe("describeOutcome", () => {
  it("names delivered hires with what was paid", () => {
    expect(describeOutcome({ ok: true, upstreamStatus: 200, amount: "20000", asset: "0.0.429274" })).toEqual({
      result: "Delivered",
      paid: "0.02 USDC",
    });
    expect(describeOutcome({ ok: true, upstreamStatus: 200 }).paid).toBe("—");
  });

  it("explains failures and that nothing was charged", () => {
    expect(describeOutcome({ ok: false, upstreamStatus: null, amount: "0" })).toEqual({
      result: "Failed · seller unreachable",
      paid: "nothing charged",
    });
    expect(describeOutcome({ ok: false, upstreamStatus: 500 }).result).toBe("Failed · seller returned 500");
  });
});

describe("failureHasReceipt", () => {
  it("is true only when the seller's agent failed behind a valid payment", () => {
    expect(failureHasReceipt("Agent 'crypto-price' was unreachable")).toBe(true);
    expect(failureHasReceipt("Agent 'crypto-price' timed out")).toBe(true);
    expect(failureHasReceipt("Agent 'sentiment' returned 500")).toBe(true);
    expect(failureHasReceipt("Agent 'sentiment' returned a non-JSON body")).toBe(true);
    expect(failureHasReceipt("HTTP 402")).toBe(false);
    expect(failureHasReceipt("Payment creation aborted: crypto-price: challenge asks for 9")).toBe(false);
    expect(failureHasReceipt("Unknown agent: nope")).toBe(false);
  });
});

describe("receiptLink", () => {
  it("links the topic, or renders nothing without one", () => {
    expect(receiptLink("https://hashscan.io/testnet/topic/0.0.5/messages")).toContain('href="https://hashscan.io/testnet/topic/0.0.5/messages"');
    expect(receiptLink(null)).toBe("");
  });
});
