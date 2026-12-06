// Associates an account with testnet USDC, so it can pay for or be paid by
// USDC-priced agents. Hedera requires this before any HTS token transfer, and
// both sides of an x402 USDC payment need it.
//
//   npm run associate-usdc                         # the buyer wallet in .env
//   npm run associate-usdc -- 0.0.1234 <privateKey>  # any other account
import "dotenv/config";
import { AccountId, Client, TokenAssociateTransaction, TokenId } from "@hiero-ledger/sdk";
import { parsePrivateKey } from "../src/core/keys.js";
import { USDC_TESTNET } from "../src/core/assets.js";

const [argId, argKey] = process.argv.slice(2);
const accountIdText = argId ?? process.env["HEDERA_CLIENT_ID"];
const keyText = argKey ?? process.env["HEDERA_CLIENT_KEY"];
if (!accountIdText || !keyText) {
    console.error("usage: npm run associate-usdc [-- <accountId> <privateKey>]  (defaults to HEDERA_CLIENT_ID/KEY)");
    process.exit(1);
}

const mirror = process.env["MIRROR_NODE_URL"] ?? "https://testnet.mirrornode.hedera.com";
const accountId = AccountId.fromString(accountIdText);
const key = parsePrivateKey(keyText);

// Checks for a real association, not just auto-association slots: Circle's
// faucet only sends to accounts that are already associated with the token.
const existing = await fetch(
    `${mirror.replace(/\/$/, "")}/api/v1/accounts/${accountIdText}/tokens?token.id=${USDC_TESTNET}`,
).then((r) => (r.ok ? (r.json() as Promise<{ tokens: unknown[] }>) : { tokens: [] }));

if (existing.tokens.length > 0) {
    console.log(`${accountIdText} is already associated with USDC (${USDC_TESTNET}) — nothing to do.`);
} else {
    const client = Client.forTestnet().setOperator(accountId, key);
    const tx = await new TokenAssociateTransaction()
        .setAccountId(accountId)
        .setTokenIds([TokenId.fromString(USDC_TESTNET)])
        .execute(client);
    const receipt = await tx.getReceipt(client);
    console.log(`associated ${accountIdText} with USDC (${USDC_TESTNET}): ${receipt.status.toString()}`);
    client.close();
}

console.log("Get testnet USDC at https://faucet.circle.com (choose Hedera testnet).");
