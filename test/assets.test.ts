import { describe, it, expect } from "vitest";
import { addTo, formatAmount, formatTotals, HBAR_ASSET, USDC_TESTNET } from "../src/core/assets.js";

describe("formatAmount", () => {
    it("formats HBAR from tinybars and USDC from micro-units", () => {
        expect(formatAmount(5_000_000, HBAR_ASSET)).toBe("0.05 ℏ");
        expect(formatAmount(100_000_000)).toBe("1 ℏ");
        expect(formatAmount(20_000, USDC_TESTNET)).toBe("0.02 USDC");
        expect(formatAmount("1500000", USDC_TESTNET)).toBe("1.5 USDC");
        expect(formatAmount(0, USDC_TESTNET)).toBe("0 USDC");
    });

    it("doesn't pretend to know an unknown token's decimals", () => {
        expect(formatAmount(7, "0.0.999")).toBe("7 units of 0.0.999");
    });
});

describe("totals", () => {
    it("keeps assets apart", () => {
        const t = addTo(addTo(addTo({}, HBAR_ASSET, 2), USDC_TESTNET, 20_000), HBAR_ASSET, 5_000_000);
        expect(t).toEqual({ [HBAR_ASSET]: 5_000_002, [USDC_TESTNET]: 20_000 });
        expect(formatTotals({ [HBAR_ASSET]: 7_000_000, [USDC_TESTNET]: 50_000 })).toBe("0.07 ℏ + 0.05 USDC");
        expect(formatTotals({})).toBe("0 ℏ");
    });
});
