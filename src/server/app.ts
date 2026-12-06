import { Hono } from "hono";
import { cors } from "hono/cors";
import { paymentMiddleware } from "@x402/hono";
import { x402ResourceServer } from "@x402/core/server";
import type { RoutesConfig } from "@x402/core/server";
import type { Network } from "@x402/core/types";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import type { ServerConfig } from "../core/config.js";
import type { MarketplaceStore } from "../core/store.js";
import {
    draftToListing,
    newOwnerToken,
    priceFor,
    slugFromPath,
    slugify,
    validateDraft,
    type ListingDraft,
} from "../core/listing.js";
import { accountExists, canReceiveToken } from "../core/mirror.js";
import { ASSETS, HBAR_ASSET, isToken } from "../core/assets.js";
import { buildFacilitator } from "../core/facilitator.js";
import { hashscanAccount, hashscanTopic, hashscanTx } from "../core/hashscan.js";
import { hireHandler, preValidateHire, recordSettlement } from "./hire.js";
import { ReputationService } from "../core/reputation.js";
import type { PublishReceipt } from "../core/receipts.js";
import type { PublicListing } from "../core/listing.js";

/**
 * Loads the facilitator's supported payment kinds, retrying a few times before
 * giving up. Never throws: a marketplace that can't take payments right now
 * should still let people browse and list agents.
 */
const warmUpFacilitator = async (
    x402: x402ResourceServer,
    facilitatorUrl: string,
    attempts = 4,
): Promise<void> => {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        try {
            await x402.initialize();
            return;
        } catch (err) {
            const last = attempt === attempts;
            console.warn(
                `facilitator ${facilitatorUrl} unreachable (attempt ${attempt}/${attempts})${last ? "" : " — retrying"}: ${(err as Error).message}`,
            );
            if (last) {
                console.warn(
                    "  paid hires will fail until it recovers; the registry and web UI keep working.",
                );
                return;
            }
            await new Promise((resolve) => setTimeout(resolve, attempt * 1_000));
        }
    }
};

export interface AppDeps {
    store: MarketplaceStore;
    config: ServerConfig;
    /** Injected so tests can run without touching the network. */
    verifyAccount?: (accountId: string) => Promise<boolean>;
    /** Can this payee receive this HTS token? Injected for the same reason. */
    verifyTokenReceiver?: (accountId: string, tokenId: string) => Promise<boolean>;
    /** Off in unit tests, which assert routing and validation, not settlement. */
    enablePayments?: boolean;
    /** Defaults to one reading `config.receiptTopicId`, or local stats without it. */
    reputation?: ReputationService;
    /** Publishes a receipt per hire to HCS. Absent means no publishing. */
    publishReceipt?: PublishReceipt;
}

