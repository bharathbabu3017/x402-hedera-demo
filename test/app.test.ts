import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createApp } from "../src/server/app.js";
import { MarketplaceStore } from "../src/core/store.js";
import { draftToListing, newOwnerToken } from "../src/core/listing.js";
import type { ServerConfig } from "../src/core/config.js";

const config: ServerConfig = {
    hederaNetwork: "hedera:testnet",
    facilitatorUrl: "https://api.testnet.blocky402.com",
    payToAccount: "0.0.1111",
    sellerBAccount: "0.0.2222",
    mirrorNodeUrl: "https://testnet.mirrornode.hedera.com",
    databasePath: ":memory:",
    sellerBaseUrl: "http://localhost:4030",
    port: 4021,
};

const draft = {
    slug: "sentiment",
    name: "Sentiment Classifier",
    description: "Classifies the sentiment of a block of text as positive, negative or neutral.",
    upstreamUrl: "http://localhost:4030/sentiment",
    priceTinybar: 2_000_000,
    payToAccount: "0.0.2222",
    inputSchema: { text: { type: "string" as const, required: true, description: "Text" } },
};

let store: MarketplaceStore;
let app: ReturnType<typeof createApp>;

/** Hono's `.json()` is typed `unknown`; tests assert on known shapes. */
const json = async <T>(res: Response): Promise<T> => (await res.json()) as T;

interface Listed {
    ownerToken: string;
    hireUrl: string;
    listing: { priceTinybar: number };
}
interface Registry {
    listings: Array<{ slug: string }>;
}
interface Errors {
    errors: Array<{ field: string }>;
}
interface Activity {
    calls: Array<{ txUrl: string; agentName: string }>;
}

// Every account is assumed to exist unless a test says otherwise — keeps the
// suite offline.
const makeApp = (verifyAccount = async () => true, enablePayments = false) => {
    store = new MarketplaceStore(":memory:");
    app = createApp({ store, config, verifyAccount, enablePayments });
};

beforeEach(() => makeApp());

describe("discovery is free", () => {
    it("serves an empty registry", async () => {
        const res = await app.request("/registry");
        expect(res.status).toBe(200);
        expect((await json<Registry>(res)).listings).toEqual([]);
    });

    it("404s an unknown agent", async () => {
        expect((await app.request("/registry/nope")).status).toBe(404);
    });

    it("does not treat /registry/search as a slug", async () => {
        const res = await app.request("/registry/search?q=anything");
        expect(res.status).toBe(200);
        expect((await json<Registry>(res)).listings).toEqual([]);
    });
});

describe("listing an agent", () => {
    const post = (body: unknown) =>
        app.request("/registry", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });

    it("creates a listing and returns the owner token exactly once", async () => {
        const res = await post(draft);
        expect(res.status).toBe(201);
        const body = await json<Listed>(res);
        expect(body.ownerToken).toMatch(/^[0-9a-f]{48}$/);
        expect(body.hireUrl).toMatch(/\/a\/sentiment$/);

        // The token must never appear on a subsequent read.
        const read = await json<{ listing: Record<string, unknown> }>(
            await app.request("/registry/sentiment"),
        );
        expect(read.listing["ownerToken"]).toBeUndefined();
        expect(JSON.stringify(read)).not.toContain(body.ownerToken);
    });

    it("rejects a duplicate slug", async () => {
        await post(draft);
        expect((await post(draft)).status).toBe(409);
    });

    it("rejects a payee that does not exist on the network", async () => {
        makeApp(async () => false);
        const res = await post(draft);
        expect(res.status).toBe(400);
        expect((await json<Errors>(res)).errors[0]?.field).toBe("payToAccount");
    });

    it("rejects an invalid draft with per-field errors", async () => {
        const res = await post({ ...draft, priceTinybar: -1, payToAccount: "nope" });
        expect(res.status).toBe(400);
        const fields = (await json<Errors>(res)).errors.map((e) => e.field);
        expect(fields).toContain("priceTinybar");
        expect(fields).toContain("payToAccount");
    });
});

