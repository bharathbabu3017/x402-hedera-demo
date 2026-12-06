import { PrivateKey } from "@hiero-ledger/sdk";

/**
 * DER-encoded keys say what they are; a raw 32-byte hex key doesn't. This
 * project's accounts are ECDSA (the Portal default and what
 * `create-seller-account` generates), so raw hex is read as ECDSA.
 */
export const parsePrivateKey = (key: string): PrivateKey => {
    const hex = key.trim().replace(/^0x/, "");
    return hex.length > 64 ? PrivateKey.fromStringDer(hex) : PrivateKey.fromStringECDSA(hex);
};
