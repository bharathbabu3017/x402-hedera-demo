// An agent's track record, recomputed from public data.
//
// With a receipt topic configured, the source of truth is the HCS topic as
// served by the mirror node — anyone can run the same computation and get the
// same answer. Without one, the gateway falls back to its local attempts table
// so the feature still works on a fresh checkout.
import { decodeReceipt, type HireReceipt } from "./receipts.js";
import type { MarketplaceStore } from "./store.js";

export interface Reputation {
    source: "hcs" | "local";
    attempts: number;
    delivered: number;
    /** delivered / attempts, or null with no track record yet. */
    successRate: number | null;
    avgLatencyMs: number | null;
}

/** A receipt as read back from the ledger, with where it sits on the topic. */
export interface LedgerReceipt extends HireReceipt {
    /** Position on the topic. */
    sequence: number;
    /** Consensus timestamp (`seconds.nanos`) — also the receipt's own transaction id on HashScan. */
    consensusTimestamp: string;
}

/** One row of an agent's track record, from HCS or, without a topic, the local log. */
export interface TrackRecordEntry {
    source: "hcs" | "local";
    /** ISO time of the hire. */
    at: string;
    ok: boolean;
    upstreamStatus: number | null;
    latencyMs: number;
    /** Present for HCS entries; the local log doesn't keep amounts. */
    amount?: string;
    asset?: string;
    /** The payment's transaction id, when it settled. */
    txId?: string;
    /** HCS only. */
    sequence?: number;
    consensusTimestamp?: string;
}

const MAX_PAGES = 10; // 100 messages a page — the last 1,000 receipts.
const CACHE_MS = 10_000;

export const summarise = (receipts: HireReceipt[]): Map<string, Omit<Reputation, "source">> => {
    const bySlug = new Map<string, HireReceipt[]>();
    for (const r of receipts) bySlug.set(r.slug, [...(bySlug.get(r.slug) ?? []), r]);

    const out = new Map<string, Omit<Reputation, "source">>();
    for (const [slug, rs] of bySlug) {
        const delivered = rs.filter((r) => r.ok).length;
        out.set(slug, {
            attempts: rs.length,
            delivered,
            successRate: delivered / rs.length,
            avgLatencyMs: Math.round(rs.reduce((sum, r) => sum + r.latencyMs, 0) / rs.length),
        });
    }
    return out;
};

interface MirrorMessages {
    messages: Array<{ message: string; sequence_number: number; consensus_timestamp: string }>;
    links?: { next?: string | null };
}

/** Reads and decodes the topic's receipts, newest first. Unknown messages are skipped. */
export const fetchReceipts = async (
    mirrorNodeUrl: string,
    topicId: string,
    fetchImpl: typeof fetch = fetch,
): Promise<LedgerReceipt[]> => {
    const base = mirrorNodeUrl.replace(/\/$/, "");
    let path: string | null = `/api/v1/topics/${topicId}/messages?limit=100&order=desc`;
    const receipts: LedgerReceipt[] = [];

    for (let page = 0; path && page < MAX_PAGES; page += 1) {
        const res = await fetchImpl(`${base}${path}`, { signal: AbortSignal.timeout(8_000) });
        if (!res.ok) throw new Error(`mirror node returned ${res.status} for topic ${topicId}`);
        const body = (await res.json()) as MirrorMessages;
        for (const m of body.messages) {
            const receipt = decodeReceipt(Buffer.from(m.message, "base64").toString("utf8"));
            if (receipt) {
                receipts.push({
                    ...receipt,
                    sequence: m.sequence_number,
                    consensusTimestamp: m.consensus_timestamp,
                });
            }
        }
        path = body.links?.next ?? null;
    }
    return receipts;
};

const empty = (source: Reputation["source"]): Reputation => ({
    source,
    attempts: 0,
    delivered: 0,
    successRate: null,
    avgLatencyMs: null,
});

export class ReputationService {
    private cache:
        | { at: number; bySlug: Map<string, Omit<Reputation, "source">>; receipts: LedgerReceipt[] }
        | undefined;
    private inflight: Promise<void> | undefined;

    constructor(
        private readonly opts: {
            store: MarketplaceStore;
            mirrorNodeUrl: string;
            topicId?: string;
            fetchImpl?: typeof fetch;
            now?: () => number;
        },
    ) {}

    get topicId(): string | undefined {
        return this.opts.topicId;
    }

    /**
     * Never throws. If the mirror node is down, the last good snapshot is
     * served; with none, agents show no track record rather than breaking the
     * registry.
     */
    async forSlugs(slugs: string[]): Promise<Map<string, Reputation>> {
        const { store, topicId } = this.opts;
        const result = new Map<string, Reputation>();

        if (!topicId) {
            for (const slug of slugs) {
                const s = store.attemptStats(slug);
                result.set(slug, {
                    source: "local",
                    attempts: s.attempts,
                    delivered: s.delivered,
                    successRate: s.attempts ? s.delivered / s.attempts : null,
                    avgLatencyMs: s.avgLatencyMs,
                });
            }
            return result;
        }

        await this.ensureFresh(topicId);

        for (const slug of slugs) {
            const s = this.cache?.bySlug.get(slug);
            result.set(slug, s ? { source: "hcs", ...s } : empty("hcs"));
        }
        return result;
    }

    /**
     * One agent's most recent hires, newest first. Never throws: with the
     * mirror node down it serves the last snapshot, or nothing.
     */
    async recentFor(slug: string, limit = 20): Promise<TrackRecordEntry[]> {
        const { store, topicId } = this.opts;
        if (!topicId) {
            return store.recentAttempts(slug, limit).map((a) => ({
                source: "local" as const,
                at: a.createdAt,
                ok: a.ok,
                upstreamStatus: a.upstreamStatus,
                latencyMs: a.latencyMs,
            }));
        }

        await this.ensureFresh(topicId);
        return (this.cache?.receipts ?? [])
            .filter((r) => r.slug === slug)
            .slice(0, limit)
            .map((r) => ({
                source: "hcs" as const,
                at: new Date(Number(r.consensusTimestamp.split(".")[0]) * 1000).toISOString(),
                ok: r.ok,
                upstreamStatus: r.upstreamStatus,
                latencyMs: r.latencyMs,
                amount: r.amount,
                asset: r.asset,
                ...(r.txId ? { txId: r.txId } : {}),
                sequence: r.sequence,
                consensusTimestamp: r.consensusTimestamp,
            }));
    }

    private async ensureFresh(topicId: string): Promise<void> {
        const now = (this.opts.now ?? Date.now)();
        if (!this.cache) {
            // Nothing to show yet, so the very first read is worth waiting for.
            await this.refresh(topicId, now);
        } else if (now - this.cache.at > CACHE_MS) {
            // Stale-while-revalidate: answer instantly from the last snapshot
            // while a fresh one loads in the background.
            void this.refresh(topicId, now);
        }
    }

    private refresh(topicId: string, now: number): Promise<void> {
        this.inflight ??= (async () => {
            try {
                const receipts = await fetchReceipts(this.opts.mirrorNodeUrl, topicId, this.opts.fetchImpl);
                this.cache = { at: now, bySlug: summarise(receipts), receipts };
            } catch (err) {
                console.warn(`reputation: ${(err as Error).message}`);
                // Back off until the next window rather than retrying on every request.
                if (this.cache) this.cache.at = now;
            } finally {
                this.inflight = undefined;
            }
        })();
        return this.inflight;
    }
}
