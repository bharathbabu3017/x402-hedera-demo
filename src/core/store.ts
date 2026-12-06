import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import type { Listing, PublicListing } from "./listing.js";

// `node:sqlite` is a Node 22+ builtin that postdates Vite's builtin-module
// list, so a static import breaks under vitest's transform. Loading it through
// createRequire keeps runtime behaviour identical and skips the bundler.
const { DatabaseSync } = createRequire(import.meta.url)(
    "node:sqlite",
) as typeof import("node:sqlite");

export interface PaidCall {
    id: number;
    slug: string;
    /** Amount actually settled, in the asset's smallest unit (tinybars for HBAR). */
    tinybar: number;
    /** `0.0.0` for HBAR, otherwise an HTS token id. */
    asset: string;
    txId: string;
    payer: string;
    createdAt: string;
}

export interface Attempt {
    slug: string;
    ok: boolean;
    /** null when the seller was unreachable or timed out. */
    upstreamStatus: number | null;
    latencyMs: number;
    createdAt: string;
}

interface ListingRow {
    slug: string;
    name: string;
    description: string;
    tags: string;
    upstream_url: string;
    price_tinybar: number;
    price_asset: string;
    pay_to_account: string;
    input_schema: string;
    output_example: string;
    owner_token: string;
    created_at: string;
    calls: number;
    earned_tinybar: number;
}

const toPublic = (row: ListingRow, earned: Record<string, number> = {}): PublicListing => ({
    slug: row.slug,
    name: row.name,
    description: row.description,
    tags: JSON.parse(row.tags) as string[],
    upstreamUrl: row.upstream_url,
    priceTinybar: row.price_tinybar,
    priceAsset: row.price_asset ?? "0.0.0",
    payToAccount: row.pay_to_account,
    inputSchema: JSON.parse(row.input_schema),
    outputExample: JSON.parse(row.output_example),
    createdAt: row.created_at,
    calls: row.calls ?? 0,
    earnedTinybar: row.earned_tinybar ?? 0,
    earned,
});

// Earnings are derived from the `calls` ledger rather than denormalised onto
// the listing, so the number on screen can never drift from the on-chain record.
const SELECT_LISTING = `
  SELECT l.*,
         COUNT(c.id)                AS calls,
         COALESCE(SUM(CASE WHEN c.asset = '0.0.0' THEN c.tinybar END),0) AS earned_tinybar
  FROM listings l
  LEFT JOIN calls c ON c.slug = l.slug
`;

export class MarketplaceStore {
    private readonly db: DatabaseSyncType;