describe("editing a listing", () => {
    const patch = (body: unknown, token?: string) =>
        app.request("/registry/sentiment", {
            method: "PATCH",
            headers: {
                "content-type": "application/json",
                ...(token ? { "x-owner-token": token } : {}),
            },
            body: JSON.stringify(body),
        });

    it("requires the owner token", async () => {
        store.insert(draftToListing(draft), newOwnerToken());
        expect((await patch({ priceTinybar: 1 })).status).toBe(403);
        expect((await patch({ priceTinybar: 1 }, "wrong")).status).toBe(403);
    });

    it("applies a valid patch when the token matches", async () => {
        const token = newOwnerToken();
        store.insert(draftToListing(draft), token);
        const res = await patch({ priceTinybar: 4_000_000 }, token);
        expect(res.status).toBe(200);
        expect((await json<Listed>(res)).listing.priceTinybar).toBe(4_000_000);
    });

    it("validates the merged result, so a patch cannot bypass field rules", async () => {
        const token = newOwnerToken();
        store.insert(draftToListing(draft), token);
        expect((await patch({ priceTinybar: -10 }, token)).status).toBe(400);
    });
});

describe("delisting an agent", () => {
    const del = (token?: string) =>
        app.request("/registry/sentiment", {
            method: "DELETE",
            ...(token ? { headers: { "x-owner-token": token } } : {}),
        });

    it("requires the owner token", async () => {
        store.insert(draftToListing(draft), newOwnerToken());
        expect((await del()).status).toBe(403);
        expect((await del("wrong")).status).toBe(403);
        expect(store.get("sentiment")).toBeDefined();
    });

    it("removes the listing when the token matches", async () => {
        const token = newOwnerToken();
        store.insert(draftToListing(draft), token);
        expect((await del(token)).status).toBe(200);
        expect(store.get("sentiment")).toBeUndefined();
    });

    it("404s an unknown agent", async () => {
        expect((await del("anything")).status).toBe(404);
    });

    // Those payments really happened on Hedera; delisting shouldn't rewrite
    // history, and the feed falls back to the slug.
    it("keeps the settled-payment history after delisting", async () => {
        const token = newOwnerToken();
        store.insert(draftToListing(draft), token);
        store.recordCall({
            slug: "sentiment",
            tinybar: 2_000_000,
            txId: "0.0.7162784@1785546426.941066223",
            payer: "0.0.9858234",
        });

        await del(token);

        const body = await json<Activity>(await app.request("/activity"));
        expect(body.calls).toHaveLength(1);
        expect(body.calls[0]?.agentName).toBe("sentiment");
    });
});

describe("paywall ordering", () => {
    // These run with payments ON. The point is that a buyer must never be
    // charged for a request the gateway could have rejected for free.
    const hire = (slug: string, body: unknown) =>
        app.request(`/a/${slug}`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });

    beforeEach(() => {
        makeApp(async () => true, true);
        store.insert(draftToListing(draft), newOwnerToken());
    });

    it("404s an unknown agent instead of demanding payment for it", async () => {
        const res = await hire("does-not-exist", { text: "hi" });
        expect(res.status).toBe(404);
    });

    it("400s a request missing a required field, before charging", async () => {
        const res = await hire("sentiment", {});
        expect(res.status).toBe(400);
    });

    it("400s a non-JSON body, before charging", async () => {
        const res = await app.request("/a/sentiment", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: "not json",
        });
        expect(res.status).toBe(400);
    });

    it("demands payment once the request is known to be valid", async () => {
        const res = await hire("sentiment", { text: "hi" });
        expect(res.status).toBe(402);
        expect(res.headers.get("payment-required")).toBeTruthy();
    });
});

