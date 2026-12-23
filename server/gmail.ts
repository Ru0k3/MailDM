import { SUMMARY_LIMITS } from "./maildmConfig";
import {
  backoffMs,
  classifyGoogleHttpError,
  fetchWithTimeout,
  readJsonCapped,
  refreshGoogleAccessToken,
  sleep,
} from "./gmailOAuth";
import {
  MaildmError,
  type NormalizedSourceItem,
  type SourceProviderAdapter,
} from "./maildmTypes";

const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const MAX_ATTEMPTS = 3;
// Response caps: metadata is small; a full message is bounded well below
// Gmail's 25 MB message limit, and body parts are truncated again before
// base64 decoding (see decodeBounded).
const METADATA_MAX_BYTES = 256 * 1024;
const FULL_MAX_BYTES = 2 * 1024 * 1024;

type GmailPart = {
  mimeType?: string;
  filename?: string;
  body?: { data?: string; attachmentId?: string };
  parts?: GmailPart[];
  headers?: Array<{ name?: string; value?: string }>;
};
type GmailMessage = {
  id?: string;
  threadId?: string;
  internalDate?: string;
  labelIds?: string[];
  snippet?: string;
  payload?: GmailPart;
};

/**
 * Strip invisible / bidi / Unicode-tag characters. Hidden text a human
 * reader cannot see must not reach the model: zero-width joiners/spaces,
 * bidi overrides, soft hyphens, and the U+E0000–U+E007F tag block (a known
 * invisible-instruction carrier) are removed outright.
 */
const INVISIBLE_CHARS =
  /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb\u{E0000}-\u{E007F}]/gu;

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) =>
      safeCodePoint(parseInt(hex, 16))
    )
    .replace(/&#(\d+);/g, (_, dec: string) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function safeCodePoint(code: number): string {
  return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : " ";
}

