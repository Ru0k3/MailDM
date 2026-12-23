import { createCipheriv, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  credentialFingerprint,
  decryptCredential,
  encryptCredential,
  isCredentialEncryptionConfigured,
  sha256,
} from "./maildmCrypto";

const KEY_A = Buffer.alloc(32, 11).toString("base64");
const KEY_B = Buffer.alloc(32, 22).toString("base64");
const savedCurrent = process.env.CREDENTIAL_ENCRYPTION_KEY;
const savedPrevious = process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS;

afterEach(() => {
  if (savedCurrent === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY;
  else process.env.CREDENTIAL_ENCRYPTION_KEY = savedCurrent;
  if (savedPrevious === undefined)
    delete process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS;
  else process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS = savedPrevious;
});

function useKeys(current: string | undefined, previous?: string) {
  if (current === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY;
  else process.env.CREDENTIAL_ENCRYPTION_KEY = current;
  if (previous === undefined)
    delete process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS;
  else process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS = previous;
}

describe("credential crypto v2 (coverage edges)", () => {
  it("round-trips unicode and long plaintexts; ciphertext is non-deterministic", () => {
    useKeys(KEY_A);
    const plaintext = `ключ-🔑-${"x".repeat(5000)}`;
    const first = encryptCredential(plaintext, {
      purpose: "ai-key",
      ownerId: 42,
    });
    const second = encryptCredential(plaintext, {
      purpose: "ai-key",
      ownerId: 42,
    });
    expect(first).not.toBe(second); // fresh IV per value
    expect(first.startsWith("v2.")).toBe(true);
    expect(first.split(".")).toHaveLength(6);
    expect(decryptCredential(first, { purpose: "ai-key", ownerId: 42 })).toBe(
      plaintext
    );
    // Unbound (legacy call-site) decryption still works via stored descriptor.
    expect(decryptCredential(first)).toBe(plaintext);
  });

  it("rejects empty plaintext and empty/invalid contexts", () => {
    useKeys(KEY_A);
    expect(() => encryptCredential("")).toThrow("empty credential");
    expect(() =>
      encryptCredential("x", { purpose: "!!!", ownerId: 1 })
    ).toThrow("requires a purpose and owner id");
    expect(() =>
      encryptCredential("x", { purpose: "ai-key", ownerId: "!!!" })
    ).toThrow("requires a purpose and owner id");
  });

  it("detects tampering in every segment", () => {
    useKeys(KEY_A);
    const payload = encryptCredential("secret-value", {
      purpose: "gmail",
      ownerId: 7,
    });
    const parts = payload.split(".");
    const flip = (segment: string) =>
      (segment[0] === "A" ? "B" : "A") + segment.slice(1);
    // kid, aad, iv, tag, ciphertext — each mutation must be rejected.
    for (let i = 1; i < parts.length; i += 1) {
      const mutated = [...parts];
      mutated[i] = flip(mutated[i]);
      expect(() => decryptCredential(mutated.join("."))).toThrow();
    }
    expect(() => decryptCredential(parts.slice(0, 5).join("."))).toThrow(
      "invalid format"
    );
    expect(() => decryptCredential(`${payload}.extra`)).toThrow(
      "invalid format"
    );
    expect(() => decryptCredential("v3.aaaa.bbbb.cccc.dddd.eeee")).toThrow(
      "invalid format"
    );
    expect(() => decryptCredential("")).toThrow("invalid format");
    expect(() =>
      decryptCredential("v2.nothexkid0.aaaa.bbbb.cccc.dddd")
    ).toThrow("invalid format");
  });

  it("rejects a payload encrypted under an unknown key, accepts it as previous", () => {
    useKeys(KEY_B);
    const payload = encryptCredential("rotated-secret");
    useKeys(KEY_A);
    expect(() => decryptCredential(payload)).toThrow("unknown key");
    useKeys(KEY_A, KEY_B);
    expect(decryptCredential(payload)).toBe("rotated-secret");
    // New writes use the current key: dropping _PREVIOUS keeps them readable.
    const fresh = encryptCredential("fresh-secret");
    useKeys(KEY_A);
    expect(decryptCredential(fresh)).toBe("fresh-secret");
  });

  it("still decrypts legacy v1 payloads with current or previous key only", () => {
    const makeV1 = (keyB64: string, plaintext: string) => {
      const iv = randomBytes(12);
      const cipher = createCipheriv(
        "aes-256-gcm",
        Buffer.from(keyB64, "base64"),
        iv
      );
      const ciphertext = Buffer.concat([
        cipher.update(plaintext, "utf8"),
        cipher.final(),
      ]);
      return [
        "v1",
        iv.toString("base64url"),
        cipher.getAuthTag().toString("base64url"),
        ciphertext.toString("base64url"),
      ].join(".");
    };
    const legacy = makeV1(KEY_B, "legacy-token");
    useKeys(KEY_B);
    expect(decryptCredential(legacy)).toBe("legacy-token");
    useKeys(KEY_A, KEY_B);
    expect(decryptCredential(legacy)).toBe("legacy-token");
    useKeys(KEY_A);
    expect(() => decryptCredential(legacy)).toThrow();
    expect(() => decryptCredential("v1.only.two")).toThrow("invalid format");
  });

  it("fails closed on missing, short, or non-canonical keys", () => {
    useKeys(undefined);
    expect(isCredentialEncryptionConfigured()).toBe(false);
    expect(() => encryptCredential("x")).toThrow("CREDENTIAL_ENCRYPTION_KEY");
    useKeys(Buffer.alloc(31).toString("base64"));
    expect(isCredentialEncryptionConfigured()).toBe(false);
    useKeys(`${KEY_A} `); // trailing junk is not canonical base64
    expect(isCredentialEncryptionConfigured()).toBe(false);
    useKeys(KEY_A, "bogus-previous");
    expect(() => decryptCredential(encryptCredential("x"))).toThrow(
      "CREDENTIAL_ENCRYPTION_KEY_PREVIOUS"
    );
    useKeys(KEY_A);
    expect(isCredentialEncryptionConfigured()).toBe(true);
  });

  it("sha256 is the plain digest; fingerprints are keyed and context-bound", () => {
    useKeys(KEY_A);
    expect(sha256("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    );
    const fp = credentialFingerprint("api-key", {
      purpose: "ai-key",
      ownerId: 1,
    });
    expect(fp).toHaveLength(24);
    expect(fp).not.toBe(sha256("api-key").slice(0, 24));
    expect(
      credentialFingerprint("api-key", { purpose: "ai-key", ownerId: 2 })
    ).not.toBe(fp);
    expect(
      credentialFingerprint("api-key", { purpose: "gmail", ownerId: 1 })
    ).not.toBe(fp);
    expect(
      credentialFingerprint("api-key", { purpose: "ai-key", ownerId: 1 })
    ).toBe(fp);
    useKeys(KEY_B);
    expect(
      credentialFingerprint("api-key", { purpose: "ai-key", ownerId: 1 })
    ).not.toBe(fp);
  });
});