describe("upstream failure policy", () => {
    // Payments off here: we're asserting the handler refuses to return a
    // success status when the seller's agent didn't actually deliver, which is
    // what stops settlement from proceeding.
    const hire = () =>
        app.request("/a/sentiment", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text: "hi" }),
        });

    beforeEach(() => {
        store.insert(draftToListing(draft), newOwnerToken());
    });

    afterEach(() => vi.restoreAllMocks());

    it("502s when the seller's endpoint is unreachable", async () => {
        vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNREFUSED"));
        const res = await hire();
        expect(res.status).toBe(502);
    });

    it("502s when the seller's endpoint errors", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response("boom", { status: 500 }),
        );
        const res = await hire();
        expect(res.status).toBe(502);
        expect((await json<{ upstreamStatus: number }>(res)).upstreamStatus).toBe(500);
    });

    it("502s when the seller returns a non-JSON body", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(
            new Response("<html>nope</html>", { status: 200 }),
        );
        expect((await hire()).status).toBe(502);
    });

    it("returns the agent's result when it delivers", async () => {
        vi.spyOn(globalThis, "fetch").mockResolvedValue(
            Response.json({ sentiment: "positive", confidence: 0.9 }),
        );
        const res = await hire();
        expect(res.status).toBe(200);
        const body = await json<{ result: { sentiment: string }; agent: { slug: string } }>(res);
        expect(body.result.sentiment).toBe("positive");
        expect(body.agent.slug).toBe("sentiment");
    });

    // Reputation needs failures as well as successes; the paid-call ledger
    // alone would make a broken agent look perfect.
    it("records every attempt, delivered or not", async () => {
        const fetchMock = vi.spyOn(globalThis, "fetch");
        fetchMock.mockResolvedValueOnce(Response.json({ ok: true }));
        fetchMock.mockResolvedValueOnce(new Response("boom", { status: 500 }));
        fetchMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));

        await hire();
        await hire();
        await hire();

        expect(store.attemptStats("sentiment")).toMatchObject({ attempts: 3, delivered: 1 });
    });
});

describe("usdc listings", () => {
    const usdcDraft = { ...draft, priceAsset: "0.0.429274", priceTinybar: 20_000 };
    const post = (body: unknown) =>
        app.request("/registry", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
        });

    it("lists a USDC-priced agent when the payee can receive USDC", async () => {
        const checked: string[] = [];
        store = new MarketplaceStore(":memory:");
        app = createApp({
            store,
            config,
            verifyAccount: async () => true,
            verifyTokenReceiver: async (id, token) => (checked.push(`${id}:${token}`), true),
            enablePayments: false,
        });
        const res = await post(usdcDraft);
        expect(res.status).toBe(201);
        expect(checked).toEqual(["0.0.2222:0.0.429274"]);
        expect(store.get("sentiment")?.priceAsset).toBe("0.0.429274");
    });

    it("rejects a USDC listing whose payee isn't associated, before it can fail a buyer", async () => {
        store = new MarketplaceStore(":memory:");
        app = createApp({
            store,
            config,
            verifyAccount: async () => true,
            verifyTokenReceiver: async () => false,
            enablePayments: false,
        });
        const res = await post(usdcDraft);
        expect(res.status).toBe(400);
        expect((await json<Errors>(res)).errors[0]?.field).toBe("payToAccount");
        expect(store.get("sentiment")).toBeUndefined();
    });

    it("re-checks association when an HBAR listing switches to USDC", async () => {
        store = new MarketplaceStore(":memory:");
        app = createApp({
            store,
            config,
            verifyAccount: async () => true,
            verifyTokenReceiver: async () => false,
            enablePayments: false,
        });
        const token = newOwnerToken();
        store.insert(draftToListing(draft), token);
        const res = await app.request("/registry/sentiment", {
            method: "PATCH",
            headers: { "content-type": "application/json", "x-owner-token": token },
            body: JSON.stringify({ priceAsset: "0.0.429274", priceTinybar: 20_000 }),
        });
        expect(res.status).toBe(400);
        expect(store.get("sentiment")?.priceAsset).toBe("0.0.0");
    });

    it("demands payment in USDC for a USDC-priced agent", async () => {
        makeApp(async () => true, true);
        store.insert(draftToListing(usdcDraft), newOwnerToken());
        const res = await app.request("/a/sentiment", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ text: "hi" }),
        });
        expect(res.status).toBe(402);
        const { decodePaymentRequiredHeader } = await import("@x402/core/http");
        const challenge = decodePaymentRequiredHeader(res.headers.get("payment-required")!);
        expect(challenge.accepts[0]).toMatchObject({ asset: "0.0.429274", amount: "20000", payTo: "0.0.2222" });
    });
});

