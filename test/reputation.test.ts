import { describe, it, expect, vi } from "vitest";
import { decodeReceipt, encodeReceipt, type HireReceipt } from "../src/core/receipts.js";
import { fetchReceipts, ReputationService, summarise } from "../src/core/reputation.js";
import { MarketplaceStore } from "../src/core/store.js";

const receipt = (over: Partial<HireReceipt> = {}): HireReceipt => ({
    v: 1,
    slug: "sentiment",
    ok: true,
    upstreamStatus: 200,
    latencyMs: 100,
    amount: "2000000",
    asset: "0.0.0",
    payTo: "0.0.2222",
    txId: "0.0.1@1.2",
    ...over,
});

/** The mirror node returns topic messages base64-encoded. */
const page = (receipts: unknown[], next: string | null = null) =>
    Response.json({
        messages: receipts.map((r, i) => ({
            message: Buffer.from(typeof r === "string" ? r : JSON.stringify(r)).toString("base64"),
            sequence_number: receipts.length - i,
            consensus_timestamp: `${1796563600 + receipts.length - i}.000000001`,
        })),
        links: { next },
    });

describe("receipt encoding", () => {
    it("round-trips", () => {
        expect(decodeReceipt(encodeReceipt(receipt()))).toEqual(receipt());
    });

    it("ignores messages that aren't receipts", () => {
        expect(decodeReceipt("hello")).toBeNull();
        expect(decodeReceipt(JSON.stringify({ v: 2, slug: "x", ok: true, latencyMs: 1 }))).toBeNull();
        expect(decodeReceipt(JSON.stringify({ v: 1, slug: "x" }))).toBeNull();
    });
});

describe("summarise", () => {
    it("computes success rate and mean latency per agent", () => {
        const s = summarise([
            receipt({ latencyMs: 100 }),
            receipt({ ok: false, latencyMs: 300, upstreamStatus: 500, txId: undefined, amount: "0" }),
            receipt({ slug: "other", latencyMs: 50 }),
        ]);
        expect(s.get("sentiment")).toEqual({ attempts: 2, delivered: 1, successRate: 0.5, avgLatencyMs: 200 });
        expect(s.get("other")?.successRate).toBe(1);
    });
});

describe("fetchReceipts", () => {
    it("follows mirror node pagination and skips foreign messages", async () => {
        const fetchImpl = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(page([receipt(), "not a receipt"], "/api/v1/topics/0.0.5/messages?next=1"))
            .mockResolvedValueOnce(page([receipt({ ok: false })]));

        const receipts = await fetchReceipts("https://mirror.test/", "0.0.5", fetchImpl);

        expect(receipts).toHaveLength(2);
        expect(fetchImpl.mock.calls[0]?.[0]).toBe(
            "https://mirror.test/api/v1/topics/0.0.5/messages?limit=100&order=desc",
        );
        expect(fetchImpl.mock.calls[1]?.[0]).toBe("https://mirror.test/api/v1/topics/0.0.5/messages?next=1");
    });

    it("throws on a mirror node error, for the caller to handle", async () => {
        const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response("", { status: 503 }));
        await expect(fetchReceipts("https://m", "0.0.5", fetchImpl)).rejects.toThrow(/503/);
    });
});

