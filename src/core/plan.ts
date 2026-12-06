/**
 * The pure half of the buying agent: turning a plan into concrete request
 * bodies. Kept out of the script so the chaining and coercion rules — the
 * parts most likely to be quietly wrong — are testable.
 */

export interface PlanStep {
    slug: string;
    reason: string;
    input: Array<{ name: string; value: string }>;
    usesOutputOf: number | null;
    outputIntoField: string | null;
}

import { addTo, HBAR_ASSET, type AssetTotals } from "./assets.js";

export interface PricedListing {
    slug: string;
    /** In the smallest unit of `priceAsset`. */
    priceTinybar: number;
    /** Absent on listings from gateways that predate token pricing: HBAR. */
    priceAsset?: string;
    inputSchema: Record<string, { type: string; required: boolean; description: string }>;
}

/** Pulls the most useful text out of an arbitrary agent result, for chaining. */
export const extractText = (result: unknown): string => {
    if (typeof result === "string") return result;
    if (result && typeof result === "object") {
        const record = result as Record<string, unknown>;
        for (const key of ["summary", "digest", "text", "content", "rationale"]) {
            const value = record[key];
            if (typeof value === "string") return value;
        }
    }
    return JSON.stringify(result);
};

export const projectedCost = (
    steps: PlanStep[],
    bySlug: Map<string, PricedListing>,
): number => steps.reduce((sum, step) => sum + (bySlug.get(step.slug)?.priceTinybar ?? 0), 0);

/** Projected spend per asset — HBAR and USDC are budgeted separately, never summed. */
export const projectedTotals = (
    steps: PlanStep[],
    bySlug: Map<string, PricedListing>,
): AssetTotals =>
    steps.reduce<AssetTotals>((totals, step) => {
        const listing = bySlug.get(step.slug);
        return listing ? addTo(totals, listing.priceAsset ?? HBAR_ASSET, listing.priceTinybar) : totals;
    }, {});

/** Assets whose projected spend exceeds their budget. An asset with no budget allows nothing. */
export const overBudget = (projected: AssetTotals, budgets: AssetTotals): string[] =>
    Object.entries(projected)
        .filter(([asset, amount]) => amount > (budgets[asset] ?? 0))
        .map(([asset]) => asset);

export const unknownSlugs = (steps: PlanStep[], bySlug: Map<string, PricedListing>): string[] =>
    steps.filter((step) => !bySlug.has(step.slug)).map((step) => step.slug);

export class PlanError extends Error {}

/**
 * Builds one step's request body: name/value pairs, then any chained output
 * from an earlier step, then coercion for fields the listing declares numeric
 * (plan values always arrive as strings).
 */
export const buildInput = (
    step: PlanStep,
    listing: PricedListing,
    previousOutputs: unknown[],
): Record<string, unknown> => {
    const input: Record<string, unknown> = {};
    for (const { name, value } of step.input) input[name] = value;

    if (step.usesOutputOf !== null && step.outputIntoField) {
        const source = previousOutputs[step.usesOutputOf];
        if (source === undefined) {
            throw new PlanError(
                `Step referenced the output of step ${step.usesOutputOf + 1}, which produced nothing`,
            );
        }
        input[step.outputIntoField] = extractText(source);
    }

    for (const [field, spec] of Object.entries(listing.inputSchema)) {
        if (spec.type === "number" && typeof input[field] === "string") {
            const coerced = Number(input[field]);
            if (!Number.isNaN(coerced)) input[field] = coerced;
        }
    }

    return input;
};

/** The fields of an x402 payment requirement the buyer checks before signing. */
export interface ChallengeTerms {
    amount: string;
    asset: string;
    payTo: string;
}

export interface ExpectedTerms {
    slug: string;
    priceAmount: number;
    priceAsset: string;
    payToAccount: string;
}

/**
 * The budget guard checks the registry's price before any payment. This checks
 * what the 402 challenge is actually asking us to sign — so a gateway that
 * quotes one price and demands another, or redirects payment to someone else,
 * is refused before a signature exists. Returns a reason, or null if it's fine.
 */
export const challengeProblem = (
    terms: ChallengeTerms,
    expected: ExpectedTerms,
): string | null => {
    if (terms.asset !== expected.priceAsset) {
        return `${expected.slug}: challenge asks for asset ${terms.asset}, listing is priced in ${expected.priceAsset}`;
    }
    let amount: bigint;
    try {
        amount = BigInt(terms.amount);
    } catch {
        return `${expected.slug}: challenge amount '${terms.amount}' is not a whole number`;
    }
    if (amount > BigInt(expected.priceAmount)) {
        return `${expected.slug}: challenge asks for ${terms.amount}, listing price is ${expected.priceAmount}`;
    }
    if (terms.payTo !== expected.payToAccount) {
        return `${expected.slug}: challenge pays ${terms.payTo}, listing pays ${expected.payToAccount}`;
    }
    return null;
};

export interface TrackRecord {
    source: "hcs" | "local";
    attempts: number;
    delivered: number;
    successRate: number | null;
    avgLatencyMs: number | null;
}

/** One line the planner reads to weigh reliability against price. */
export const describeTrackRecord = (rep: TrackRecord | undefined): string => {
    if (!rep || rep.attempts === 0 || rep.successRate === null) return "no track record yet";
    const pct = Math.round(rep.successRate * 100);
    const latency = rep.avgLatencyMs === null ? "" : `, avg ${(rep.avgLatencyMs / 1000).toFixed(1)}s`;
    const where = rep.source === "hcs" ? " (on-ledger HCS receipts)" : "";
    return `delivered ${rep.delivered}/${rep.attempts} paid hires (${pct}%)${latency}${where}`;
};