describe("hcs receipts", () => {
    const run = async (opts: { ok: boolean; settled: boolean }) => {
        const { recordSettlement } = await import("../src/server/hire.js");
        const { Hono } = await import("hono");
        const { encodePaymentResponseHeader } = await import("@x402/core/http");

        store.insert(draftToListing(draft), newOwnerToken());
        const publish = vi.fn();
        const recorderApp = new Hono();
        recorderApp.use("/a/:slug", recordSettlement(store, publish));
        recorderApp.post("/a/:slug", (c) => {
            c.set("hireOutcome", { ok: opts.ok, upstreamStatus: opts.ok ? 200 : 500, latencyMs: 40 });
            if (opts.settled) {
                c.header(
                    "payment-response",
                    encodePaymentResponseHeader({
                        success: true,
                        transaction: "0.0.1@1.2",
                        network: "hedera:testnet",
                        payer: "0.0.9",
                    }),
                );
            }
            return c.json({}, opts.ok ? 200 : 502);
        });
        await recorderApp.request("/a/sentiment", { method: "POST" });
        return publish;
    };

    it("publishes a paid receipt carrying the settlement transaction", async () => {
        const publish = await run({ ok: true, settled: true });
        expect(publish).toHaveBeenCalledWith(
            expect.objectContaining({ slug: "sentiment", ok: true, amount: "2000000", txId: "0.0.1@1.2" }),
        );
    });

    it("publishes a failure receipt for a seller that didn't deliver, charging nothing", async () => {
        const publish = await run({ ok: false, settled: false });
        const [receipt] = publish.mock.calls[0]!;
        expect(receipt).toMatchObject({ ok: false, upstreamStatus: 500, amount: "0" });
        expect(receipt.txId).toBeUndefined();
    });

    it("publishes nothing when delivery succeeded but payment didn't settle", async () => {
        const publish = await run({ ok: true, settled: false });
        expect(publish).not.toHaveBeenCalled();
    });
});

describe("track record endpoint", () => {
    it("links each HCS receipt and payment to HashScan", async () => {
        const { ReputationService } = await import("../src/core/reputation.js");
        store = new MarketplaceStore(":memory:");
        const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () =>
            Response.json({
                messages: [
                    {
                        message: Buffer.from(
                            JSON.stringify({
                                v: 1, slug: "sentiment", ok: true, upstreamStatus: 200, latencyMs: 40,
                                amount: "20000", asset: "0.0.429274", payTo: "0.0.2222",
                                txId: "0.0.7162784@1796563615.041043424",
                            }),
                        ).toString("base64"),
                        sequence_number: 6,
                        consensus_timestamp: "1796563622.696513573",
                    },
                ],
                links: { next: null },
            }),
        );
        app = createApp({
            store,
            config,
            verifyAccount: async () => true,
            enablePayments: false,
            reputation: new ReputationService({
                store,
                mirrorNodeUrl: "https://m",
                topicId: "0.0.11762721",
                fetchImpl,
            }),
        });
        store.insert(draftToListing(draft), newOwnerToken());

        const body = await json<{
            source: string;
            topicUrl: string;
            receipts: Array<{ txUrl: string; receiptUrl: string; asset: string; sequence: number }>;
        }>(await app.request("/registry/sentiment/receipts"));

        expect(body.source).toBe("hcs");
        expect(body.topicUrl).toBe("https://hashscan.io/testnet/topic/0.0.11762721/messages");
        expect(body.receipts[0]).toMatchObject({
            sequence: 6,
            asset: "0.0.429274",
            receiptUrl: "https://hashscan.io/testnet/topic/0.0.11762721/messages",
            txUrl: "https://hashscan.io/testnet/transaction/0.0.7162784-1796563615-041043424",
        });
    });

    it("404s an unknown agent", async () => {
        expect((await app.request("/registry/nope/receipts")).status).toBe(404);
    });
});

