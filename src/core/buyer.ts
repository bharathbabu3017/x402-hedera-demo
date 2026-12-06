// The buying agent's engine, shared by the CLI (`npm run hire`) and the chat
// service. Emits events as it goes so both surfaces can show the plan, the cost
// and each settled payment as they happen — rather than only at the end.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod/v4";
import { wrapFetchWithPayment } from "@x402/fetch";
import { createClientHederaSigner, PrivateKey } from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/client";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { hashscanTx } from "./hashscan.js";
import {
    buildInput,
    challengeProblem,
    describeTrackRecord,
    overBudget,
    PlanError,
    projectedTotals,
    unknownSlugs,
    type ExpectedTerms,
    type PricedListing,
    type TrackRecord,
} from "./plan.js";
import { addTo, formatAmount, HBAR_ASSET, USDC_TESTNET, type AssetTotals } from "./assets.js";

// Choosing agents is a routing decision over a short catalogue — the kind of
// task Haiku is built for, at ~1/40th of Opus's price. Override with CLAUDE_MODEL.
export const PLANNER_MODEL = process.env["CLAUDE_MODEL"] || "claude-haiku-5-5";

/**
 * `input` is name/value pairs rather than a map: structured outputs reject any
 * object whose `additionalProperties` isn't false, which rules out z.record().
 */
export const PlanSchema = z.object({
    reasoning: z.string().describe("One or two sentences on the overall approach."),
    steps: z
        .array(
            z.object({
                slug: z.string().describe("The slug of the agent to hire."),
                reason: z
                    .string()
                    .describe(
                        "Why this agent over the alternatives. If two agents overlap, say why this price/quality tradeoff is right.",
                    ),
                input: z.array(z.object({ name: z.string(), value: z.string() })),
                usesOutputOf: z
                    .number()
                    .nullable()
                    .describe("Zero-based index of an earlier step whose output feeds this one, else null."),
                outputIntoField: z
                    .string()
                    .nullable()
                    .describe("Which input field receives that earlier output, else null."),
            }),
        )
        .describe("Ordered steps. Use multiple steps when one agent's output should feed another."),
});

export type Plan = z.infer<typeof PlanSchema>;

export interface Listing extends PricedListing {
    name: string;
    description: string;
    tags: string[];
    payToAccount: string;
    /** Absent from gateways that predate reputation. */
    reputation?: TrackRecord;
}

export interface BuyerConfig {
    gatewayUrl: string;
    accountId: string;
    privateKey: string;
    network: string;
    maxSpendTinybar: number;
    /** USDC ceiling per run, in micro-USDC. 0 means USDC-priced agents are never hired. */
    maxSpendUsdc?: number;
}

/** Per-asset spending ceilings for one run. */
export const budgetsFor = (config: BuyerConfig): AssetTotals => ({
    [HBAR_ASSET]: config.maxSpendTinybar,
    [USDC_TESTNET]: config.maxSpendUsdc ?? 0,
});

/** The protocol exchange behind one hire, surfaced so the UI can show it. */
export interface Exchange {
    /** The decoded `payment-required` challenge the gateway answered 402 with. */
    challenge?: unknown;
}

export type BuyerEvent =
    | { type: "listings"; listings: Listing[] }
    | { type: "thinking" }
    | {
          type: "plan";
          plan: Plan;
          /** HBAR only — kept for older clients. `projected`/`budget` cover every asset. */
          projectedTinybar: number;
          budgetTinybar: number;
          projected: AssetTotals;
          budget: AssetTotals;
      }
    | {
          type: "refused";
          projectedTinybar: number;
          budgetTinybar: number;
          projected: AssetTotals;
          budget: AssetTotals;
          /** Which assets the plan would overspend. */
          overAssets: string[];
          skipped: string[];
      }
    | {
          type: "step-start";
          index: number;
          slug: string;
          name: string;
          priceTinybar: number;
          priceAsset: string;
      }
    | { type: "step-402"; index: number; slug: string; challenge: unknown }
    | {
          type: "step-paid";
          index: number;
          slug: string;
          priceTinybar: number;
          priceAsset: string;
          payTo: string;
          txId: string;
          txUrl: string;
          settlement: unknown;
      }
    | { type: "step-result"; index: number; slug: string; result: unknown }
    | { type: "step-failed"; index: number; slug: string; message: string; charged: false }
    | { type: "done"; spentTinybar: number; spent: AssetTotals; result: unknown }
    | { type: "error"; message: string };

export class MissingPlannerCredentials extends Error {
    constructor() {
        super(
            "The buying agent needs Claude credentials to choose who to hire. Set ANTHROPIC_API_KEY, or run `ant auth login`.",
        );
    }
}

