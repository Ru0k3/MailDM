import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
} from "node:crypto";

/**
 * Credential encryption: AES-256-GCM, fresh 96-bit IV per value.
 *
 * v2 payload: `v2.<kid>.<aad>.<iv>.<tag>.<ciphertext>` (base64url segments).
 * - `kid` identifies which key encrypted the value, so keys can rotate:
 *   set the new key as CREDENTIAL_ENCRYPTION_KEY and the old one as
 *   CREDENTIAL_ENCRYPTION_KEY_PREVIOUS; new writes use the new key, old
 *   ciphertexts still decrypt, then drop _PREVIOUS once re-encrypted.
 * - `aad` is the descriptor `maildm:v2:<purpose>:<ownerId>`, bound into the
 *   GCM tag so it cannot be altered. Callers that pass the expected context
 *   to decryptCredential() get transplant protection: a ciphertext copied to
 *   another user/purpose is rejected. Callers passing no context (legacy
 *   call sites) decrypt via the stored descriptor and should migrate.
 * v1 payloads (`v1.<iv>.<tag>.<ciphertext>`, no AAD/kid) still decrypt with
 * the current or previous key so existing rows survive; nothing writes v1.
 */

export type CredentialContext = { purpose: string; ownerId: string | number };

const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;

function parseKey(encoded: string, envName: string): Buffer {
  // Strict canonical base64: Node's decoder silently ignores junk, which
  // would let a typo'd env value silently become a different key.
  const key = Buffer.from(encoded, "base64");
  if (
    !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) ||
    key.length !== KEY_BYTES ||
    key.toString("base64") !== encoded
  ) {
    throw new Error(
      `${envName} must be canonical base64 that decodes to exactly 32 bytes`
    );
  }
  return key;
}

function currentKey(): Buffer {
  return parseKey(
    process.env.CREDENTIAL_ENCRYPTION_KEY ?? "",
    "CREDENTIAL_ENCRYPTION_KEY"
  );
}

function previousKey(): Buffer | null {
  const encoded = process.env.CREDENTIAL_ENCRYPTION_KEY_PREVIOUS ?? "";
  return encoded
    ? parseKey(encoded, "CREDENTIAL_ENCRYPTION_KEY_PREVIOUS")
    : null;
}

/** True when the configured current key is well-formed. Exposes no key material. */
export function isCredentialEncryptionConfigured(): boolean {
  try {
    currentKey();
    return true;
  } catch {
    return false;
  }
}

/** Key id: keyed HMAC prefix, stable per key, not an offline oracle. */
function keyId(key: Buffer): string {
  return createHmac("sha256", key)
    .update("maildm-kid")
    .digest("hex")
    .slice(0, 10);
}

function aadDescriptor(context?: CredentialContext): string {
  if (!context) return "maildm:v2:unbound";
  const purpose = context.purpose.replace(/[^a-zA-Z0-9:_-]/g, "");
  const ownerId = String(context.ownerId).replace(/[^a-zA-Z0-9:_-]/g, "");
  if (!purpose || !ownerId)
    throw new Error("Credential context requires a purpose and owner id");
  return `maildm:v2:${purpose}:${ownerId}`;
}

function decodeSegment(segment: string, expectedBytes?: number): Buffer {
  if (!/^[A-Za-z0-9_-]+$/.test(segment))
    throw new Error("Encrypted credential has an invalid format");
  const decoded = Buffer.from(segment, "base64url");
  // Canonical base64url only, exact lengths where fixed: a truncated GCM
  // tag must never verify against fewer bytes.
  if (
    decoded.toString("base64url") !== segment ||
    (expectedBytes !== undefined && decoded.length !== expectedBytes)
  ) {
    throw new Error("Encrypted credential has an invalid format");
  }
  return decoded;
}

export function encryptCredential(
  plaintext: string,
  context?: CredentialContext
): string {
  if (!plaintext) throw new Error("Cannot encrypt an empty credential");
  const key = currentKey();
  const aad = aadDescriptor(context);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, {
    authTagLength: TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  return [
    "v2",
    keyId(key),
    Buffer.from(aad, "utf8").toString("base64url"),
    iv.toString("base64url"),
    cipher.getAuthTag().toString("base64url"),
    ciphertext.toString("base64url"),
  ].join(".");
}

function decryptWith(
  key: Buffer,
  iv: Buffer,
  tag: Buffer,
  ciphertext: Buffer,
  aad?: string
): string {
  const decipher = createDecipheriv("aes-256-gcm", key, iv, {
    authTagLength: TAG_BYTES,
  });
  if (aad !== undefined) decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(ciphertext),
    decipher.final(),
  ]).toString("utf8");
}

export function decryptCredential(
  payload: string,
  context?: CredentialContext
): string {
  const segments = payload.split(".");
  const keys = [currentKey(), previousKey()].filter(
    (key): key is Buffer => key !== null
  );

  if (segments[0] === "v2") {
    if (segments.length !== 6)
      throw new Error("Encrypted credential has an invalid format");
    const [, kid, aadEncoded, ivEncoded, tagEncoded, ciphertextEncoded] =
      segments;
    if (!/^[0-9a-f]{10}$/.test(kid))
      throw new Error("Encrypted credential has an invalid format");
    const aad = decodeSegment(aadEncoded).toString("utf8");
    if (!/^maildm:v2:[a-zA-Z0-9:_-]+$/.test(aad))
      throw new Error("Encrypted credential has an invalid format");
    if (context && aad !== aadDescriptor(context)) {
      throw new Error(
        "Encrypted credential does not belong to this owner or purpose"
      );
    }
    const key = keys.find(candidate => keyId(candidate) === kid);
    if (!key)
      throw new Error("Encrypted credential was encrypted with an unknown key");
    return decryptWith(
      key,
      decodeSegment(ivEncoded, IV_BYTES),
      decodeSegment(tagEncoded, TAG_BYTES),
      decodeSegment(ciphertextEncoded),
      aad
    );
  }

  if (segments[0] === "v1") {
    if (segments.length !== 4)
      throw new Error("Encrypted credential has an invalid format");
    const [, ivEncoded, tagEncoded, ciphertextEncoded] = segments;
    const iv = decodeSegment(ivEncoded, IV_BYTES);
    const tag = decodeSegment(tagEncoded, TAG_BYTES);
    const ciphertext = decodeSegment(ciphertextEncoded);
    let lastError: unknown;
    for (const key of keys) {
      try {
        return decryptWith(key, iv, tag, ciphertext);
      } catch (error) {
        lastError = error;
      }
    }
    throw lastError instanceof Error
      ? lastError
      : new Error("Encrypted credential could not be decrypted");
  }

  throw new Error("Encrypted credential has an invalid format");
}

export function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Salted fingerprint (dedupe/display only): HMAC under a key derived from
 * the encryption key, bound to purpose+owner, so a DB leak is not an
 * offline oracle for guessed keys and equal keys under different owners
 * produce different fingerprints.
 */
export function credentialFingerprint(
  value: string,
  context?: CredentialContext
): string {
  const pepper = createHmac("sha256", currentKey())
    .update("maildm-fingerprint")
    .digest();
  return createHmac("sha256", pepper)
    .update(`${aadDescriptor(context)}\0${value}`)
    .digest("hex")
    .slice(0, 24);
}
