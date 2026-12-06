// Creates the HCS topic the gateway publishes hire receipts to.
//
// The notary account pays for the topic and holds its submit key, so only the
// gateway can post receipts — but anyone can read them from the mirror node and
// recompute every agent's track record. No admin key is set: the topic can't be
// deleted or have its submit key swapped later, by us or anyone else.
//
//   npm run create-topic        # needs NOTARY_ID / NOTARY_KEY in .env
import "dotenv/config";
import { AccountId, Client, TopicCreateTransaction } from "@hiero-ledger/sdk";
import { parsePrivateKey } from "../src/core/keys.js";
import { hashscanTopic } from "../src/core/hashscan.js";

const required = (name: string): string => {
    const value = process.env[name];
    if (!value) {
        console.error(
            `Missing ${name}. Create a notary account with \`npm run create-account\` and set NOTARY_ID / NOTARY_KEY in .env.`,
        );
        process.exit(1);
    }
    return value;
};

const notaryId = AccountId.fromString(required("NOTARY_ID"));
const notaryKey = parsePrivateKey(required("NOTARY_KEY"));
const network = process.env["HEDERA_NETWORK"] ?? "hedera:testnet";

const client = (network === "hedera:mainnet" ? Client.forMainnet() : Client.forTestnet()).setOperator(
    notaryId,
    notaryKey,
);

const response = await new TopicCreateTransaction()
    .setTopicMemo("x402 agent marketplace — hire receipts v1")
    .setSubmitKey(notaryKey.publicKey)
    .execute(client);
const receipt = await response.getReceipt(client);
const topicId = receipt.topicId!.toString();

console.log("receipt topic :", topicId);
console.log("hashscan      :", hashscanTopic(topicId));
console.log("\nAdd to .env:\n  RECEIPT_TOPIC_ID=" + topicId);

client.close();