export const createApp = ({
    store,
    config,
    verifyAccount,
    verifyTokenReceiver,
    enablePayments = true,
    reputation = new ReputationService({
        store,
        mirrorNodeUrl: config.mirrorNodeUrl,
        topicId: config.receiptTopicId,
    }),
    publishReceipt,
}: AppDeps): Hono => {
    const app = new Hono();

    const withReputation = async (listings: PublicListing[]) => {
        const reps = await reputation.forSlugs(listings.map((l) => l.slug));
        return listings.map((l) => ({ ...l, reputation: reps.get(l.slug) }));
    };
    const checkAccount =
        verifyAccount ?? ((id: string) => accountExists(config.mirrorNodeUrl, id));
    const checkTokenReceiver =
        verifyTokenReceiver ??
        ((id: string, token: string) => canReceiveToken(config.mirrorNodeUrl, id, token));

    /** A token-priced listing whose payee can't hold the token would fail every settlement. */
    const tokenReceiverError = async (payTo: string, asset: string) => {
        if (!isToken(asset) || (await checkTokenReceiver(payTo, asset))) return undefined;
        const symbol = ASSETS[asset]?.symbol ?? asset;
        return {
            error: "Invalid listing",
            errors: [
                {
                    field: "payToAccount",
                    message: `Account ${payTo} can't receive ${symbol} (${asset}) yet — associate the token first, e.g. \`npm run associate-usdc\``,
                },
            ],
        };
    };

    app.use("*", cors());

    app.onError((err, c) => {
        // Distinguish "the payment rail is down" from a genuine bug, so a buyer
        // sees something actionable instead of a bare 500.
        if (/no supported payment kinds loaded|facilitator/i.test(err.message)) {
            return c.json(
                {
                    error: "Payments are temporarily unavailable — the x402 facilitator is unreachable.",
                    facilitator: config.facilitatorUrl,
                    hint: "Browsing and listing still work. Retry the hire shortly.",
                },
                503,
            );
        }
        console.error(err);
        return c.json({ error: "Internal server error" }, 500);
    });

    app.get("/health", (c) =>
        c.json({
            ok: true,
            network: config.hederaNetwork,
            receiptTopicId: reputation.topicId ?? null,
            receiptTopicUrl: reputation.topicId ? hashscanTopic(reputation.topicId) : null,
            publishingReceipts: Boolean(publishReceipt),
        }),
    );

    // ── discovery (free) ─────────────────────────────────────────────────────
    // This is the surface a buying agent reads to decide who to hire, so it
    // stays unpaywalled: you shouldn't have to pay to find out what's for sale.

    app.get("/registry", async (c) => c.json({ listings: await withReputation(store.list()) }));

    // Registered before /registry/:slug so "search" isn't captured as a slug.
    app.get("/registry/search", async (c) => {
        const q = c.req.query("q");
        const tag = c.req.query("tag");
        return c.json({ listings: await withReputation(store.search(q, tag)) });
    });

    app.get("/registry/:slug", async (c) => {
        const found = store.get(c.req.param("slug"));
        if (!found) return c.json({ error: "Unknown agent" }, 404);
        const listing = (await withReputation([found]))[0]!;
        return c.json({
            listing,
            receiptTopicUrl: reputation.topicId ? hashscanTopic(reputation.topicId) : null,
            payToUrl: hashscanAccount(listing.payToAccount),
        });
    });

    // An agent's recent hires, each linked to its HCS receipt and payment on
    // HashScan, so the reliability number can be checked row by row.
    app.get("/registry/:slug/receipts", async (c) => {
        const slug = c.req.param("slug");
        if (!store.get(slug)) return c.json({ error: "Unknown agent" }, 404);
        const requested = Number.parseInt(c.req.query("limit") ?? "", 10);
        const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, 100) : 20;

        const entries = await reputation.recentFor(slug, limit);
        return c.json({
            source: reputation.topicId ? "hcs" : "local",
            topicId: reputation.topicId ?? null,
            topicUrl: reputation.topicId ? hashscanTopic(reputation.topicId) : null,
            receipts: entries.map((e) => ({
                ...e,
                txUrl: e.txId ? hashscanTx(e.txId) : null,
                // HashScan has no per-message page, so this opens the topic's
                // message list; the row's sequence number finds it there.
                receiptUrl: e.sequence !== undefined && reputation.topicId ? hashscanTopic(reputation.topicId) : null,
            })),
        });
    });

    // ── listing (free) ───────────────────────────────────────────────────────

    app.post("/registry", async (c) => {
        let draft: ListingDraft;
        try {
            draft = (await c.req.json()) as ListingDraft;
        } catch {
            return c.json({ error: "Body must be JSON" }, 400);
        }

        const errors = validateDraft(draft);
        if (errors.length > 0) return c.json({ error: "Invalid listing", errors }, 400);

        const slug = draft.slug ?? slugify(draft.name);
        if (store.get(slug)) {
            return c.json(
                { error: "Invalid listing", errors: [{ field: "slug", message: `Slug '${slug}' is taken` }] },
                409,
            );
        }

        // A payee that doesn't exist on-network fails at settlement time, long
        // after listing — catch it here where the error is actionable.
        if (!(await checkAccount(draft.payToAccount))) {
            return c.json(
                {
                    error: "Invalid listing",
                    errors: [
                        {
                            field: "payToAccount",
                            message: `Account ${draft.payToAccount} was not found on ${config.hederaNetwork}`,
                        },
                    ],
                },
                400,
            );
        }

        const tokenError = await tokenReceiverError(draft.payToAccount, draft.priceAsset ?? HBAR_ASSET);
        if (tokenError) return c.json(tokenError, 400);

        const listing = draftToListing({ ...draft, slug });
        const ownerToken = newOwnerToken();
        store.insert(listing, ownerToken);

        return c.json(
            {
                listing: { ...listing, calls: 0, earnedTinybar: 0, earned: {} },
                // Shown exactly once — it's the only way to edit the listing later.
                ownerToken,
                hireUrl: `${new URL(c.req.url).origin}/a/${listing.slug}`,
                payToUrl: hashscanAccount(listing.payToAccount),
            },
            201,
        );
    });

    app.patch("/registry/:slug", async (c) => {
        const slug = c.req.param("slug");
        const existing = store.get(slug);
        if (!existing) return c.json({ error: "Unknown agent" }, 404);

        const token = c.req.header("x-owner-token");
        if (!token || token !== store.ownerTokenFor(slug)) {
            return c.json({ error: "Invalid or missing owner token" }, 403);
        }

        let patch: Partial<ListingDraft>;
        try {
            patch = (await c.req.json()) as Partial<ListingDraft>;
        } catch {
            return c.json({ error: "Body must be JSON" }, 400);
        }

        // Validate the merged result so a patch can't sneak past field rules.
        const merged = { ...existing, ...patch, slug };
        const errors = validateDraft(merged as ListingDraft);
        if (errors.length > 0) return c.json({ error: "Invalid listing", errors }, 400);

        if (patch.payToAccount && patch.payToAccount !== existing.payToAccount) {
            if (!(await checkAccount(patch.payToAccount))) {
                return c.json(
                    {
                        error: "Invalid listing",
                        errors: [
                            { field: "payToAccount", message: `Account ${patch.payToAccount} was not found` },
                        ],
                    },
                    400,
                );
            }
        }

        // Re-check whenever the payee or the asset changes.
        if (
            (patch.payToAccount && patch.payToAccount !== existing.payToAccount) ||
            (patch.priceAsset && patch.priceAsset !== existing.priceAsset)
        ) {
            const tokenError = await tokenReceiverError(merged.payToAccount, merged.priceAsset);
            if (tokenError) return c.json(tokenError, 400);
        }

        store.update(slug, patch as never);
        return c.json({ listing: store.get(slug) });
    });

    app.delete("/registry/:slug", (c) => {
        const slug = c.req.param("slug");
        if (!store.get(slug)) return c.json({ error: "Unknown agent" }, 404);

        // The owner token is this marketplace's only notion of ownership, so it
        // gates delisting exactly as it gates editing.
        const token = c.req.header("x-owner-token");
        if (!token || token !== store.ownerTokenFor(slug)) {
            return c.json({ error: "Invalid or missing owner token" }, 403);
        }

        store.delete(slug);
        return c.json({ deleted: slug });
    });

    // ── activity (free) ──────────────────────────────────────────────────────
    // Every row is one settled payment, linked to its proof on HashScan.

    app.get("/activity", (c) => {
        // Anything that isn't a positive whole number falls back to the default,
        // rather than reaching SQLite as NaN or a negative LIMIT.
        const requested = Number.parseInt(c.req.query("limit") ?? "", 10);
        const limit = Number.isInteger(requested) && requested > 0 ? Math.min(requested, 200) : 50;
        const calls = store.recentCalls(limit).map((call) => {
            const listing = store.get(call.slug);
            return {
                ...call,
                agentName: listing?.name ?? call.slug,
                payTo: listing?.payToAccount,
                txUrl: hashscanTx(call.txId),
                payerUrl: hashscanAccount(call.payer),
                payToUrl: listing ? hashscanAccount(listing.payToAccount) : undefined,
            };
        });
        return c.json({ calls });
    });

    // ── hiring (paid) ────────────────────────────────────────────────────────
    //
    // Ordering is load-bearing:
    //   1. pre-validation  — 404/400 before any money moves
    //   2. recorder        — wraps the paywall so it can read the settlement
    //   3. paymentMiddleware
    //   4. handler         — calls upstream, 502s if the agent didn't deliver

    app.use("/a/:slug", preValidateHire(store));

    if (enablePayments) {
        const x402 = new x402ResourceServer(buildFacilitator(config.facilitatorUrl)).register(
            "hedera:*",
            new ExactHederaScheme(),
        );

        // The facilitator is a third-party service and its DNS has been seen to
        // fail intermittently. Left alone, that failure surfaces as an unhandled
        // rejection during middleware init and takes the whole process down —
        // so browsing the marketplace would break because *payments* were down.
        // Warm it up ourselves, with retries, and keep serving either way.
        void warmUpFacilitator(x402, config.facilitatorUrl);

        // Both price and payee are resolved per request from the listing, so a
        // single route serves every agent and pays each seller directly. The
        // marketplace is a router, never an escrow.
        const routes: RoutesConfig = {
            "POST /a/:slug": {
                description: "Hire a marketplace agent — price and payee vary by listing",
                accepts: {
                    scheme: "exact",
                    network: config.hederaNetwork as Network,
                    payTo: (ctx) => {
                        const listing = store.get(slugFromPath(ctx.path));
                        if (!listing) throw new Error(`Unknown agent: ${ctx.path}`);
                        return listing.payToAccount;
                    },
                    price: (ctx) => {
                        const listing = store.get(slugFromPath(ctx.path));
                        if (!listing) throw new Error(`Unknown agent: ${ctx.path}`);
                        return priceFor(listing);
                    },
                    maxTimeoutSeconds: 180,
                },
            },
        };

        app.use("/a/:slug", recordSettlement(store, publishReceipt));
        app.use("/a/:slug", paymentMiddleware(routes, x402));
    }

    app.post("/a/:slug", hireHandler(store));

    return app;
};