export const fetchListings = async (gatewayUrl: string): Promise<Listing[]> => {
    // A refused connection throws rather than returning a status.
    const res = await fetch(`${gatewayUrl}/registry`);
    if (!res.ok) throw new Error(`Marketplace returned HTTP ${res.status}`);
    return ((await res.json()) as { listings: Listing[] }).listings;
};

/** Balance of one HTS token, in its smallest unit; null if not associated or unreachable. */
export const getTokenBalance = async (
    mirrorNodeUrl: string,
    accountId: string,
    tokenId: string,
): Promise<number | null> => {
    try {
        const res = await fetch(
            `${mirrorNodeUrl.replace(/\/$/, "")}/api/v1/accounts/${accountId}/tokens?token.id=${tokenId}`,
            { signal: AbortSignal.timeout(8_000) },
        );
        if (!res.ok) return null;
        const body = (await res.json()) as { tokens: Array<{ balance: number }> };
        return body.tokens[0]?.balance ?? null;
    } catch {
        return null;
    }
};

export const getBalanceTinybar = async (
    mirrorNodeUrl: string,
    accountId: string,
): Promise<number | null> => {
    try {
        const res = await fetch(`${mirrorNodeUrl.replace(/\/$/, "")}/api/v1/accounts/${accountId}`, {
            signal: AbortSignal.timeout(8_000),
        });
        if (!res.ok) return null;
        return ((await res.json()) as { balance: { balance: number } }).balance.balance;
    } catch {
        return null;
    }
};

const describeCatalogue = (listings: Listing[]): string =>
    listings
        .map((l) => {
            const fields = Object.entries(l.inputSchema)
                .map(([name, spec]) => `${name} (${spec.type}${spec.required ? ", required" : ""}): ${spec.description}`)
                .join("; ");
            return [
                `- slug: ${l.slug}`,
                `  name: ${l.name}`,
                `  price: ${formatAmount(l.priceTinybar, l.priceAsset ?? HBAR_ASSET)} per call`,
                `  does: ${l.description}`,
                `  inputs: ${fields || "none"}`,
                `  reliability: ${describeTrackRecord(l.reputation)}`,
            ].join("\n");
        })
        .join("\n");

export const planTask = async (task: string, listings: Listing[]): Promise<Plan> => {
    const client = new Anthropic();
    try {
        const res = await client.messages.parse({
            model: PLANNER_MODEL,
            max_tokens: 16000,
            // Choosing between overlapping agents on price and capability is the
            // whole job, so it gets high effort (Haiku defaults to medium).
            output_config: { effort: "high", format: zodOutputFormat(PlanSchema) },
            messages: [
                {
                    role: "user",
                    content: `You are a buying agent with a budget. Choose which agents from this marketplace to hire to complete the task, and in what order.

Marketplace:
${describeCatalogue(listings)}

Task: ${task}

Rules:
- Only use slugs that appear above.
- Hire the fewest agents that genuinely complete the task; every hire costs real money.
- When two agents overlap in capability, pick on price unless the task needs the more thorough one, and justify the choice.
- Weigh reliability too: a failed hire costs nothing but wastes the step. Prefer an agent with a strong delivery record over a cheaper one that often fails, and say so in your reason. Treat "no track record yet" as neutral, not bad.
- If one agent's output should feed another, order the steps and set usesOutputOf and outputIntoField.
- Fill every required input field. For a field fed by an earlier step, put a placeholder in the value and set outputIntoField to that field's name.`,
                },
            ],
        });
        if (!res.parsed_output) throw new Error("Claude returned no usable plan");
        return res.parsed_output;
    } catch (err) {
        const message = (err as Error).message;
        if (err instanceof Anthropic.AuthenticationError || /api.?key|credential/i.test(message)) {
            throw new MissingPlannerCredentials();
        }
        throw err;
    }
};

/**
 * Runs a task end to end. The model produces a plan; this generator executes
 * the payments. Claude never gets a payment tool, so the budget cap below is
 * enforced in code rather than being a suggestion the model might ignore.
 */
