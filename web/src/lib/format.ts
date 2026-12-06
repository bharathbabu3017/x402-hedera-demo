import { site } from "../data/site.ts";
import type { Reputation } from "./api.ts";

/** 100_000_000 tinybar = 1 HBAR. Display only — never arithmetic. */
export const formatHbar = (tinybar: number | string): string => {
  const n = typeof tinybar === "string" ? Number(tinybar) : tinybar;
  return `${(n / 1e8).toFixed(4).replace(/\.?0+$/, "")} ℏ`;
};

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
