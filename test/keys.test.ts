import { describe, it, expect } from "vitest";
import { PrivateKey } from "@hiero-ledger/sdk";
import { parsePrivateKey } from "../src/core/keys.js";

describe("parsePrivateKey", () => {
    it("reads a raw hex key as ECDSA", () => {
        const key = PrivateKey.generateECDSA();
        expect(parsePrivateKey(key.toStringRaw()).publicKey.toStringRaw()).toBe(key.publicKey.toStringRaw());
        expect(parsePrivateKey(`0x${key.toStringRaw()}`).publicKey.toStringRaw()).toBe(
            key.publicKey.toStringRaw(),
        );
    });

    it("reads DER keys of either type", () => {
        const ecdsa = PrivateKey.generateECDSA();
        const ed = PrivateKey.generateED25519();
        expect(parsePrivateKey(ecdsa.toStringDer()).publicKey.toStringRaw()).toBe(ecdsa.publicKey.toStringRaw());
        expect(parsePrivateKey(ed.toStringDer()).publicKey.toStringRaw()).toBe(ed.publicKey.toStringRaw());
    });
});
