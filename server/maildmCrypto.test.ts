import { createCipheriv, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  credentialFingerprint,
  decryptCredential,
  encryptCredential,
  isCredentialEncryptionConfigured,
  sha256,
} from "./maildmCrypto";

const originalKey = process.env.CREDENTIAL_ENCRYPTION_KEY;
const originalPrevious = process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS;

afterEach(() => {
  if (originalKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY;
  else process.env.CREDENTIAL_ENCRYPTION_KEY = originalKey;
  if (originalPrevious === undefined)
    delete process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS;
  else process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS = originalPrevious;
});

describe("MailDM credential encryption", () => {
  it("writes v2 ciphertext with key id and AAD, and round-trips", () => {
    process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    const plaintext = "private-provider-key-123";
    const ciphertext = encryptCredential(plaintext, {
      purpose: "ai-key:openai",
      ownerId: 7,
    });
    expect(ciphertext).not.toContain(plaintext);
    expect(ciphertext.split(".")).toHaveLength(6);
    expect(ciphertext.startsWith("v2.")).toBe(true);
    expect(
      decryptCredential(ciphertext, { purpose: "ai-key:openai", ownerId: 7 })
    ).toBe(plaintext);
    // Unique IVs: same plaintext encrypts differently every time.
    expect(
      encryptCredential(plaintext, { purpose: "ai-key:openai", ownerId: 7 })
    ).not.toBe(ciphertext);
  });

  it("rejects a transplanted ciphertext under another owner or purpose", () => {
    process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    const ciphertext = encryptCredential("secret", {
      purpose: "ai-key:openai",
      ownerId: 7,
    });
    expect(() =>
      decryptCredential(ciphertext, { purpose: "ai-key:openai", ownerId: 8 })
    ).toThrow("does not belong");
    expect(() =>
      decryptCredential(ciphertext, { purpose: "gmail-refresh", ownerId: 7 })
    ).toThrow("does not belong");
    // Tampering with the stored AAD descriptor breaks GCM authentication.
    const parts = ciphertext.split(".");
    parts[2] = Buffer.from("maildm:v2:ai-key:openai:8").toString("base64url");
    expect(() => decryptCredential(parts.join("."))).toThrow();
  });

  it("decrypts with the previous key after rotation, writes with the new key", () => {
    const oldKey = randomBytes(32).toString("base64");
    process.env.CREDENTIAL_ENCRYPTION_KEY = oldKey;
    delete process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS;
    const oldCiphertext = encryptCredential("old-secret", {
      purpose: "gmail-refresh",
      ownerId: 3,
    });

    process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS = oldKey;
    expect(
      decryptCredential(oldCiphertext, { purpose: "gmail-refresh", ownerId: 3 })
    ).toBe("old-secret");
    const newCiphertext = encryptCredential("new-secret", {
      purpose: "gmail-refresh",
      ownerId: 3,
    });
    expect(newCiphertext.split(".")[1]).not.toBe(oldCiphertext.split(".")[1]);

    delete process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS;
    expect(() => decryptCredential(oldCiphertext)).toThrow("unknown key");
    expect(decryptCredential(newCiphertext)).toBe("new-secret");
  });

  it("still decrypts legacy v1 payloads", () => {
    const key = randomBytes(32);
    process.env.CREDENTIAL_ENCRYPTION_KEY = key.toString("base64");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([
      cipher.update("legacy-secret", "utf8"),
      cipher.final(),
    ]);
    const payload = [
      "v1",
      iv.toString("base64url"),
      cipher.getAuthTag().toString("base64url"),
      ciphertext.toString("base64url"),
    ].join(".");
    expect(decryptCredential(payload)).toBe("legacy-secret");
  });

  it("strictly parses segments, IV and tag lengths", () => {
    process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    const ciphertext = encryptCredential("secret", {
      purpose: "ai-key:nvidia",
      ownerId: 1,
    });
    expect(() => decryptCredential(`${ciphertext}.extra`)).toThrow(
      "invalid format"
    );
    const parts = ciphertext.split(".");
    const truncatedTag = [...parts];
    truncatedTag[4] = Buffer.from(parts[4], "base64url")
      .subarray(0, 8)
      .toString("base64url");
    expect(() => decryptCredential(truncatedTag.join("."))).toThrow(
      "invalid format"
    );
    const shortIv = [...parts];
    shortIv[3] = randomBytes(8).toString("base64url");
    expect(() => decryptCredential(shortIv.join("."))).toThrow(
      "invalid format"
    );
    expect(() => decryptCredential("not-an-encrypted-value")).toThrow(
      "invalid format"
    );
    expect(() => decryptCredential("v9.a.b.c")).toThrow("invalid format");
  });

  it("rejects non-canonical or wrong-size keys", () => {
    process.env.CREDENTIAL_ENCRYPTION_KEY = "not base64!!";
    expect(isCredentialEncryptionConfigured()).toBe(false);
    expect(() => encryptCredential("secret")).toThrow("canonical base64");
    process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(16).toString("base64");
    expect(isCredentialEncryptionConfigured()).toBe(false);
    process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    expect(isCredentialEncryptionConfigured()).toBe(true);
  });

  it("fingerprints are salted HMACs bound to owner and purpose", () => {
    process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    const value = "sk-example";
    const fingerprint = credentialFingerprint(value, {
      purpose: "ai-key:openai",
      ownerId: 7,
    });
    expect(fingerprint).toHaveLength(24);
    expect(fingerprint).not.toBe(sha256(value).slice(0, 24));
    expect(
      credentialFingerprint(value, { purpose: "ai-key:openai", ownerId: 8 })
    ).not.toBe(fingerprint);
    expect(
      credentialFingerprint(value, { purpose: "ai-key:openai", ownerId: 7 })
    ).toBe(fingerprint);
  });
});
