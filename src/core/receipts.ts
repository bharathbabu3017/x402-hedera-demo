// Hire receipts on the Hedera Consensus Service.
//
// One message per hire that reached a seller — delivered or not. The gateway
// already knows these facts; publishing them to an HCS topic makes them
// ordered, timestamped and tamper-evident, so anyone can recompute an agent's
// track record from the mirror node instead of trusting the marketplace's own
// numbers. Only the notary key can submit to the topic, so it can't be spammed.
import { AccountId, Client, TopicMessageSubmitTransaction } from "@hiero-ledger/sdk";
import { parsePrivateKey } from "./keys.js";

export const RECEIPT_VERSION = 1;

export interface HireReceipt {
    v: typeof RECEIPT_VERSION;
    slug: string;
    /** Did the seller's agent deliver a usable result? */
    ok: boolean;
    /** Seller's HTTP status; null if unreachable or timed out. */
    upstreamStatus: number | null;
    /** Time the seller took to answer, in ms. */
    latencyMs: number;
    /** Settled amount in the asset's smallest unit; "0" when nothing was charged. */
    amount: string;
    asset: string;
    payTo: string;
    /** The payment's transaction id, present only when it settled. */
    txId?: string;
}

/** Messages are capped at 1024 bytes per chunk; a receipt is far smaller, but stay honest. */
export const encodeReceipt = (receipt: HireReceipt): string => {
    const text = JSON.stringify(receipt);
    if (Buffer.byteLength(text) > 1024) throw new Error("receipt exceeds one HCS chunk");
    return text;
};

/** Parses a topic message back into a receipt, or null if it isn't one we understand. */
export const decodeReceipt = (text: string): HireReceipt | null => {
    try {
        const r = JSON.parse(text) as Partial<HireReceipt>;
        if (
            r.v !== RECEIPT_VERSION ||
            typeof r.slug !== "string" ||
            typeof r.ok !== "boolean" ||
            typeof r.latencyMs !== "number"
        ) {
            return null;
        }
        return r as HireReceipt;
    } catch {
        return null;
    }
};

export type PublishReceipt = (receipt: HireReceipt) => void;

/**
 * Returns a fire-and-forget publisher. A receipt that fails to land is logged
 * and dropped: the buyer's response has already been earned, and an HCS hiccup
 * must never turn a paid call into an error.
 */
export const createReceiptPublisher = (opts: {
    network: string;
    topicId: string;
    notary: { accountId: string; privateKey: string };
}): { publish: PublishReceipt; close: () => void } => {
    const client = (opts.network === "hedera:mainnet" ? Client.forMainnet() : Client.forTestnet())
        .setOperator(AccountId.fromString(opts.notary.accountId), parsePrivateKey(opts.notary.privateKey));

    const publish: PublishReceipt = (receipt) => {
        void (async () => {
            try {
                const response = await new TopicMessageSubmitTransaction()
                    .setTopicId(opts.topicId)
                    .setMessage(encodeReceipt(receipt))
                    .execute(client);
                await response.getReceipt(client);
            } catch (err) {
                console.error(`hcs receipt for ${receipt.slug} not published:`, (err as Error).message);
            }
        })();
    };

    return { publish, close: () => client.close() };
};