    constructor(path: string) {
        if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
        this.db = new DatabaseSync(path);
        this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS listings (
        slug           TEXT PRIMARY KEY,
        name           TEXT NOT NULL,
        description    TEXT NOT NULL,
        tags           TEXT NOT NULL DEFAULT '[]',
        upstream_url   TEXT NOT NULL,
        price_tinybar  INTEGER NOT NULL,
        pay_to_account TEXT NOT NULL,
        input_schema   TEXT NOT NULL DEFAULT '{}',
        output_example TEXT NOT NULL DEFAULT 'null',
        owner_token    TEXT NOT NULL,
        created_at     TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS calls (
        id         INTEGER PRIMARY KEY AUTOINCREMENT,
        slug       TEXT NOT NULL,
        tinybar    INTEGER NOT NULL,
        tx_id      TEXT NOT NULL,
        payer      TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_calls_slug ON calls(slug);
      CREATE INDEX IF NOT EXISTS idx_calls_created ON calls(created_at DESC);
      -- Every hire that reached a seller, paid or not. The calls ledger only
      -- holds successes, so without this a failing agent looks spotless.
      CREATE TABLE IF NOT EXISTS attempts (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        slug            TEXT NOT NULL,
        ok              INTEGER NOT NULL,
        upstream_status INTEGER,
        latency_ms      INTEGER NOT NULL,
        created_at      TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_attempts_slug ON attempts(slug);
    `);
        this.addColumnIfMissing("calls", "asset", "TEXT NOT NULL DEFAULT '0.0.0'");
        this.addColumnIfMissing("listings", "price_asset", "TEXT NOT NULL DEFAULT '0.0.0'");
    }

    /** Additive migrations for databases created by earlier versions. */
    private addColumnIfMissing(table: string, column: string, definition: string): void {
        const columns = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        if (!columns.some((c) => c.name === column)) {
            this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        }
    }

    list(): PublicListing[] {
        const rows = this.db
            .prepare(`${SELECT_LISTING} GROUP BY l.slug ORDER BY l.created_at DESC`)
            .all() as unknown as ListingRow[];
        const earned = this.earnedByAsset();
        return rows.map((row) => toPublic(row, earned.get(row.slug)));
    }

    get(slug: string): PublicListing | undefined {
        const row = this.db
            .prepare(`${SELECT_LISTING} WHERE l.slug = ? GROUP BY l.slug`)
            .get(slug) as unknown as ListingRow | undefined;
        return row ? toPublic(row, this.earnedByAsset(slug).get(slug)) : undefined;
    }

    /** Earnings per listing, per asset — HBAR and token amounts never get summed together. */
    private earnedByAsset(slug?: string): Map<string, Record<string, number>> {
        const rows = this.db
            .prepare(
                `SELECT slug, asset, SUM(tinybar) AS total FROM calls
         ${slug ? "WHERE slug = ?" : ""} GROUP BY slug, asset`,
            )
            .all(...(slug ? [slug] : [])) as Array<{ slug: string; asset: string; total: number }>;
        const out = new Map<string, Record<string, number>>();
        for (const r of rows) out.set(r.slug, { ...out.get(r.slug), [r.asset]: r.total });
        return out;
    }

    /** Free-text over name/description/tags, plus an optional exact tag filter. */
    search(query?: string, tag?: string): PublicListing[] {
        const q = query?.trim().toLowerCase();
        return this.list().filter((l) => {
            if (tag && !l.tags.includes(tag.toLowerCase())) return false;
            if (!q) return true;
            const haystack = `${l.name} ${l.description} ${l.tags.join(" ")}`.toLowerCase();
            return haystack.includes(q);
        });
    }

    insert(listing: Listing, ownerToken: string): void {
        this.db
            .prepare(
                `INSERT INTO listings
           (slug, name, description, tags, upstream_url, price_tinybar, price_asset,
            pay_to_account, input_schema, output_example, owner_token, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .run(
                listing.slug,
                listing.name,
                listing.description,
                JSON.stringify(listing.tags),
                listing.upstreamUrl,
                listing.priceTinybar,
                listing.priceAsset ?? "0.0.0",
                listing.payToAccount,
                JSON.stringify(listing.inputSchema),
                JSON.stringify(listing.outputExample ?? null),
                ownerToken,
                listing.createdAt,
            );
    }

    ownerTokenFor(slug: string): string | undefined {
        const row = this.db
            .prepare(`SELECT owner_token FROM listings WHERE slug = ?`)
            .get(slug) as { owner_token: string } | undefined;
        return row?.owner_token;
    }

    update(slug: string, patch: Partial<Listing>): void {
        const columns: Record<string, string> = {
            name: "name",
            description: "description",
            upstreamUrl: "upstream_url",
            priceTinybar: "price_tinybar",
            priceAsset: "price_asset",
            payToAccount: "pay_to_account",
        };
        const sets: string[] = [];
        const values: (string | number)[] = [];
        for (const [key, column] of Object.entries(columns)) {
            const value = patch[key as keyof Listing];
            if (value === undefined) continue;
            sets.push(`${column} = ?`);
            values.push(value as string | number);
        }
        if (patch.tags !== undefined) {
            sets.push("tags = ?");
            values.push(JSON.stringify(patch.tags));
        }
        if (patch.inputSchema !== undefined) {
            sets.push("input_schema = ?");
            values.push(JSON.stringify(patch.inputSchema));
        }
        if (sets.length === 0) return;
        values.push(slug);
        this.db.prepare(`UPDATE listings SET ${sets.join(", ")} WHERE slug = ?`).run(...values);
    }

    /**
     * Removes a listing. The `calls` ledger is deliberately left alone — those
     * payments really happened on Hedera, and delisting an agent shouldn't
     * rewrite that history. The activity feed falls back to the slug.
     */
    delete(slug: string): boolean {
        const result = this.db.prepare(`DELETE FROM listings WHERE slug = ?`).run(slug);
        return result.changes > 0;
    }

    /** Records a settled payment. This ledger is what the activity feed and earnings read from. */
    recordCall(call: Omit<PaidCall, "id" | "createdAt" | "asset"> & { asset?: string }): void {
        this.db
            .prepare(
                `INSERT INTO calls (slug, tinybar, asset, tx_id, payer, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
            )
            .run(
                call.slug,
                call.tinybar,
                call.asset ?? "0.0.0",
                call.txId,
                call.payer,
                new Date().toISOString(),
            );
    }

    /** Records one hire that reached the seller's endpoint, whether or not it delivered. */
    recordAttempt(attempt: Omit<Attempt, "createdAt">): void {
        this.db
            .prepare(
                `INSERT INTO attempts (slug, ok, upstream_status, latency_ms, created_at) VALUES (?, ?, ?, ?, ?)`,
            )
            .run(
                attempt.slug,
                attempt.ok ? 1 : 0,
                attempt.upstreamStatus,
                attempt.latencyMs,
                new Date().toISOString(),
            );
    }

    /** One agent's most recent attempts, newest first — the track record without HCS. */
    recentAttempts(slug: string, limit = 20): Attempt[] {
        const rows = this.db
            .prepare(
                `SELECT slug, ok, upstream_status, latency_ms, created_at FROM attempts
         WHERE slug = ? ORDER BY id DESC LIMIT ?`,
            )
            .all(slug, limit) as Array<{
            slug: string;
            ok: number;
            upstream_status: number | null;
            latency_ms: number;
            created_at: string;
        }>;
        return rows.map((r) => ({
            slug: r.slug,
            ok: r.ok === 1,
            upstreamStatus: r.upstream_status,
            latencyMs: r.latency_ms,
            createdAt: r.created_at,
        }));
    }

    /** Local delivery stats — the fallback when no HCS receipt topic is configured. */
    attemptStats(slug: string): { attempts: number; delivered: number; avgLatencyMs: number | null } {
        const row = this.db
            .prepare(
                `SELECT COUNT(*) AS attempts, COALESCE(SUM(ok), 0) AS delivered, AVG(latency_ms) AS avg
         FROM attempts WHERE slug = ?`,
            )
            .get(slug) as { attempts: number; delivered: number; avg: number | null };
        return {
            attempts: row.attempts,
            delivered: row.delivered,
            avgLatencyMs: row.avg === null ? null : Math.round(row.avg),
        };
    }

    recentCalls(limit = 50): PaidCall[] {
        const rows = this.db
            .prepare(
                `SELECT id, slug, tinybar, asset, tx_id, payer, created_at
         FROM calls ORDER BY id DESC LIMIT ?`,
            )
            .all(limit) as unknown as Array<{
            id: number;
            slug: string;
            tinybar: number;
            asset: string;
            tx_id: string;
            payer: string;
            created_at: string;
        }>;
        return rows.map((r) => ({
            id: r.id,
            slug: r.slug,
            tinybar: r.tinybar,
            asset: r.asset,
            txId: r.tx_id,
            payer: r.payer,
            createdAt: r.created_at,
        }));
    }

    close(): void {
        this.db.close();
    }
}
