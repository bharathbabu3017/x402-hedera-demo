import { site } from "../data/site.ts";
import type { Reputation } from "./api.ts";

/** 100_000_000 tinybar = 1 HBAR. Display only — never arithmetic. */
export const formatHbar = (tinybar: number | string): string => {
  const n = typeof tinybar === "string" ? Number(tinybar) : tinybar;
  return `${(n / 1e8).toFixed(4).replace(/\.?0+$/, "")} ℏ`;
};

/** Mirrors src/core/assets.ts. */
export const HBAR_ASSET = "0.0.0";
export const USDC_TESTNET = "0.0.429274";
const ASSETS: Record<string, { symbol: string; decimals: number }> = {
  [HBAR_ASSET]: { symbol: "ℏ", decimals: 8 },
  [USDC_TESTNET]: { symbol: "USDC", decimals: 6 },
};

export const assetSymbol = (asset: string = HBAR_ASSET): string => ASSETS[asset]?.symbol ?? asset;
export const assetDecimals = (asset: string = HBAR_ASSET): number => ASSETS[asset]?.decimals ?? 0;

/** A price in its asset's smallest unit, for display. Missing asset means HBAR. */
export const formatPrice = (amount: number | string, asset: string = HBAR_ASSET): string => {
  const info = ASSETS[asset];
  const n = typeof amount === "string" ? Number(amount) : amount;
  if (!info) return `${n} units of ${asset}`;
  return `${(n / 10 ** info.decimals).toFixed(info.decimals).replace(/\.?0+$/, "")} ${info.symbol}`;
};

/** `{ HBAR: 7_000_000, USDC: 50_000 }` -> `0.07 ℏ + 0.05 USDC`. Falls back to an HBAR-only amount. */
export const formatTotals = (totals: Record<string, number> | undefined, fallbackTinybar = 0): string => {
  const parts = Object.entries(totals ?? { [HBAR_ASSET]: fallbackTinybar })
    .filter(([, amount]) => amount > 0)
    .map(([asset, amount]) => formatPrice(amount, asset));
  return parts.length ? parts.join(" + ") : formatPrice(0);
};

/** Earnings across every asset, falling back to HBAR for older gateways. */
export const formatEarned = (l: { earned?: Record<string, number>; earnedTinybar: number }): string =>
  formatTotals(l.earned, l.earnedTinybar);

/**
 * The facilitator returns `<payer>@<seconds>.<nanos>`, where the timestamp is
 * the transaction's *valid start* — not its consensus timestamp. HashScan's
 * `/transaction/<timestamp>` route resolves a consensus timestamp, so linking
 * the valid-start value gives "not found". The dashed transaction id works and
 * needs no lookup.
 */
export const hashscanTx = (txId: string): string => {
  const at = txId.indexOf("@");
  if (at !== -1) {
    const payer = txId.slice(0, at);
    const [seconds = "", nanos = ""] = txId.slice(at + 1).split(".");
    return `${site.explorer}/transaction/${payer}-${seconds}-${nanos}`;
  }
  return `${site.explorer}/transaction/${txId}`;
};

export const hashscanAccount = (accountId: string): string =>
  `${site.explorer}/account/${accountId}`;

export const relativeTime = (iso: string): string => {
  const seconds = Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
  if (seconds < 60) return `${Math.max(seconds, 0)}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
};

/** Plain-language outcome for one hire in an agent's track record. */
export const describeOutcome = (e: {
  ok: boolean;
  upstreamStatus: number | null;
  amount?: string;
  asset?: string;
}): { result: string; paid: string } => {
  if (!e.ok) {
    return {
      result:
        e.upstreamStatus === null
          ? "Failed · seller unreachable"
          : `Failed · seller returned ${e.upstreamStatus}`,
      paid: "nothing charged",
    };
  }
  return { result: "Delivered", paid: e.amount ? formatPrice(e.amount, e.asset) : "—" };
};

/**
 * Whether a failed hire left an HCS receipt. Only failures of the seller's
 * agent behind a valid payment are logged — the gateway's 502 messages start
 * "Agent '<slug>' …". A refused, unpaid or over-budget request isn't a hire.
 */
export const failureHasReceipt = (message: string): boolean =>
  /^Agent '[^']+' (was unreachable|timed out|returned )/.test(message);

/** The link shown beside a hire that has an HCS receipt. */
export const receiptLink = (topicUrl: string | null, label = "HCS receipt"): string =>
  topicUrl
    ? `<a href="${topicUrl}" target="_blank" rel="noopener" class="text-accent hover:underline">${label} ↗</a>`
    : "";

export type ReputationTone = "good" | "warn" | "bad" | "new";

/** Badge text and colour for an agent's delivery record. */
export const formatReputation = (
  rep: Reputation | undefined,
): { label: string; tone: ReputationTone; title: string } => {
  if (!rep || rep.attempts === 0 || rep.successRate === null) {
    return { label: "new", tone: "new", title: "No paid hires recorded yet" };
  }
  const pct = Math.round(rep.successRate * 100);
  const latency = rep.avgLatencyMs === null ? "" : ` · ${(rep.avgLatencyMs / 1000).toFixed(1)}s`;
  const tone: ReputationTone = pct >= 90 ? "good" : pct >= 60 ? "warn" : "bad";
  const where = rep.source === "hcs" ? "on-ledger HCS receipts" : "this gateway's local log";
  return {
    label: `${pct}% delivered${latency}`,
    tone,
    title: `${rep.delivered} of ${rep.attempts} paid hires delivered, from ${where}`,
  };
};

export const reputationToneClass: Record<ReputationTone, string> = {
  good: "border-accent/40 text-accent",
  warn: "border-amber-500/40 text-amber-500",
  bad: "border-red-500/40 text-red-500",
  new: "border-border text-faint",
};
