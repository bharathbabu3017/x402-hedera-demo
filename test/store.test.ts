import { describe, it, expect, beforeEach } from "vitest";
import { MarketplaceStore } from "../src/core/store.js";
import { draftToListing, newOwnerToken, type ListingDraft } from "../src/core/listing.js";

const draft = (over: Partial<ListingDraft> = {}): ListingDraft => ({
    slug: "sentiment",
    name: "Sentiment Classifier",
    description: "Classifies the sentiment of a block of text as positive, negative or neutral.",
    tags: ["nlp"],
    upstreamUrl: "http://localhost:4030/sentiment",
    priceTinybar: 2_000_000,
    payToAccount: "0.0.2222",
    ...over,
});

let store: MarketplaceStore;
beforeEach(() => {
    store = new MarketplaceStore(":memory:");
});

const add = (over: Partial<ListingDraft> = {}) =>
    store.insert(draftToListing(draft(over)), newOwnerToken());

describe("listings", () => {
    it("round-trips a listing including its json columns", () => {
        add({ inputSchema: { text: { type: "string", required: true, description: "Text" } } });
        const listing = store.get("sentiment")!;
        expect(listing.tags).toEqual(["nlp"]);
        expect(listing.inputSchema["text"]?.required).toBe(true);
    });

    it("returns undefined for a missing slug", () => {
        expect(store.get("nope")).toBeUndefined();
    });

    it("searches over name, description and tags", () => {
        add();
        add({
            slug: "crypto-price",
            name: "Crypto Spot Price",
            description: "Returns the current USD spot price for a cryptocurrency by CoinGecko id.",
            tags: ["market-data"],
        });

        expect(store.search("sentiment").map((l) => l.slug)).toEqual(["sentiment"]);
        expect(store.search(undefined, "market-data").map((l) => l.slug)).toEqual(["crypto-price"]);
        expect(store.search("classifies").map((l) => l.slug)).toEqual(["sentiment"]);
        expect(store.search("nothing-matches")).toEqual([]);
    });
});

describe("earnings", () => {
    it("reports zero before any call", () => {
        add();
        const listing = store.get("sentiment")!;
        expect(listing.calls).toBe(0);
        expect(listing.earnedTinybar).toBe(0);
    });

    // Earnings are derived from the ledger rather than a stored counter, so
    // they can't drift from what actually settled on-chain.
    it("derives calls and earnings from the settled-call ledger", () => {
        add();
        store.recordCall({ slug: "sentiment", tinybar: 2_000_000, txId: "t1", payer: "0.0.1" });
        store.recordCall({ slug: "sentiment", tinybar: 2_000_000, txId: "t2", payer: "0.0.1" });

        const listing = store.get("sentiment")!;
        expect(listing.calls).toBe(2);
        expect(listing.earnedTinybar).toBe(4_000_000);
    });

    it("does not attribute one agent's calls to another", () => {
        add();
        add({ slug: "crypto-price", name: "Crypto Spot Price" });
        store.recordCall({ slug: "sentiment", tinybar: 2_000_000, txId: "t1", payer: "0.0.1" });

        expect(store.get("crypto-price")!.earnedTinybar).toBe(0);
    });
});

describe("token pricing", () => {
    it("round-trips the price asset and keeps earnings per asset", () => {
        add({ priceAsset: "0.0.429274", priceTinybar: 20_000 });
        store.recordCall({ slug: "sentiment", tinybar: 20_000, asset: "0.0.429274", txId: "t1", payer: "0.0.1" });
        store.recordCall({ slug: "sentiment", tinybar: 2_000_000, txId: "t2", payer: "0.0.1" });

        const listing = store.get("sentiment")!;
        expect(listing.priceAsset).toBe("0.0.429274");
        expect(listing.earned).toEqual({ "0.0.0": 2_000_000, "0.0.429274": 20_000 });
        // The legacy field stays HBAR-only, so it never mixes units.
        expect(listing.earnedTinybar).toBe(2_000_000);
        expect(store.list()[0]?.earned).toEqual(listing.earned);
    });

    it("can switch a listing's asset", () => {
        add();
        store.update("sentiment", { priceAsset: "0.0.429274", priceTinybar: 10_000 });
        expect(store.get("sentiment")).toMatchObject({ priceAsset: "0.0.429274", priceTinybar: 10_000 });
    });
});

describe("attempts", () => {
    it("counts delivered and failed attempts per agent", () => {
        store.recordAttempt({ slug: "sentiment", ok: true, upstreamStatus: 200, latencyMs: 10 });
        store.recordAttempt({ slug: "sentiment", ok: false, upstreamStatus: null, latencyMs: 30_000 });
        store.recordAttempt({ slug: "other", ok: false, upstreamStatus: 500, latencyMs: 5 });
        expect(store.attemptStats("sentiment")).toEqual({ attempts: 2, delivered: 1, avgLatencyMs: 15_005 });
        expect(store.attemptStats("nobody")).toEqual({ attempts: 0, delivered: 0, avgLatencyMs: null });
    });
});

describe("migrations", () => {
    it("adds the asset column to a database from an earlier version", async () => {
        const { mkdtempSync } = await import("node:fs");
        const { tmpdir } = await import("node:os");
        const { join } = await import("node:path");
        const { createRequire } = await import("node:module");
        const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

        const path = join(mkdtempSync(join(tmpdir(), "mkt-")), "old.db");
        const old = new DatabaseSync(path);
        old.exec(`CREATE TABLE calls (id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT NOT NULL,
            tinybar INTEGER NOT NULL, tx_id TEXT NOT NULL, payer TEXT NOT NULL, created_at TEXT NOT NULL);
          INSERT INTO calls (slug, tinybar, tx_id, payer, created_at) VALUES ('s', 5, 't', 'p', '2026-01-01');`);
        old.close();

        const migrated = new MarketplaceStore(path);
        expect(migrated.recentCalls()[0]?.asset).toBe("0.0.0");
        migrated.close();
    });

    it("adds the price asset column to listings from an earlier version", async () => {
        const { mkdtempSync } = await import("node:fs");
        const { tmpdir } = await import("node:os");
        const { join } = await import("node:path");
        const { createRequire } = await import("node:module");
        const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");

        const path = join(mkdtempSync(join(tmpdir(), "mkt-")), "old.db");
        const old = new DatabaseSync(path);
        old.exec(`CREATE TABLE listings (slug TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
            tags TEXT NOT NULL DEFAULT '[]', upstream_url TEXT NOT NULL, price_tinybar INTEGER NOT NULL,
            pay_to_account TEXT NOT NULL, input_schema TEXT NOT NULL DEFAULT '{}',
            output_example TEXT NOT NULL DEFAULT 'null', owner_token TEXT NOT NULL, created_at TEXT NOT NULL);
          INSERT INTO listings (slug, name, description, upstream_url, price_tinybar, pay_to_account, owner_token, created_at)
          VALUES ('old', 'Old', 'An agent listed before token pricing existed.', 'http://x', 5, '0.0.1', 't', '2026-01-01');`);
        old.close();

        const migrated = new MarketplaceStore(path);
        expect(migrated.get("old")?.priceAsset).toBe("0.0.0");
        migrated.close();
    });
});

describe("recentCalls", () => {
    it("returns newest first", () => {
        add();
        store.recordCall({ slug: "sentiment", tinybar: 1, txId: "first", payer: "0.0.1" });
        store.recordCall({ slug: "sentiment", tinybar: 1, txId: "second", payer: "0.0.1" });
        expect(store.recentCalls().map((c) => c.txId)).toEqual(["second", "first"]);
    });
});
