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
    messages: Array<{ message: string }>;
    links?: { next?: string | null };
}

/** Reads and decodes the topic's receipts, newest first. Unknown messages are skipped. */
export const fetchReceipts = async (
    mirrorNodeUrl: string,
    topicId: string,
    fetchImpl: typeof fetch = fetch,
): Promise<HireReceipt[]> => {
    const base = mirrorNodeUrl.replace(/\/$/, "");
    let path: string | null = `/api/v1/topics/${topicId}/messages?limit=100&order=desc`;
    const receipts: HireReceipt[] = [];

    for (let page = 0; path && page < MAX_PAGES; page += 1) {
        const res = await fetchImpl(`${base}${path}`, { signal: AbortSignal.timeout(8_000) });
        if (!res.ok) throw new Error(`mirror node returned ${res.status} for topic ${topicId}`);
        const body = (await res.json()) as MirrorMessages;
        for (const m of body.messages) {
            const receipt = decodeReceipt(Buffer.from(m.message, "base64").toString("utf8"));
            if (receipt) receipts.push(receipt);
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
    private cache: { at: number; bySlug: Map<string, Omit<Reputation, "source">> } | undefined;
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

        const now = (this.opts.now ?? Date.now)();
        if (!this.cache) {
            // Nothing to show yet, so the very first read is worth waiting for.
            await this.refresh(topicId, now);
        } else if (now - this.cache.at > CACHE_MS) {
            // Stale-while-revalidate: the registry answers instantly from the
            // last snapshot while a fresh one loads in the background.
            void this.refresh(topicId, now);
        }

        for (const slug of slugs) {
            const s = this.cache?.bySlug.get(slug);
            result.set(slug, s ? { source: "hcs", ...s } : empty("hcs"));
        }
        return result;
    }

    private refresh(topicId: string, now: number): Promise<void> {
        this.inflight ??= (async () => {
            try {
                const receipts = await fetchReceipts(this.opts.mirrorNodeUrl, topicId, this.opts.fetchImpl);
                this.cache = { at: now, bySlug: summarise(receipts) };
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
