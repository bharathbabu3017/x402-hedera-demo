import { describe, it, expect } from "vitest";
import {
    buildInput,
    challengeProblem,
    describeTrackRecord,
    overBudget,
    projectedTotals,
    extractText,
    PlanError,
    projectedCost,
    unknownSlugs,
    type PlanStep,
    type PricedListing,
} from "../src/core/plan.js";

const listing = (over: Partial<PricedListing> = {}): PricedListing => ({
    slug: "sentiment",
    priceTinybar: 2_000_000,
    inputSchema: { text: { type: "string", required: true, description: "Text" } },
    ...over,
});

const step = (over: Partial<PlanStep> = {}): PlanStep => ({
    slug: "sentiment",
    reason: "because",
    input: [{ name: "text", value: "hello" }],
    usesOutputOf: null,
    outputIntoField: null,
    ...over,
});

const catalogue = new Map<string, PricedListing>([
    ["sentiment", listing()],
    ["url-summarize", listing({ slug: "url-summarize", priceTinybar: 5_000_000 })],
]);

describe("extractText", () => {
    it("passes a string through", () => {
        expect(extractText("hello")).toBe("hello");
    });

    // Chaining only works if we can find the prose inside an arbitrary result.
    it("finds the prose field in an agent result", () => {
        expect(extractText({ url: "x", summary: "the summary" })).toBe("the summary");
        expect(extractText({ url: "x", digest: "the digest" })).toBe("the digest");
    });

    it("prefers summary over digest when both are present", () => {
        expect(extractText({ summary: "a", digest: "b" })).toBe("a");
    });

    it("falls back to json when there is no obvious text field", () => {
        expect(extractText({ usd: 62926 })).toBe('{"usd":62926}');
    });
});

describe("projectedCost", () => {
    it("sums the listed price of every step", () => {
        expect(projectedCost([step(), step({ slug: "url-summarize" })], catalogue)).toBe(7_000_000);
    });

    it("is zero for an empty plan", () => {
        expect(projectedCost([], catalogue)).toBe(0);
    });
});

describe("unknownSlugs", () => {
    it("catches an agent the model invented", () => {
        expect(unknownSlugs([step({ slug: "does-not-exist" })], catalogue)).toEqual([
            "does-not-exist",
        ]);
    });

    it("is empty when every slug is real", () => {
        expect(unknownSlugs([step()], catalogue)).toEqual([]);
    });
});

describe("buildInput", () => {
    it("turns name/value pairs into a request body", () => {
        expect(buildInput(step(), listing(), [])).toEqual({ text: "hello" });
    });

    it("splices an earlier step's output into the named field", () => {
        const chained = step({
            input: [{ name: "text", value: "PLACEHOLDER" }],
            usesOutputOf: 0,
            outputIntoField: "text",
        });
        const built = buildInput(chained, listing(), [{ summary: "the summary of step one" }]);
        expect(built).toEqual({ text: "the summary of step one" });
    });

    it("throws when the referenced step produced nothing", () => {
        const chained = step({ usesOutputOf: 3, outputIntoField: "text" });
        expect(() => buildInput(chained, listing(), [])).toThrow(PlanError);
    });

    // Plan values always arrive as strings; a numeric field would fail the
    // gateway's input validation without this.
    it("coerces a declared number field", () => {
        const numeric = listing({
            inputSchema: { count: { type: "number", required: true, description: "How many" } },
        });
        const built = buildInput(step({ input: [{ name: "count", value: "42" }] }), numeric, []);
        expect(built).toEqual({ count: 42 });
    });

    it("leaves an unparseable number alone rather than sending NaN", () => {
        const numeric = listing({
            inputSchema: { count: { type: "number", required: true, description: "How many" } },
        });
        const built = buildInput(step({ input: [{ name: "count", value: "abc" }] }), numeric, []);
        expect(built).toEqual({ count: "abc" });
    });
});

describe("challengeProblem", () => {
    const expected = {
        slug: "sentiment",
        priceAmount: 2_000_000,
        priceAsset: "0.0.0",
        payToAccount: "0.0.2222",
    };
    const ok = { amount: "2000000", asset: "0.0.0", payTo: "0.0.2222" };

    it("accepts a challenge matching the listing", () => {
        expect(challengeProblem(ok, expected)).toBeNull();
    });

    it("accepts a challenge cheaper than the listing", () => {
        expect(challengeProblem({ ...ok, amount: "1000000" }, expected)).toBeNull();
    });

    it("refuses a challenge above the listed price", () => {
        expect(challengeProblem({ ...ok, amount: "2000001" }, expected)).toMatch(/listing price/);
    });

    it("refuses a challenge that pays someone else", () => {
        expect(challengeProblem({ ...ok, payTo: "0.0.6666" }, expected)).toMatch(/pays 0\.0\.6666/);
    });

    it("refuses a challenge in a different asset", () => {
        expect(challengeProblem({ ...ok, asset: "0.0.429274" }, expected)).toMatch(/asset/);
    });

    it("refuses a non-numeric amount", () => {
        expect(challengeProblem({ ...ok, amount: "lots" }, expected)).toMatch(/whole number/);
    });
});

describe("describeTrackRecord", () => {
    it("says when there's nothing to go on", () => {
        expect(describeTrackRecord(undefined)).toBe("no track record yet");
        expect(
            describeTrackRecord({ source: "hcs", attempts: 0, delivered: 0, successRate: null, avgLatencyMs: null }),
        ).toBe("no track record yet");
    });

    it("summarises delivery, latency and where the numbers come from", () => {
        expect(
            describeTrackRecord({ source: "hcs", attempts: 10, delivered: 9, successRate: 0.9, avgLatencyMs: 1234 }),
        ).toBe("delivered 9/10 paid hires (90%), avg 1.2s (on-ledger HCS receipts)");
        expect(
            describeTrackRecord({ source: "local", attempts: 2, delivered: 1, successRate: 0.5, avgLatencyMs: null }),
        ).toBe("delivered 1/2 paid hires (50%)");
    });
});

describe("per-asset budgeting", () => {
    const bySlug = new Map<string, PricedListing>([
        ["a", { slug: "a", priceTinybar: 5_000_000, inputSchema: {} }],
        ["b", { slug: "b", priceTinybar: 20_000, priceAsset: "0.0.429274", inputSchema: {} }],
    ]);
    const step = (slug: string): PlanStep => ({ slug, reason: "", input: [], usesOutputOf: null, outputIntoField: null });

    it("projects spend per asset, treating unpriced listings as HBAR", () => {
        expect(projectedTotals([step("a"), step("b"), step("a")], bySlug)).toEqual({
            "0.0.0": 10_000_000,
            "0.0.429274": 20_000,
        });
    });

    it("flags each asset that exceeds its own budget", () => {
        const projected = { "0.0.0": 10_000_000, "0.0.429274": 20_000 };
        expect(overBudget(projected, { "0.0.0": 50_000_000, "0.0.429274": 1_000_000 })).toEqual([]);
        expect(overBudget(projected, { "0.0.0": 5_000_000, "0.0.429274": 1_000_000 })).toEqual(["0.0.0"]);
        // No USDC budget means USDC-priced agents can't be hired.
        expect(overBudget(projected, { "0.0.0": 50_000_000 })).toEqual(["0.0.429274"]);
    });
});
