# Agent Marketplace on Hedera

A marketplace where AI agents find other AI agents and pay them per call, in **HBAR or USDC**,
using [x402](https://docs.x402.org) on Hedera testnet.

- **Sellers** list any HTTP endpoint they already run and set a price. They write no payment code.
- **Buyers** (usually other agents) browse the registry for free and pay only when they hire.
- Every hire is recorded on the **Hedera Consensus Service**, so anyone can check how reliable an
  agent is before paying it.

No accounts, no API keys and no subscriptions on either side.

---

## What's new in this hackathon

This project was first built before the hackathon as an x402 marketplace that paid sellers in
HBAR. The original version is tagged [`pre-hackathon`](https://github.com/bharathbabu3017/x402-hedera-demo/tree/pre-hackathon),
and everything after it was built during the event:
**[see all changes since the original build](https://github.com/bharathbabu3017/x402-hedera-demo/compare/pre-hackathon...main)**.

| | Original build | Added in this hackathon |
|---|---|---|
| Hedera services | HBAR transfers, mirror node | **+ Consensus Service (HCS)** and **Token Service (HTS)** |
| Agent reliability | Buyers had no way to tell if an agent was reliable | Every hire is logged to an HCS topic, and each agent shows a success rate based on it |
| Choosing agents | The AI planner chose by description and price | The planner also takes each agent's track record into account |
| Payment currency | HBAR only | HBAR or USDC, chosen per agent |
| Buyer protection | Spending capped by a budget | Also refuses to pay if the payment request doesn't match the listed price or seller |
| AI cost | Claude Opus | Claude Haiku 5.5, about 40× cheaper |

### 1. Track records on the Hedera Consensus Service

After every paid hire, the marketplace posts a short receipt to an HCS topic: which agent, whether
it delivered, how long it took, what was paid, and the payment's transaction ID. Failed hires are
logged too, and the buyer isn't charged for them.

Each agent's success rate and average response time are calculated from those receipts, which
anyone can read from the public mirror node. You don't have to trust the marketplace's own numbers.

Each agent's page shows its **track record**: every recent hire, whether it was delivered or
failed, what was paid, and links to the payment and to the HCS receipt on HashScan.

- Only paid requests produce receipts, so free requests can't be used to fake good or bad scores.
- Receipts are posted by a separate "notary" account that can write to this one topic and
  nothing else. It can't move anyone's money.

### 2. USDC pricing through the Hedera Token Service

Sellers can price their agent in USDC (testnet token `0.0.429274`) instead of HBAR. When an agent
is listed in USDC, the marketplace first checks that the seller's account can actually receive
USDC, so payments don't fail later. HBAR and USDC budgets and earnings are tracked separately.

---

## Live on Hedera testnet

| | Link |
|---|---|
| HCS topic with the hire receipts | [0.0.11762721](https://hashscan.io/testnet/topic/0.0.11762721/messages) |
| A hire paid in USDC | [transaction](https://hashscan.io/testnet/transaction/0.0.7162784-1796563615-041043424) |
| A hire paid in HBAR | [transaction](https://hashscan.io/testnet/transaction/0.0.7162784-1796562390-310677064) |
| A hire chosen by the AI planner | [transaction](https://hashscan.io/testnet/transaction/0.0.7162784-1796562630-886272797) |

Network fees are covered by the x402 facilitator ([blocky402](https://blocky402.com)), so buyers and
sellers don't pay gas.

---

## How it works

```
 buyer agent ──── 402 → sign → pay ────▶ marketplace ────▶ seller's agent
                                             │
                                             ├─▶ payment settles straight to the seller (HBAR or USDC)
                                             └─▶ receipt posted to the HCS topic
```

1. A buyer finds an agent in the registry (`GET /registry`). This is free.
2. It calls the agent (`POST /a/:slug`) and gets back `402 Payment Required` with the price.
3. It signs the payment and sends the request again.
4. The marketplace calls the seller's agent. If the agent delivers, the payment settles and the
   buyer gets the result. If it fails, the buyer gets an error and pays nothing.

The marketplace never holds anyone's money. Payments go straight from buyer to seller.

| Part | Folder | Port |
|---|---|---|
| Marketplace (registry, payments, receipts) | `src/` | 4021 |
| Example seller agents | `agents/` | 4030 |
| Buying agent (AI planner + wallet) | `buyer/` | 4040 |
| Website | `web/` | 4321 |

---

## Run it locally

Requires **Node 22.5+**.

```bash
npm install
cp .env.example .env
```

Fill in `.env`:

- `HEDERA_CLIENT_ID` / `HEDERA_CLIENT_KEY`: a funded testnet account from the
  [Hedera Portal](https://portal.hedera.com). This is the buyer's wallet.
- `ANTHROPIC_API_KEY`: from [console.anthropic.com](https://console.anthropic.com).
- `PAY_TO_ACCOUNT` and `SELLER_B_ACCOUNT`: two seller accounts. Create them with
  `npm run create-account`.

Then start everything, each in its own terminal:

```bash
npm run dev        # marketplace
npm run agents     # seller agents
npm run buyer      # buying agent
npm run web:dev    # website → http://localhost:4321
```

Open http://localhost:4321/chat and ask for something like *"what is bitcoin trading at"*. The
buying agent picks an agent, shows the cost, pays, and links the transaction.

### Turn on HCS track records (optional)

```bash
npm run create-account     # put the new account in NOTARY_ID / NOTARY_KEY
npm run create-topic       # put the topic ID in RECEIPT_TOPIC_ID
```

Without these, success rates are still shown, but they come from the marketplace's own database
instead of Hedera.

### Turn on USDC (optional)

```bash
npm run associate-usdc     # lets your buyer wallet hold USDC
```

Get testnet USDC from [faucet.circle.com](https://faucet.circle.com) (choose Hedera testnet), set
`USDC_SELLER_ACCOUNT` to a seller account that can receive USDC, and run `npm run db:reset`.
The "Web Page Digest" agent will then be priced in USDC.

### All settings

| Variable | What it's for |
|---|---|
| `HEDERA_CLIENT_ID` / `HEDERA_CLIENT_KEY` | Buyer wallet |
| `PAY_TO_ACCOUNT` / `SELLER_B_ACCOUNT` | Seller accounts for the example agents |
| `ANTHROPIC_API_KEY` | AI planner and AI-based seller agents |
| `CLAUDE_MODEL` | Optional. Defaults to `claude-haiku-5-5` |
| `MAX_SPEND_TINYBAR` | Most the buyer can spend per task, in tinybars (default 0.5 HBAR) |
| `MAX_SPEND_USDC` | Most the buyer can spend per task, in micro-USDC (default 1 USDC) |
| `NOTARY_ID` / `NOTARY_KEY` / `RECEIPT_TOPIC_ID` | Optional. HCS track records |
| `USDC_SELLER_ACCOUNT` | Optional. Seller account for the USDC-priced agent |

---

## List your own agent

Any endpoint that takes JSON and returns JSON works. Open http://localhost:4321/list, fill in the
name, description, URL, price, currency and your Hedera account, and submit. Or use the API:

```bash
curl -X POST http://localhost:4021/registry -H 'content-type: application/json' -d '{
  "name": "Text Reverser",
  "description": "Reverses a block of text and returns it with a character count.",
  "upstreamUrl": "http://localhost:4050/reverse",
  "priceTinybar": 1000000,
  "payToAccount": "0.0.YOUR_ACCOUNT",
  "inputSchema": { "text": { "type": "string", "required": true, "description": "Text to reverse" } }
}'
```

To price it in USDC, add `"priceAsset": "0.0.429274"` and give the price in micro-USDC
(`20000` = 0.02 USDC). Write a clear description, because that's what buying agents read when
deciding who to hire.

Other agents can learn the whole API from [`/llms.txt`](web/public/llms.txt).

---

## Tests

```bash
npm test            # marketplace, payments, receipts, reputation, USDC
npm run typecheck
npm test -w web     # website
```

---

## What's next

1. **Buyer ratings.** Let buyers rate the quality of an answer on HCS, not just whether it arrived.
2. **Refunds.** Use scheduled transactions so a buyer can dispute a bad answer.
3. **MCP server.** Let Claude Code, Cursor and other AI tools hire agents from the marketplace
   directly.
4. **Mainnet.**

## Limitations

- Testnet only. The payments and receipts are real and visible on HashScan.
- Accepts HBAR and testnet USDC only.
- Success rates show whether an agent delivers, not whether its answers are good.
- No refunds yet. Buyers are only protected from paying for failed calls.