describe("ReputationService", () => {
    it("falls back to local attempt stats with no topic configured", async () => {
        const store = new MarketplaceStore(":memory:");
        store.recordAttempt({ slug: "sentiment", ok: true, upstreamStatus: 200, latencyMs: 10 });
        store.recordAttempt({ slug: "sentiment", ok: false, upstreamStatus: 500, latencyMs: 30 });
        const service = new ReputationService({ store, mirrorNodeUrl: "https://m" });

        const reps = await service.forSlugs(["sentiment", "new-agent"]);
        expect(reps.get("sentiment")).toEqual({
            source: "local",
            attempts: 2,
            delivered: 1,
            successRate: 0.5,
            avgLatencyMs: 20,
        });
        expect(reps.get("new-agent")?.successRate).toBeNull();
    });

    it("reads the HCS topic and caches it", async () => {
        let now = 0;
        const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => page([receipt()]));
        const service = new ReputationService({
            store: new MarketplaceStore(":memory:"),
            mirrorNodeUrl: "https://m",
            topicId: "0.0.5",
            fetchImpl,
            now: () => now,
        });

        expect((await service.forSlugs(["sentiment"])).get("sentiment")).toMatchObject({
            source: "hcs",
            attempts: 1,
            successRate: 1,
        });
        await service.forSlugs(["sentiment"]);
        expect(fetchImpl).toHaveBeenCalledTimes(1);

        // Past the window: the stale snapshot is served while a refresh runs.
        now = 60_000;
        fetchImpl.mockImplementation(async () => page([receipt(), receipt({ ok: false })]));
        expect((await service.forSlugs(["sentiment"])).get("sentiment")?.attempts).toBe(1);
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        await vi.waitFor(async () =>
            expect((await service.forSlugs(["sentiment"])).get("sentiment")?.attempts).toBe(2),
        );
    });

    it("keeps serving the last snapshot when the mirror node fails", async () => {
        let now = 0;
        const fetchImpl = vi
            .fn<typeof fetch>()
            .mockResolvedValueOnce(page([receipt()]))
            .mockRejectedValue(new Error("ENOTFOUND"));
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const service = new ReputationService({
            store: new MarketplaceStore(":memory:"),
            mirrorNodeUrl: "https://m",
            topicId: "0.0.5",
            fetchImpl,
            now: () => now,
        });

        await service.forSlugs(["sentiment"]);
        now = 60_000;
        const reps = await service.forSlugs(["sentiment"]);
        expect(reps.get("sentiment")?.attempts).toBe(1);
        warn.mockRestore();
    });

    it("shows no track record, rather than failing, if the first read fails", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const service = new ReputationService({
            store: new MarketplaceStore(":memory:"),
            mirrorNodeUrl: "https://m",
            topicId: "0.0.5",
            fetchImpl: vi.fn<typeof fetch>().mockRejectedValue(new Error("down")),
        });
        expect((await service.forSlugs(["sentiment"])).get("sentiment")).toMatchObject({
            source: "hcs",
            successRate: null,
        });
        warn.mockRestore();
    });
});

describe("track record", () => {
    it("lists one agent's receipts newest first, with their place on the topic", async () => {
        const service = new ReputationService({
            store: new MarketplaceStore(":memory:"),
            mirrorNodeUrl: "https://m",
            topicId: "0.0.5",
            fetchImpl: vi.fn<typeof fetch>().mockImplementation(async () =>
                page([
                    receipt({ ok: false, txId: undefined, amount: "0", upstreamStatus: null }),
                    receipt({ slug: "other" }),
                    receipt(),
                ]),
            ),
        });

        const entries = await service.recentFor("sentiment");
        expect(entries).toHaveLength(2);
        expect(entries[0]).toMatchObject({
            source: "hcs",
            ok: false,
            amount: "0",
            sequence: 3,
            consensusTimestamp: "1796563603.000000001",
            at: new Date(1796563603 * 1000).toISOString(),
        });
        expect(entries[0]?.txId).toBeUndefined();
        expect(entries[1]).toMatchObject({ ok: true, txId: "0.0.1@1.2", sequence: 1 });
        expect(await service.recentFor("sentiment", 1)).toHaveLength(1);
    });

    it("falls back to the local log without a topic", async () => {
        const store = new MarketplaceStore(":memory:");
        store.recordAttempt({ slug: "sentiment", ok: true, upstreamStatus: 200, latencyMs: 10 });
        store.recordAttempt({ slug: "sentiment", ok: false, upstreamStatus: 500, latencyMs: 20 });
        const service = new ReputationService({ store, mirrorNodeUrl: "https://m" });

        const entries = await service.recentFor("sentiment");
        expect(entries.map((e) => [e.source, e.ok, e.upstreamStatus])).toEqual([
            ["local", false, 500],
            ["local", true, 200],
        ]);
        expect(entries[0]?.consensusTimestamp).toBeUndefined();
    });
});