export async function* runTask(
    task: string,
    config: BuyerConfig,
    injectedPlan?: Plan,
): AsyncGenerator<BuyerEvent> {
    let listings: Listing[];
    try {
        listings = await fetchListings(config.gatewayUrl);
    } catch (err) {
        yield { type: "error", message: `Can't reach the marketplace: ${(err as Error).message}` };
        return;
    }

    if (listings.length === 0) {
        yield { type: "error", message: "The marketplace has no agents listed yet." };
        return;
    }
    yield { type: "listings", listings };

    let plan: Plan;
    if (injectedPlan) {
        plan = injectedPlan;
    } else {
        yield { type: "thinking" };
        try {
            plan = await planTask(task, listings);
        } catch (err) {
            yield { type: "error", message: (err as Error).message };
            return;
        }
    }

    const bySlug = new Map<string, Listing>(listings.map((l) => [l.slug, l]));

    const invented = unknownSlugs(plan.steps, bySlug);
    if (invented.length > 0) {
        yield { type: "error", message: `Picked agents that aren't listed: ${invented.join(", ")}` };
        return;
    }

    const projected = projectedTotals(plan.steps, bySlug);
    const budget = budgetsFor(config);
    const totals = {
        projectedTinybar: projected[HBAR_ASSET] ?? 0,
        budgetTinybar: config.maxSpendTinybar,
        projected,
        budget,
    };
    yield { type: "plan", plan, ...totals };

    // The budget guard runs before the first payment, not between them — per
    // asset, so a USDC budget can't be spent by an HBAR-priced plan or vice versa.
    const overAssets = overBudget(projected, budget);
    if (overAssets.length > 0) {
        yield {
            type: "refused",
            ...totals,
            overAssets,
            skipped: plan.steps.map((s) => bySlug.get(s.slug)?.name ?? s.slug),
        };
        return;
    }

    const signer = createClientHederaSigner(
        config.accountId,
        PrivateKey.fromStringECDSA(config.privateKey),
        { network: config.network },
    );
    const x402 = new x402Client().register("hedera:*", new ExactHederaScheme(signer));

    // Set per step, read by the hook below: what this hire should cost and who
    // it should pay, according to the listing the plan was priced from.
    let expected: ExpectedTerms | undefined;
    x402.onBeforePaymentCreation(async ({ selectedRequirements }) => {
        if (!expected) return { abort: true, reason: "No listing to check the payment against" };
        const problem = challengeProblem(selectedRequirements, expected);
        return problem ? { abort: true, reason: problem } : undefined;
    });

    // `wrapFetchWithPayment` handles 402 → sign → retry internally, so the
    // challenge never surfaces to the caller. Passing it a recording fetch lets
    // us watch the exchange go past and show it — which is most of what makes
    // the protocol legible to someone watching a demo.
    let exchange: Exchange = {};
    const recordingFetch: typeof fetch = async (input, init) => {
        const res = await fetch(input, init);

        if (res.status === 402) {
            const header = res.headers.get("payment-required");
            if (header) {
                try {
                    exchange.challenge = decodePaymentRequiredHeader(header);
                } catch {
                    /* ignore */
                }
            }
        }
        return res;
    };

    const pay = wrapFetchWithPayment(recordingFetch, x402);
    const httpClient = new x402HTTPClient(x402);

    const outputs: unknown[] = [];
    let spent: AssetTotals = {};

    for (const [index, step] of plan.steps.entries()) {
        const listing = bySlug.get(step.slug)!;
        const priceAsset = listing.priceAsset ?? HBAR_ASSET;
        yield {
            type: "step-start",
            index,
            slug: step.slug,
            name: listing.name,
            priceTinybar: listing.priceTinybar,
            priceAsset,
        };

        let input: Record<string, unknown>;
        try {
            input = buildInput(step, listing, outputs);
        } catch (err) {
            const message = err instanceof PlanError ? err.message : (err as Error).message;
            yield { type: "step-failed", index, slug: step.slug, message, charged: false };
            break;
        }

        exchange = {};
        expected = {
            slug: listing.slug,
            priceAmount: listing.priceTinybar,
            priceAsset,
            payToAccount: listing.payToAccount,
        };
        let res: Response;
        try {
            res = await pay(`${config.gatewayUrl}/a/${step.slug}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(input),
            });
        } catch (err) {
            yield { type: "step-failed", index, slug: step.slug, message: (err as Error).message, charged: false };
            break;
        }

        if (exchange.challenge) {
            yield { type: "step-402", index, slug: step.slug, challenge: exchange.challenge };
        }

        if (!res.ok) {
            const detail = (await res.json().catch(() => ({}))) as { error?: string };
            yield {
                type: "step-failed",
                index,
                slug: step.slug,
                message: detail.error ?? `HTTP ${res.status}`,
                charged: false,
            };
            break;
        }

        const body = (await res.json()) as { result: unknown };
        outputs.push(body.result);

        let settlement;
        try {
            settlement = httpClient.getPaymentSettleResponse((n) => res.headers.get(n));
        } catch {
            settlement = undefined;
        }

        if (settlement?.success && settlement.transaction) {
            spent = addTo(spent, priceAsset, listing.priceTinybar);
            yield {
                type: "step-paid",
                index,
                slug: step.slug,
                priceTinybar: listing.priceTinybar,
                priceAsset,
                payTo: listing.payToAccount,
                txId: settlement.transaction,
                txUrl: hashscanTx(settlement.transaction),
                settlement,
            };
        }

        yield { type: "step-result", index, slug: step.slug, result: body.result };
    }

    yield { type: "done", spentTinybar: spent[HBAR_ASSET] ?? 0, spent, result: outputs.at(-1) ?? null };
}