describe("registry reputation", () => {
    it("attaches each agent's track record to the listing", async () => {
        store.insert(draftToListing(draft), newOwnerToken());
        store.recordAttempt({ slug: "sentiment", ok: true, upstreamStatus: 200, latencyMs: 10 });

        const body = await json<{ listings: Array<{ reputation: { successRate: number } }> }>(
            await app.request("/registry"),
        );
        expect(body.listings[0]?.reputation.successRate).toBe(1);

        const one = await json<{ listing: { reputation: { attempts: number } } }>(
            await app.request("/registry/sentiment"),
        );
        expect(one.listing.reputation.attempts).toBe(1);
    });
});

describe("settlement recorder", () => {
    it("records the price demanded at hire time, not a later edit", async () => {
        const { recordSettlement } = await import("../src/server/hire.js");
        const { Hono } = await import("hono");
        const { encodePaymentResponseHeader } = await import("@x402/core/http");

        store.insert(draftToListing(draft), newOwnerToken());
        const recorderApp = new Hono();
        recorderApp.use("/a/:slug", recordSettlement(store));
        recorderApp.post("/a/:slug", (c) => {
            // The seller edits the price mid-request; the buyer already paid the old one.
            store.update("sentiment", { priceTinybar: 9_000_000 });
            c.set("hireOutcome", { ok: true, upstreamStatus: 200, latencyMs: 12 });
            c.header(
                "payment-response",
                encodePaymentResponseHeader({
                    success: true,
                    transaction: "0.0.1@1.2",
                    network: "hedera:testnet",
                    payer: "0.0.9",
                }),
            );
            return c.json({ ok: true });
        });

        await recorderApp.request("/a/sentiment", { method: "POST" });

        const [call] = store.recentCalls();
        expect(call?.tinybar).toBe(2_000_000);
        expect(call?.asset).toBe("0.0.0");
    });
});

describe("activity feed", () => {
    it("falls back to the default limit for a junk or negative value", async () => {
        store.insert(draftToListing(draft), newOwnerToken());
        store.recordCall({ slug: "sentiment", tinybar: 1, txId: "0.0.1@1.1", payer: "0.0.9" });
        for (const limit of ["abc", "-5", "0"]) {
            const res = await app.request(`/activity?limit=${limit}`);
            expect(res.status).toBe(200);
            expect((await json<Activity>(res)).calls).toHaveLength(1);
        }
    });

    it("links every settled call to its proof on HashScan", async () => {
        store.insert(draftToListing(draft), newOwnerToken());
        store.recordCall({
            slug: "sentiment",
            tinybar: 2_000_000,
            txId: "0.0.7162784@1785546426.941066223",
            payer: "0.0.9858234",
        });

        const body = await json<Activity>(await app.request("/activity"));
        expect(body.calls).toHaveLength(1);
        expect(body.calls[0]?.txUrl).toBe(
            "https://hashscan.io/testnet/transaction/0.0.7162784-1785546426-941066223",
        );
        expect(body.calls[0]?.agentName).toBe("Sentiment Classifier");
    });
});