/** Remove elements a human reader would not see (display:none etc.). */
function stripHiddenElements(html: string): string {
  let result = html;
  const hidden =
    /<([a-z][\w-]*)\b[^>]*(?:style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden|mso-hide\s*:\s*all|font-size\s*:\s*0(?:px|pt)?\b|opacity\s*:\s*0\b|color\s*:\s*(?:transparent|white|#fff(?:fff)?\b))[^"']*["']|\bhidden(?=[\s=>])|aria-hidden\s*=\s*["']true["'])[^>]*>[\s\S]*?<\/\1\s*>/gi;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = result.replace(hidden, " ");
    if (next === result) break;
    result = next;
  }
  return result;
}

export function sanitizeGmailText(value: string): string {
  const withoutMarkup = stripHiddenElements(
    value
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
  ).replace(/<[^>]*>/g, " ");
  return decodeHtmlEntities(withoutMarkup)
    .replace(INVISIBLE_CHARS, "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Decode a base64url body part with the cap applied to the *encoded*
 * string first, so a multi-megabyte part is never fully decoded (or
 * regex-sanitized) just to keep the first `maxChars` characters.
 */
function decodeBounded(data: string, maxChars: number): string {
  const maxEncoded = Math.ceil(maxChars * 3 * (4 / 3)) + 8;
  const slice =
    data.length > maxEncoded
      ? data.slice(0, maxEncoded - (maxEncoded % 4))
      : data;
  return Buffer.from(
    slice.replace(/-/g, "+").replace(/_/g, "/"),
    "base64"
  ).toString("utf8");
}

function collectParts(
  part: GmailPart | undefined,
  plain: string[],
  html: string[],
  budget: { encodedLeft: number }
) {
  if (!part || budget.encodedLeft <= 0) return;
  const isAttachment =
    Boolean(part.filename) || Boolean(part.body?.attachmentId);
  if (
    !isAttachment &&
    part.body?.data &&
    (part.mimeType === "text/plain" || part.mimeType === "text/html")
  ) {
    const data = part.body.data.slice(0, budget.encodedLeft);
    budget.encodedLeft -= data.length;
    (part.mimeType === "text/plain" ? plain : html).push(data);
  }
  for (const child of part.parts ?? [])
    collectParts(child, plain, html, budget);
}

/**
 * Bounded body text. The plain-text part wins whenever one exists — the
 * HTML alternative (where hidden instructions live) is then never read.
 * HTML is only a fallback for HTML-only mail, after hidden-element and
 * invisible-character stripping.
 */
function boundedBodyText(
  payload: GmailPart | undefined,
  maxChars: number
): string {
  if (!payload || maxChars <= 0) return "";
  const plain: string[] = [];
  const html: string[] = [];
  collectParts(payload, plain, html, {
    encodedLeft: Math.ceil(maxChars * 4) + 1024,
  });
  const chosen = plain.length > 0 ? plain : html;
  const decoded = chosen.map(data => decodeBounded(data, maxChars)).join(" ");
  return sanitizeGmailText(decoded).slice(0, maxChars);
}

function header(part: GmailPart | undefined, wanted: string): string {
  return (
    part?.headers
      ?.find(item => item.name?.toLowerCase() === wanted.toLowerCase())
      ?.value?.trim() ?? ""
  );
}

async function gmailFetchJson<T>(
  url: string,
  accessToken: string,
  maxBytes: number
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    let response: Response;
    try {
      response = await fetchWithTimeout(
        url,
        { headers: { Authorization: `Bearer ${accessToken}` } },
        "gmail_network"
      );
    } catch (error) {
      if (
        error instanceof MaildmError &&
        error.retryable &&
        attempt < MAX_ATTEMPTS - 1
      ) {
        await sleep(backoffMs(attempt));
        continue;
      }
      throw error;
    }
    if (response.ok) return readJsonCapped<T>(response, maxBytes);
    let body: Parameters<typeof classifyGoogleHttpError>[1] = null;
    try {
      body = await readJsonCapped(response, 64 * 1024);
    } catch {
      body = null;
    }
    const error = classifyGoogleHttpError(response.status, body, "gmail");
    if (!error.retryable || attempt >= MAX_ATTEMPTS - 1) throw error;
    await sleep(backoffMs(attempt, response.headers.get("retry-after")));
  }
}

// Limit full-format responses to the fields the brief needs (no attachment
// bodies, no header block beyond what metadata already gave us).
function partFields(depth: number): string {
  const inner = depth > 0 ? `,parts(${partFields(depth - 1)})` : "";
  return `mimeType,filename,body(attachmentId,data)${inner}`;
}
const FULL_FIELDS = `id,threadId,labelIds,internalDate,snippet,payload(${partFields(4)})`;
const METADATA_FIELDS =
  "id,threadId,labelIds,internalDate,snippet,payload(headers)";

export const gmailSourceAdapter: SourceProviderAdapter = {
  provider: "gmail",
  async fetchUnreadItems({
    accountId,
    ownerDiscordUserId,
    encryptedRefreshToken,
    limits,
    processedExternalIds,
  }) {
    const accessToken = await refreshGoogleAccessToken(
      encryptedRefreshToken,
      ownerDiscordUserId
    );
    const listing = await gmailFetchJson<{ messages?: Array<{ id?: string }> }>(
      `${GMAIL_API}/messages?q=${encodeURIComponent("is:unread")}&maxResults=${limits.maxItems * 2}`,
      accessToken,
      METADATA_MAX_BYTES
    );
    const items: NormalizedSourceItem[] = [];
    let characters = 0;
    for (const listingItem of listing.messages ?? []) {
      if (
        !listingItem.id ||
        processedExternalIds.has(listingItem.id) ||
        items.length >= limits.maxItems
      )
        continue;
      if (characters >= limits.maxTotalCharacters) break;

      // 1) Metadata + snippet first: provenance (sender/subject) comes from
      //    these headers in code, and read/processed mail costs no body fetch.
      let metadata: GmailMessage;
      try {
        metadata = await gmailFetchJson<GmailMessage>(
          `${GMAIL_API}/messages/${encodeURIComponent(listingItem.id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&fields=${encodeURIComponent(METADATA_FIELDS)}`,
          accessToken,
          METADATA_MAX_BYTES
        );
      } catch (error) {
        // One vanished/oversize message must not sink the whole account;
        // auth/quota/transient failures still propagate for classification.
        if (error instanceof MaildmError && error.kind === "permanent")
          continue;
        throw error;
      }
      if (!metadata.id || !metadata.labelIds?.includes("UNREAD")) continue;
      const subject = (
        sanitizeGmailText(header(metadata.payload, "Subject")) || "(no subject)"
      ).slice(0, 300);
      const sender = (
        sanitizeGmailText(
          header(metadata.payload, "From").replace(/</g, "(").replace(/>/g, ")")
        ) || "Unknown sender"
      ).slice(0, 240);
      const snippet = sanitizeGmailText(metadata.snippet ?? "").slice(0, 300);

      // 2) Bounded body, capped by both the per-message and the remaining
      //    aggregate character budget (subject/sender/snippet included).
      const overhead = subject.length + sender.length;
      const bodyBudget = Math.min(
        limits.maxBodyCharacters,
        limits.maxTotalCharacters - characters - overhead
      );
      if (bodyBudget <= 0) break;
      let text = "";
      try {
        const message = await gmailFetchJson<GmailMessage>(
          `${GMAIL_API}/messages/${encodeURIComponent(listingItem.id)}?format=full&fields=${encodeURIComponent(FULL_FIELDS)}`,
          accessToken,
          FULL_MAX_BYTES
        );
        if (message.labelIds && !message.labelIds.includes("UNREAD")) continue;
        text = boundedBodyText(message.payload, bodyBudget);
      } catch (error) {
        if (error instanceof MaildmError && error.kind === "permanent") {
          text = snippet.slice(0, bodyBudget); // e.g. oversize body: snippet still briefs
        } else {
          throw error;
        }
      }
      text =
        text ||
        snippet.slice(0, bodyBudget) ||
        "(No readable plain text was available.)";
      characters += overhead + text.length;
      items.push({
        sourceProvider: "gmail",
        sourceAccountId: accountId,
        externalId: metadata.id,
        threadId: metadata.threadId,
        sourceLabel: "",
        sender,
        subject,
        receivedAt: metadata.internalDate
          ? new Date(Number(metadata.internalDate))
          : new Date(),
        text,
      });
    }
    return items;
  },
};

export const gmailFetchLimits = SUMMARY_LIMITS;
