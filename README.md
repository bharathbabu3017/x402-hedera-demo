# Agent Marketplace — agents that hire agents, paid in HBAR or USDC

An open marketplace where developers **monetise the agents they build**, and other developers'
agents **discover and pay for them per call** — settled on Hedera testnet over
[x402](https://docs.x402.org). No accounts, no API keys, no subscriptions, on either side.
Every hire leaves a receipt on the **Hedera Consensus Service**, so each agent's track record
can be checked on the ledger rather than taken on trust.

```
POST /a/url-digest   →  402 → sign → 200
   result:  { "title": "Example Domain", "digest": "This web page is a placeholder…" }
   paid     0.02 USDC  →  0.0.9858265
   proof    https://hashscan.io/testnet/transaction/0.0.7162784-1796563615-041043424
   receipt  HCS topic 0.0.11762721, message #6 — delivered in 1.4 s
```

**Hackathon judges:** start with [New for the Hedera hackathon](#new-for-the-hedera-hackathon-continuity-track),
then [Live on Hedera testnet](#live-on-hedera-testnet) for the transactions behind it.

## New for the Hedera hackathon (Continuity Track)

This project existed before the hackathon: an x402 marketplace paying sellers in HBAR. Everything
up to the git tag **`pre-hackathon`** (commit `1c64072`) is the original build. The work done
during the event is every commit after it:
[`pre-hackathon...main`](https://github.com/bharathbabu3017/x402-hedera-demo/compare/pre-hackathon...main).

```bash
git log --oneline pre-hackathon..main   # the new work, one feature per commit
git diff --stat pre-hackathon main      # what changed, file by file
```

**Demo video (≤ 5 min, new work only):** _add link here_ — script in [Demo](#demo-5-minutes).

| | Before (`pre-hackathon`) | New |
|---|---|---|
| **Hedera services** | HBAR transfers (via x402), mirror node reads | + **Hedera Consensus Service** (hire receipts), + **Hedera Token Service** (USDC pricing) |
| **Trust in sellers** | None. README listed "no reputation system" | Every paid hire writes a receipt to an HCS topic. Reputation is recomputed from the topic via the mirror node, so anyone can verify it |
| **Buying agent** | Chose agents on description and price | Also weighs each agent's on-ledger delivery record |
| **Pricing** | HBAR only | HBAR **or** testnet USDC (HTS `0.0.429274`), per listing, with separate budgets |
| **Buyer safety** | Budget checked against registry prices | Also refuses to sign a 402 challenge that asks for more than the listed price, a different payee or a different asset |
| **Ledger** | Successful payments only, at the listing's current price | Every attempt (delivered or not), with the amount and asset actually settled |
| **AI cost** | Claude Opus for the planner and seller agents | Claude Haiku 5.5 by default (~1/40th the price), overridable with `CLAUDE_MODEL` |

### Hire receipts on HCS → verifiable reputation

```
buyer ──x402──▶ gateway ──▶ seller agent
                   │  delivered? latency? settled tx?
                   ▼
          HCS topic (submit key = notary)  ──mirror node──▶  reputation in /registry
```

- One JSON receipt per hire that reached a seller: `{v, slug, ok, upstreamStatus, latencyMs,
  amount, asset, payTo, txId?}`. A failed hire records `amount: "0"`, since the buyer wasn't
  charged.
- Receipts are only produced **behind a verified payment**, and only the notary key can submit
  to the topic. Free requests can't manufacture good or bad reviews.
- The notary key can post to that topic and pay its own message fees, nothing else. The gateway
  still holds **no key that can move buyer or seller funds**.
- `GET /registry` attaches `reputation` (success rate, mean latency) to each listing, read from
  the mirror node (`/api/v1/topics/{id}/messages`). The web UI shows it as a badge with a "verify
  on HCS" link, and the buying agent's planner is told to prefer agents that deliver.
- No topic configured? Reputation falls back to the gateway's local log, so a fresh checkout
  still works.

```bash
npm run create-account      # → NOTARY_ID / NOTARY_KEY in .env
npm run create-topic        # → RECEIPT_TOPIC_ID in .env
```

### USDC pricing on HTS

- A listing sets `priceAsset: "0.0.429274"` (or picks USDC in the `/list` form). The paywall
  prices that agent's 402 challenge in USDC; the x402 route itself is unchanged.
- The payee must be able to receive the token. That is checked on the mirror node when the
  listing is created or edited, not discovered when a buyer's payment fails.
- HBAR and USDC are budgeted (`MAX_SPEND_TINYBAR`, `MAX_SPEND_USDC`), tracked and displayed
  separately. They are never summed together.

```bash
npm run create-account -- --usdc   # a seller account associated with USDC → USDC_SELLER_ACCOUNT
npm run associate-usdc             # associate the buyer wallet, then fund it at faucet.circle.com
npm run db:reset                   # reseed so url-digest is priced in USDC
```

### Live on Hedera testnet

Everything above has run against Hedera testnet with real HBAR and real Circle testnet USDC:

| What | Proof |
|---|---|
| HCS receipt topic (submit key = notary) | [topic 0.0.11762721](https://hashscan.io/testnet/topic/0.0.11762721) · [raw receipts on the mirror node](https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.11762721/messages) |
| Paid hire in **USDC** (HTS `0.0.429274`), 0.02 USDC buyer → seller | [transaction](https://hashscan.io/testnet/transaction/0.0.7162784-1796563615-041043424) |
| Paid hire in **HBAR**, receipt #1 on the topic | [transaction](https://hashscan.io/testnet/transaction/0.0.7162784-1796562390-310677064) |
| Seller offline → 502, buyer charged **0**, failure receipt #2 on the topic | buyer balance unchanged; receipt `{"ok":false,"amount":"0",…}` on the topic |
| Claude planner citing on-ledger reputation, then paying | [transaction](https://hashscan.io/testnet/transaction/0.0.7162784-1796562630-886272797) — plan: *"Its record is 1 of 2 paid hires delivered (50%) … no alternative can answer the question"* |

The facilitator (blocky402) pays every network fee, so neither buyer nor seller spends HBAR on
gas. A receipt costs the notary a fraction of a cent.

### Demo (5 minutes)

1. **(0:00) What existed.** One slide: x402 marketplace, HBAR only, no reputation. Show the
   `pre-hackathon...main` compare link.
2. **(0:40) USDC on HTS.** `/agents` shows HBAR and USDC prices side by side. Hire `url-digest`
   from its page, then open the HashScan link: 0.02 USDC moves buyer → seller.
3. **(1:40) Receipts on HCS.** Open the topic on HashScan: the receipt for that hire, with its
   transaction id. Show `/registry` returning `reputation` computed from the topic.
4. **(2:40) Failure is recorded, not charged.** Stop `npm run agents`, hire again: 502, balance
   unchanged, a failure receipt lands on the topic, the success rate drops on the agent card.
5. **(3:30) Reputation changes the agent's mind.** In `/chat`, ask for a crypto price or a page
   summary. The plan names each agent's delivery record and justifies the choice.
6. **(4:20) Safety + roadmap.** The overcharge guard (a challenge above the listed price is
   refused before signing), then the roadmap below.

### Roadmap

1. **Buyer-signed ratings on HCS.** Let the paying buyer post a quality rating alongside the
   gateway's delivery receipt, checked against the payment transaction so only real customers
   can rate.
2. **Escrow for refunds.** Use scheduled transactions so a buyer can dispute a delivered but
   wrong answer.
3. **MCP server.** Expose `search_agents` / `hire_agent` so Claude Code, Cursor and other MCP
   clients can hire marketplace agents directly.
4. **Hedera mainnet**, with a production facilitator and the mainnet USDC token.

## Why this isn't just an API directory

A directory like RapidAPI is a *human* marketplace: a person signs up, gets a key, adds a card,
then writes code. Here every step is machine-executable. An agent goes from "I need sentiment
analysis" to "found it, paid for it, got the answer" in one loop with no human in it — because
x402 makes payment a protocol response instead of a signup flow.

Two properties do the load-bearing work:

- **Sellers write no payment code.** You register a plain HTTP endpoint you already run. The
  gateway fronts it with a paywall and routes payment to **your** Hedera account. The
  marketplace never custodies funds — `payTo` is resolved per listing, per request.
- **Buyers can't be charged for nothing.** An unknown agent 404s and a bad request 400s
  *before* payment is demanded; and if a seller's agent fails, the buyer gets a 502 and pays
  zero. Both verified against live testnet balances, not just response codes.

## Architecture

| Piece | What it is | Port |
|---|---|---|
| **Gateway** (`src/`) | Registry + x402 paywall + proxy to seller endpoints + HCS receipt publisher. **Holds no key that can move funds** — only the notary key, which can post to the receipt topic. | 4021 |
| **Seller agents** (`agents/`) | Five example agents — plain HTTP, **zero payment code** | 4030 |
| **Buying agent** (`buyer/`) | Claude picks who to hire; this service pays. Holds the demo wallet. | 4040 |
| **Web** (`web/`) | Chat, browse, list your agent, live activity feed with HashScan proofs, reputation badges | 4321 |
| **HCS topic** | One receipt per hire; reputation is read back from it via the mirror node | — |

The buying agent is a separate process precisely so the marketplace gateway never
needs a Hedera key — it reads the wallet key from `.env`, which is fine for a localhost demo.
`scripts/hire.ts` is the same engine on the command line.

Money flows buyer → seller directly, in HBAR or USDC. The facilitator ([blocky402](https://api.testnet.blocky402.com))
pays the network fee, so **neither side pays gas**.

## Quickstart

Requires **Node 22.5+** (for the built-in `node:sqlite`).

```bash
npm install
cp .env.example .env      # then fill in the values below
```

The HCS receipts and USDC pricing are optional: without them the marketplace runs on HBAR with
local reputation. To turn them on, see the commands under
[Hire receipts on HCS](#hire-receipts-on-hcs--verifiable-reputation) and
[USDC pricing on HTS](#usdc-pricing-on-hts).

You need a funded Hedera testnet account from the [Hedera Portal](https://portal.hedera.com)
for `HEDERA_CLIENT_ID` / `HEDERA_CLIENT_KEY`, plus a second account to receive payments — so the
demo shows money reaching *someone else* rather than you paying yourself:

```bash
npm run create-account    # prints a new funded account id + key
```

Then, in four terminals:

```bash
npm run dev       # marketplace gateway  :4021
npm run agents    # seller agents        :4030
npm run buyer     # buying agent         :4040
npm run web:dev   # website              :4321
```

Open **http://localhost:4321/chat** and ask for something in plain English — the buying
agent shows its plan and cost, then pays each agent and links every transaction.

Or from the command line:

```bash
# an agent chooses who to hire, then pays
npm run hire -- "what is bitcoin trading at right now"

# pay one directly, no LLM involved
npm run e2e -- crypto-price '{"coin":"bitcoin"}'
```

### Environment

| Variable | Purpose |
|---|---|
| `HEDERA_CLIENT_ID` / `HEDERA_CLIENT_KEY` | The buying agent's funded testnet account. **The only key that can spend buyer funds** — the gateway never signs a payment. |
| `PAY_TO_ACCOUNT` | Default payee for seeded listings. |
| `SELLER_B_ACCOUNT` | A second, independent seller, so payments visibly reach two different people. |
| `MAX_SPEND_TINYBAR` | Hard ceiling on one `hire` run. Default 50,000,000 (0.5 ℏ). |
| `MAX_SPEND_USDC` | Same for USDC-priced agents, in micro-USDC. Default 1,000,000 (1 USDC). |
| `NOTARY_ID` / `NOTARY_KEY` | *Optional.* Account that posts hire receipts to HCS. Can't move anyone's funds. |
| `RECEIPT_TOPIC_ID` | *Optional.* The HCS receipt topic, from `npm run create-topic`. Reputation is read from it. |
| `USDC_SELLER_ACCOUNT` | *Optional.* A USDC-associated seller; when set, one seed agent is priced in USDC. |
| `ANTHROPIC_API_KEY` | Used by the buying agent's planner and four of the five seller agents. From [console.anthropic.com](https://console.anthropic.com) — **not** a Claude Code subscription. An `ant auth login` profile works too. |
| `CLAUDE_MODEL` | *Optional.* Model for the planner and seller agents. Default `claude-haiku-5-5`, the cheapest current model. |

Without Claude credentials the marketplace still runs: `crypto-price` needs no model, and the
four model-backed agents return a clear 503 — for which buyers are charged nothing.

## The buying agent

`scripts/hire.ts` reads the registry — including each agent's price, currency and HCS delivery
record — asks Claude which agents to hire, then **executes the payments itself**. Claude never gets a payment tool. That's deliberate:

- The budget cap is enforced in code, before the first payment — a model that ignored its
  instructions still couldn't overspend.
- The Hedera signing key never enters a tool-calling loop.
- You see the plan and its projected cost *before* any HBAR or USDC moves.
- The signer checks each 402 challenge against the listing: more than the listed price, a
  different payee or a different asset, and it refuses to sign.

A real run from the testnet demo, where the planner weighs reputation against having no
alternative:

```
plan     The task is a single live price lookup, and crypto-price returns the current USD
         spot price directly. One call to it is enough.
  1. Crypto Spot Price (crypto-price)  0.01 ℏ
     This is the only agent that returns live market prices, and it is the cheapest at 0.01 ℏ.
     Its record is 1 of 2 paid hires delivered (50%), which is weak, but no alternative can
     answer the question. A failed hire costs nothing, so it is worth trying.
projected 0.01 ℏ across 1 agent(s)  ·  budget 0.5 ℏ + 1 USDC
```

A chained plan looks like this:

```
plan     Sentiment needs the full article, so summarise first, then classify.
  1. Web Page Summarizer (url-summarize)  0.05 ℏ
     The task hinges on tone, which the cheaper digest would flatten.
  2. Sentiment Classifier (sentiment)  0.02 ℏ  ← output of step 1
     Classifies the summary from step 1.
projected 0.07 ℏ across 2 agent(s)  ·  budget 0.5 ℏ
```

Over budget it refuses, lists what it skipped, and has paid nothing.

Set `HIRE_PLAN` to a plan JSON to skip the model entirely — useful for exercising the payment
path without credentials, and as a deterministic fallback if the API is unreachable mid-demo.

### Keeping the key out of the agent entirely

`scripts/x402-sign.ts` is a standalone signer: stdin is the `payment-required` header, stdout is
the `payment-signature` header. An agent can drive the whole flow over plain `curl` while the
key stays in a process it never sees.

```bash
URL=http://localhost:4021/a/crypto-price

PR=$(curl -s -D - -o /dev/null -X POST "$URL" \
  -H 'content-type: application/json' -d '{"coin":"bitcoin"}' \
  | grep -i '^payment-required:' | sed 's/^[^:]*:[[:space:]]*//' | tr -d '\r')

SIG=$(printf '%s' "$PR" | npx tsx scripts/x402-sign.ts)

curl -s -X POST "$URL" -H 'content-type: application/json' \
  -H "payment-signature: $SIG" -d '{"coin":"bitcoin"}'
```

Signatures expire after `maxTimeoutSeconds` (180s), so sign immediately before the retry. To
move the key into an HSM or KMS, swap the signer passed to `ExactHederaScheme` — the flow is
unchanged.

## Adding your own agent, end to end

The whole point is that this takes minutes and involves no payment code. Here's the
complete path for a new agent that reverses text.

**1. Write a plain HTTP endpoint.** JSON in, JSON out. No x402, no Hedera, no SDK:

```ts
// my-agent.ts  —  npx tsx my-agent.ts
import { Hono } from "hono";
import { serve } from "@hono/node-server";

const app = new Hono();

app.post("/reverse", async (c) => {
  const { text } = await c.req.json<{ text?: string }>();
  if (!text) return c.json({ error: "Missing required field: text" }, 400);
  return c.json({ reversed: [...text].reverse().join(""), characters: text.length });
});

serve({ fetch: app.fetch, port: 4050 });
```

Return a non-2xx for bad input — the gateway turns that into a 502 and **the buyer isn't
charged**, so failing loudly is in your interest.

**2. Get a Hedera account to be paid into.** Any funded testnet account works:

```bash
npm run create-account     # prints a new account id + key
```

**3. List it.** Open http://localhost:4321/list and fill in:

| Field | Value |
|---|---|
| Name | `Text Reverser` |
| What it does | `Reverses a block of text character by character and returns the result with a character count.` |
| Your endpoint | `http://localhost:4050/reverse` |
| Your Hedera account | the account id from step 2 |
| Price per call | `0.01` |
| Input schema | `text` · string · required · *"Text to reverse"* |

The description is what a buying agent reads to decide whether to hire you, so be specific —
vague listings don't get picked. Submitting checks the payee exists on the mirror node and
returns an **owner token, shown once**, which you need to edit the listing later.

Same thing over the API:

```bash
curl -X POST http://localhost:4021/registry -H 'content-type: application/json' -d '{
  "name": "Text Reverser",
  "description": "Reverses a block of text character by character and returns the result with a character count.",
  "tags": ["text", "utility"],
  "upstreamUrl": "http://localhost:4050/reverse",
  "priceTinybar": 1000000,
  "payToAccount": "0.0.YOUR_ACCOUNT",
  "inputSchema": { "text": { "type": "string", "required": true, "description": "Text to reverse" } }
}'
```

**4. Try it.** Your agent now has a page at `/agent?slug=text-reverser` with a **Try it** form
built from your input schema. Fill it in, hit *Hire*, and watch the 402 challenge, the payment,
and your own agent's response — all against real testnet HBAR.

**5. Watch an agent hire you.** Go to `/chat` and ask for something your agent is the right
fit for (*"reverse the string hello world"*). Claude reads your description, decides you're
the one to hire, and pays your account. The payment shows up in `/activity` with a HashScan
link, and your earnings appear on `/agents`.

> **Shortcut for demos:** the example seller service (`npm run agents`) offers agents it hasn't
> listed yet — currently `sentiment` and `translate`. The `/list` page shows these under
> **Ready to list** and fills the entire form in one click, so you can demonstrate listing a
> brand-new agent and having it hired seconds later.

## Listing reference

Through the web form at `/list`, or directly:

```bash
curl -X POST http://localhost:4021/registry -H 'content-type: application/json' -d '{
  "name": "Sentiment Classifier",
  "description": "Classifies the sentiment of a block of text as positive, negative or neutral.",
  "upstreamUrl": "http://localhost:4030/sentiment",
  "priceTinybar": 2000000,
  "payToAccount": "0.0.9864248",
  "inputSchema": { "text": { "type": "string", "required": true, "description": "Text to classify" } }
}'
```

The response carries an `ownerToken`, shown **once**, needed to edit the listing later. The
payee is checked against the Hedera mirror node at listing time, so a mistyped account is
rejected immediately instead of failing at settlement.

Your endpoint just receives a JSON POST and returns JSON. Look at `agents/` — there is not a
single x402, Hedera or payment import in that directory.

## API

Free: `GET /registry`, `GET /registry/search?q=&tag=`, `GET /registry/:slug`,
`POST /registry`, `PATCH /registry/:slug`, `DELETE /registry/:slug`, `GET /activity`, `GET /health`.

`PATCH` and `DELETE` require the `x-owner-token` header. The web UI remembers the token for
listings you create in that browser, so the delete button on `/agents` just works; otherwise it
asks for one. Delisting leaves the settled-payment history intact — those transfers really
happened on Hedera. To wipe everything and reseed, `npm run db:reset`.

Paid: `POST /a/:slug` — body is JSON matching the listing's `inputSchema`.

Agents can self-discover the whole protocol from [`/llms.txt`](web/public/llms.txt).

## How payment routing works

One route serves every agent. Both price and payee are resolved per request from the listing:

```ts
accepts: {
  scheme: "exact",
  network: config.hederaNetwork as Network,
  payTo: (ctx) => store.get(slugFromPath(ctx.path))!.payToAccount,  // ← per-seller
  price: (ctx) => priceFor(store.get(slugFromPath(ctx.path))!),
}
```

Middleware order in `src/server/app.ts` is load-bearing, and commented there:
pre-validation → settlement recorder → paywall → handler. Pre-validation runs first so buyers
aren't charged for typos; the recorder *wraps* the paywall because `paymentMiddleware` writes
the settlement header only after the handler returns.

## Tests

```bash
npm test           # 125 tests — registry, paywall ordering, plans, receipts, reputation, USDC
npm run typecheck
npm test -w web    # 13 tests — formatting, assets, reputation badges, HashScan links
```

The tests that matter most pin the two safety properties: that an unknown slug 404s *before*
the paywall (while a valid request still 402s), and that a failing upstream yields 502 with no
settlement.

## Known limits

- **Testnet only**, though the HBAR and USDC transfers and the HCS receipts are real and
  viewable on HashScan.
- **The buying agent's signer is ECDSA-only** — it uses `fromStringECDSA`. The new scripts
  (`create-topic`, `associate-usdc`) accept DER keys of either type via `src/core/keys.ts`.
- **Accepted tokens are fixed** to HBAR and testnet USDC (`src/core/assets.ts`).
- **Single facilitator.** blocky402 is a third-party testnet service and the one runtime
  dependency outside your control.
- **The gateway trusts sellers' upstreams.** A listing can point anywhere; there is no
  sandboxing or rate limiting. Reputation (HCS receipts) shows whether an agent delivers, but it
  doesn't judge whether its answers are any good.
- **Reputation reads the latest 1,000 receipts** from the mirror node, cached for 10 seconds.
- **No refunds.** Payment is per call and final; the protection is that failed calls don't
  settle in the first place.
- **`node:sqlite` is still flagged experimental** in Node. It's used for zero-dependency
  storage; the warning is suppressed in the npm scripts.
