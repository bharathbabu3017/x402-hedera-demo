import { site } from "../data/site.ts";

export interface InputField {
  type: "string" | "number";
  required: boolean;
  description: string;
}

/** An agent's delivery record — from HCS receipts when the gateway has a topic. */
export interface Reputation {
  source: "hcs" | "local";
  attempts: number;
  delivered: number;
  successRate: number | null;
  avgLatencyMs: number | null;
}

export interface Listing {
  slug: string;
  name: string;
  description: string;
  tags: string[];
  upstreamUrl: string;
  /** In the smallest unit of `priceAsset` (tinybars for HBAR, micro-USDC for USDC). */
  priceTinybar: number;
  /** `0.0.0` for HBAR or an HTS token id. Absent from older gateways. */
  priceAsset?: string;
  payToAccount: string;
  inputSchema: Record<string, InputField>;
  outputExample: unknown;
  createdAt: string;
  calls: number;
  earnedTinybar: number;
  /** Earnings per asset id. Absent from older gateways. */
  earned?: Record<string, number>;
  reputation?: Reputation;
}

export interface PaidCall {
  id: number;
  slug: string;
  /** Settled amount in the smallest unit of `asset`. */
  tinybar: number;
  asset?: string;
  txId: string;
  payer: string;
  createdAt: string;
  agentName: string;
  payTo?: string;
  txUrl: string;
  payerUrl: string;
  payToUrl?: string;
}

export class GatewayDown extends Error {
  constructor() {
    super(`Can't reach the marketplace at ${site.apiBase}`);
  }
}

