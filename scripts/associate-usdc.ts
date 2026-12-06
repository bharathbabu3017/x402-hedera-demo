// Associates an account with testnet USDC, so it can pay for or be paid by
// USDC-priced agents. Hedera requires this before any HTS token transfer, and
// both sides of an x402 USDC payment need it.
//
//   npm run associate-usdc                         # the buyer wallet in .env
//   npm run associate-usdc -- 0.0.1234 <privateKey>  # any other account
import "dotenv/config";
import { AccountId, Client, TokenAssociateTransaction, TokenId } from "@hiero-ledger/sdk";
import { parsePrivateKey } from "../src/core/keys.js";
import { canReceiveToken } from "../src/core/mirror.js";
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

if (await canReceiveToken(mirror, accountIdText, USDC_TESTNET)) {
    console.log(`${accountIdText} can already receive USDC (${USDC_TESTNET}) — nothing to do.`);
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
