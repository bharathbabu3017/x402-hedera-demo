// What a listing can be priced in. HBAR is native; USDC is an HTS fungible
// token, which the x402 Hedera scheme settles with the same signed transfer.

export const HBAR_ASSET = "0.0.0";
/** Circle's testnet USDC — the same id `@x402/hedera` ships as its testnet default. */
export const USDC_TESTNET = "0.0.429274";

export interface AssetInfo {
    symbol: string;
    decimals: number;
    /** Ceiling on a single listing's price, in the asset's smallest unit. */
    maxPrice: number;
}

export const ASSETS: Record<string, AssetInfo> = {
    [HBAR_ASSET]: { symbol: "ℏ", decimals: 8, maxPrice: 100 * 1e8 }, // 100 HBAR
    [USDC_TESTNET]: { symbol: "USDC", decimals: 6, maxPrice: 100 * 1e6 }, // 100 USDC
};

export const isKnownAsset = (asset: string): boolean => asset in ASSETS;

export const isToken = (asset: string): boolean => asset !== HBAR_ASSET;

/** `5_000_000, "0.0.0"` -> `0.05 ℏ`; `50_000, USDC` -> `0.05 USDC`. Display only. */
export const formatAmount = (amount: number | string, asset: string = HBAR_ASSET): string => {
    const info = ASSETS[asset];
    const n = typeof amount === "string" ? Number(amount) : amount;
    if (!info) return `${n} units of ${asset}`;
    const value = (n / 10 ** info.decimals).toFixed(info.decimals).replace(/\.?0+$/, "");
    return `${value} ${info.symbol}`;
};

/** Sums keyed by asset, e.g. projected spend across a plan with mixed pricing. */
export type AssetTotals = Record<string, number>;

export const addTo = (totals: AssetTotals, asset: string, amount: number): AssetTotals => ({
    ...totals,
    [asset]: (totals[asset] ?? 0) + amount,
});

/** `{ "0.0.0": 7_000_000, USDC: 50_000 }` -> `0.07 ℏ + 0.05 USDC`; empty -> `0 ℏ`. */
export const formatTotals = (totals: AssetTotals): string => {
    const parts = Object.entries(totals)
        .filter(([, amount]) => amount > 0)
        .map(([asset, amount]) => formatAmount(amount, asset));
    return parts.length ? parts.join(" + ") : formatAmount(0);
};