const get = async <T>(path: string): Promise<T> => {
  let res: Response;
  try {
    res = await fetch(`${site.apiBase}${path}`);
  } catch {
    // A refused connection throws rather than returning a status, and "the
    // gateway isn't running" is by far the most common cause.
    throw new GatewayDown();
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
};

export const getRegistry = async (): Promise<Listing[]> =>
  (await get<{ listings: Listing[] }>("/registry")).listings;

export const getListing = async (slug: string): Promise<Listing> =>
  (await getAgent(slug)).listing;

/** A listing plus the HCS topic its reputation can be verified against, if any. */
export const getAgent = async (
  slug: string,
): Promise<{ listing: Listing; receiptTopicUrl: string | null }> => {
  const body = await get<{ listing: Listing; receiptTopicUrl?: string | null }>(
    `/registry/${encodeURIComponent(slug)}`,
  );
  return { listing: body.listing, receiptTopicUrl: body.receiptTopicUrl ?? null };
};

/** One hire in an agent's track record. Mirrors `/registry/:slug/receipts`. */
export interface TrackRecordEntry {
  source: "hcs" | "local";
  at: string;
  ok: boolean;
  upstreamStatus: number | null;
  latencyMs: number;
  amount?: string;
  asset?: string;
  txId?: string;
  sequence?: number;
  /** Link to the payment on HashScan, when it settled. */
  txUrl: string | null;
  /** Link to this exact HCS message on HashScan. */
  receiptUrl: string | null;
}

export interface TrackRecord {
  source: "hcs" | "local";
  topicId: string | null;
  topicUrl: string | null;
  receipts: TrackRecordEntry[];
}

export const getTrackRecord = async (slug: string, limit = 20): Promise<TrackRecord> =>
  get<TrackRecord>(`/registry/${encodeURIComponent(slug)}/receipts?limit=${limit}`);

let receiptTopic: Promise<string | null> | undefined;

/**
 * The HashScan page listing the marketplace's HCS hire receipts, or null when
 * the gateway isn't publishing to a topic. Asked once per page load.
 */
export const getReceiptTopicUrl = (): Promise<string | null> =>
  (receiptTopic ??= get<{ receiptTopicUrl?: string | null }>("/health")
    .then((h) => h.receiptTopicUrl ?? null)
    .catch(() => null));

export const getActivity = async (limit = 50): Promise<PaidCall[]> =>
  (await get<{ calls: PaidCall[] }>(`/activity?limit=${limit}`)).calls;

export interface CreateResult {
  listing: Listing;
  ownerToken: string;
  hireUrl: string;
  payToUrl: string;
}

export interface FieldError {
  field: string;
  message: string;
}

export class ListingRejected extends Error {
  constructor(readonly errors: FieldError[]) {
    super(errors.map((e) => e.message).join("\n"));
  }
}

// ── buying agent service ─────────────────────────────────────────────────────

export interface Wallet {
  accountId: string;
  accountUrl: string;
  balanceTinybar: number | null;
  budgetTinybar: number;
  /** null when the wallet isn't associated with USDC. */
  balanceUsdc?: number | null;
  budgetUsdc?: number;
  network: string;
  gatewayUrl: string;
}

export interface PlanStep {
  slug: string;
  reason: string;
  usesOutputOf: number | null;
}

/** Mirrors `BuyerEvent` in src/core/buyer.ts. */
export type BuyerEvent =
  | { type: "listings"; listings: Listing[] }
  | { type: "thinking" }
  | {
      type: "plan";
      plan: { reasoning: string; steps: PlanStep[] };
      projectedTinybar: number;
      budgetTinybar: number;
      projected?: Record<string, number>;
      budget?: Record<string, number>;
    }
  | {
      type: "refused";
      projectedTinybar: number;
      budgetTinybar: number;
      projected?: Record<string, number>;
      budget?: Record<string, number>;
      overAssets?: string[];
      skipped: string[];
    }
  | {
      type: "step-start";
      index: number;
      slug: string;
      name: string;
      priceTinybar: number;
      priceAsset?: string;
    }
  | { type: "step-402"; index: number; slug: string; challenge: unknown }
  | {
      type: "step-paid";
      index: number;
      slug: string;
      priceTinybar: number;
      priceAsset?: string;
      payTo: string;
      txId: string;
      txUrl: string;
      settlement: unknown;
    }
  | { type: "step-result"; index: number; slug: string; result: unknown }
  | { type: "step-failed"; index: number; slug: string; message: string; charged: false }
  | { type: "done"; spentTinybar: number; spent?: Record<string, number>; result: unknown }
  | { type: "error"; message: string }
  | { type: "close" };

export const getWallet = async (): Promise<Wallet> => {
  let res: Response;
  try {
    res = await fetch(`${site.buyerBase}/wallet`);
  } catch {
    throw new GatewayDown();
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as Wallet;
};

/**
 * Streams the buy as it happens. Uses fetch + a ReadableStream rather than
 * EventSource because the task has to go up in a POST body.
 */
export async function* streamChat(task: string): AsyncGenerator<BuyerEvent> {
  let res: Response;
  try {
    res = await fetch(`${site.buyerBase}/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ task }),
    });
  } catch {
    throw new GatewayDown();
  }

  if (!res.ok || !res.body) {
    const detail = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail.error ?? `HTTP ${res.status}`);
  }

  yield* readSSE(res.body);
}

/** Parses an SSE body into events. Frames are separated by a blank line. */
async function* readSSE(body: ReadableStream): AsyncGenerator<BuyerEvent> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;

    const frames = buffer.split("\n\n");
    buffer = frames.pop() ?? "";

    for (const frame of frames) {
      const line = frame.split("\n").find((l) => l.startsWith("data:"));
      if (!line) continue;
      const event = JSON.parse(line.slice(5).trim()) as BuyerEvent;
      if (event.type === "close") return;
      yield event;
    }
  }
}

/** Hire one named agent directly — no model, inputs supplied by the caller. */
export async function* streamHire(
  slug: string,
  input: Record<string, unknown>,
): AsyncGenerator<BuyerEvent> {
  let res: Response;
  try {
    res = await fetch(`${site.buyerBase}/hire`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug, input }),
    });
  } catch {
    throw new GatewayDown();
  }

  if (!res.ok || !res.body) {
    const detail = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(detail.error ?? `HTTP ${res.status}`);
  }

  yield* readSSE(res.body);
}

export interface AgentOffer {
  slug: string;
  name: string;
  description: string;
  tags: string[];
  upstreamUrl: string;
  suggestedPriceTinybar: number;
  inputSchema: Record<string, InputField>;
  outputExample: unknown;
  needsModel: boolean;
}

/** The example seller's catalogue, for one-click fill on the listing form. */
export const getSellerCatalogue = async (): Promise<AgentOffer[]> => {
  const res = await fetch(`${site.sellerBase}/catalogue`);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { agents: AgentOffer[] }).agents;
};

/**
 * Owner tokens are shown once at creation. Remembering them locally is what
 * lets the delete button work without asking you to paste one back.
 */
const TOKEN_STORE = "owner-tokens";

const readTokens = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(TOKEN_STORE) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
};

export const rememberOwnerToken = (slug: string, token: string): void => {
  localStorage.setItem(TOKEN_STORE, JSON.stringify({ ...readTokens(), [slug]: token }));
};

export const getOwnerToken = (slug: string): string | undefined => readTokens()[slug];

export const forgetOwnerToken = (slug: string): void => {
  const tokens = readTokens();
  delete tokens[slug];
  localStorage.setItem(TOKEN_STORE, JSON.stringify(tokens));
};

export class NotOwner extends Error {
  constructor() {
    super("That owner token doesn't match this listing.");
  }
}

export const deleteListing = async (slug: string, token: string): Promise<void> => {
  let res: Response;
  try {
    res = await fetch(`${site.apiBase}/registry/${encodeURIComponent(slug)}`, {
      method: "DELETE",
      headers: { "x-owner-token": token },
    });
  } catch {
    throw new GatewayDown();
  }
  if (res.status === 403) throw new NotOwner();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  forgetOwnerToken(slug);
};

export const createListing = async (draft: unknown): Promise<CreateResult> => {
  let res: Response;
  try {
    res = await fetch(`${site.apiBase}/registry`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(draft),
    });
  } catch {
    throw new GatewayDown();
  }

  const body = (await res.json()) as CreateResult & { error?: string; errors?: FieldError[] };
  if (!res.ok) {
    throw new ListingRejected(body.errors ?? [{ field: "", message: body.error ?? "Rejected" }]);
  }
  return body;
};
