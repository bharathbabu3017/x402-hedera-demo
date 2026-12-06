import { describe, it, expect } from "vitest";
import {
    slugify,
    validateDraft,
    draftToListing,
    validateInput,
    priceFor,
    slugFromPath,
    type ListingDraft,
} from "../src/core/listing.js";

const valid: ListingDraft = {
    name: "Sentiment Classifier",
    description: "Classifies the sentiment of a block of text as positive, negative or neutral.",
    upstreamUrl: "http://localhost:4030/sentiment",
    priceTinybar: 2_000_000,
    payToAccount: "0.0.9864248",
    inputSchema: { text: { type: "string", required: true, description: "Text to classify" } },
};

const errorFields = (draft: ListingDraft) => validateDraft(draft).map((e) => e.field);

describe("slugify", () => {
    it("turns a display name into a url-safe slug", () => {
        expect(slugify("Sentiment Classifier")).toBe("sentiment-classifier");
        expect(slugify("  Web Page  Digest!! ")).toBe("web-page-digest");
    });
});

describe("validateDraft", () => {
    it("accepts a well-formed listing", () => {
        expect(validateDraft(valid)).toEqual([]);
    });

    it("rejects a non-Hedera payee", () => {
        expect(errorFields({ ...valid, payToAccount: "0xdeadbeef" })).toContain("payToAccount");
    });

    it("rejects a non-positive price", () => {
        expect(errorFields({ ...valid, priceTinybar: 0 })).toContain("priceTinybar");
        expect(errorFields({ ...valid, priceTinybar: -5 })).toContain("priceTinybar");
    });

    it("rejects an implausibly large price, which is almost always a unit mistake", () => {
        expect(errorFields({ ...valid, priceTinybar: 999_999_999_999 })).toContain("priceTinybar");
    });

    it("rejects a fractional price — tinybar is the atomic unit", () => {
        expect(errorFields({ ...valid, priceTinybar: 1.5 })).toContain("priceTinybar");
    });

    it("rejects a non-http upstream", () => {
        expect(errorFields({ ...valid, upstreamUrl: "ftp://example.com" })).toContain("upstreamUrl");
        expect(errorFields({ ...valid, upstreamUrl: "not a url" })).toContain("upstreamUrl");
    });

    it("requires a description long enough for a buying agent to act on", () => {
        expect(errorFields({ ...valid, description: "does stuff" })).toContain("description");
    });
});

describe("draftToListing", () => {
    it("derives a slug and normalises tags", () => {
        const listing = draftToListing({ ...valid, tags: ["  NLP ", "Text", ""] });
        expect(listing.slug).toBe("sentiment-classifier");
        expect(listing.tags).toEqual(["nlp", "text"]);
    });
});

describe("validateInput", () => {
    const listing = draftToListing(valid);

    it("passes when required fields are present", () => {
        expect(validateInput(listing, { text: "hello" })).toEqual([]);
    });

    it("flags a missing required field", () => {
        expect(validateInput(listing, {}).map((e) => e.field)).toEqual(["text"]);
    });

    it("flags a wrongly typed field", () => {
        expect(validateInput(listing, { text: 42 }).map((e) => e.field)).toEqual(["text"]);
    });
});

describe("priceFor", () => {
    // Passing a bare number here fails x402 verification silently, with a
    // second 402 and no explanation. Pin the shape.
    it("produces the {amount, asset} shape x402 requires", () => {
        expect(priceFor(draftToListing(valid))).toEqual({ amount: "2000000", asset: "0.0.0" });
    });
});

describe("token pricing", () => {
    const usdc = { ...valid, priceAsset: "0.0.429274", priceTinybar: 20_000 };

    it("defaults to HBAR", () => {
        expect(draftToListing(valid).priceAsset).toBe("0.0.0");
    });

    it("accepts testnet USDC and prices the paywall in it", () => {
        expect(validateDraft(usdc)).toEqual([]);
        expect(priceFor(draftToListing(usdc))).toEqual({ amount: "20000", asset: "0.0.429274" });
    });

    it("rejects an asset the marketplace doesn't accept", () => {
        expect(validateDraft({ ...valid, priceAsset: "0.0.123" }).map((e) => e.field)).toContain("priceAsset");
    });

    it("caps the price per asset", () => {
        expect(validateDraft({ ...usdc, priceTinybar: 100_000_001 }).map((e) => e.field)).toContain("priceTinybar");
        // 100 USDC in micro-units is fine, though the same number in tinybars is only 1 HBAR.
        expect(validateDraft({ ...usdc, priceTinybar: 100_000_000 })).toEqual([]);
        expect(validateDraft({ ...valid, priceTinybar: 10_000_000_001 }).map((e) => e.field)).toContain("priceTinybar");
    });
});

describe("slugFromPath", () => {
    it("extracts the slug from a hire path", () => {
        expect(slugFromPath("/a/sentiment")).toBe("sentiment");
        expect(slugFromPath("/a/url-digest?x=1")).toBe("url-digest");
    });
});
