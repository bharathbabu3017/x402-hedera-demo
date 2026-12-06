export interface ServerConfig {
    hederaNetwork: string;
    facilitatorUrl: string;
    /** Fallback payee for seeded listings only — real listings carry their own. */
    payToAccount: string;
    /** A second, independent seller account, so the demo shows money reaching two people. */
    sellerBAccount: string;
    mirrorNodeUrl: string;
    databasePath: string;
    sellerBaseUrl: string;
    port: number;
    /**
     * HCS topic that holds one receipt per hire. Reading it needs nothing but
     * the mirror node, so reputation works with just this set.
     */
    receiptTopicId?: string;
    /**
     * The topic's submit key holder. It can post receipts and pay its own
     * (fractions of a cent) message fees — nothing else. Unset means the
     * gateway reads reputation but doesn't publish.
     */
    notary?: { accountId: string; privateKey: string };
    /**
     * A seller account that can receive testnet USDC. When set, one seeded
     * agent is priced in USDC so the demo shows both payment rails.
     */
    usdcSellerAccount?: string;
}

const required = (name: string): string => {
    const value = process.env[name];
    if (!value) throw new Error(`Missing required env var: ${name}`);
    return value;
};

/**
 * Treats a blank value as unset. A `.env` carrying `SELLER_B_ACCOUNT=` is
 * common, and `??` alone would hand back the empty string.
 */
const optional = (name: string, fallback: string): string => {
    const value = process.env[name];
    return value === undefined || value.trim() === "" ? fallback : value;
};

export const loadConfig = (): ServerConfig => ({
    hederaNetwork: required("HEDERA_NETWORK"),
    facilitatorUrl: required("FACILITATOR_URL"),
    payToAccount: required("PAY_TO_ACCOUNT"),
    // Falls back to the primary payee so a single-account setup still boots.
    sellerBAccount: optional("SELLER_B_ACCOUNT", required("PAY_TO_ACCOUNT")),
    mirrorNodeUrl: optional("MIRROR_NODE_URL", "https://testnet.mirrornode.hedera.com"),
    databasePath: optional("MARKETPLACE_DB", "./data/marketplace.db"),
    sellerBaseUrl: optional(
        "SELLER_BASE_URL",
        `http://localhost:${optional("SELLER_PORT", "4030")}`,
    ),
    port: Number(optional("PORT", "4021")),
    receiptTopicId: optional("RECEIPT_TOPIC_ID", "") || undefined,
    usdcSellerAccount: optional("USDC_SELLER_ACCOUNT", "") || undefined,
    notary:
        optional("NOTARY_ID", "") && optional("NOTARY_KEY", "")
            ? { accountId: optional("NOTARY_ID", ""), privateKey: optional("NOTARY_KEY", "") }
            : undefined,
});
