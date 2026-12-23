import { afterEach, describe, expect, it, vi } from "vitest";

// Mock only the OAuth boundary; classification mirrors gmailOAuth's contract
// (invalid_grant=reauth, 429=quota, 5xx=transient, other 4xx=permanent)
// with zero-delay backoff so retry paths stay deterministic and fast.
vi.mock("./gmailOAuth", async () => {
  const { MaildmError } = await import("./maildmTypes");
  return {
    refreshGoogleAccessToken: vi.fn().mockResolvedValue("access-token"),
    fetchWithTimeout: (url: string, init: RequestInit) => fetch(url, init),
    readJsonCapped: async (response: Response) => response.json(),
    backoffMs: () => 0,
    sleep: async () => undefined,
    classifyGoogleHttpError: (
      status: number,
      body: { error?: string } | null,
      context: string
    ) => {
      if (body?.error === "invalid_grant")
        return new MaildmError(
          "grant dead",
          "reauth",
          `${context}_invalid_grant`,
          status
        );
      if (status === 429)
        return new MaildmError("quota", "quota", `${context}_quota`, status);
      if (status >= 500)
        return new MaildmError(
          "upstream",
          "transient",
          `${context}_http_${status}`,
          status
        );
      return new MaildmError(
        "bad request",
        "permanent",
        `${context}_http_${status}`,
        status
      );
    },
  };
});

import {
  gmailFetchLimits,
  gmailSourceAdapter,
  sanitizeGmailText,
} from "./gmail";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");
const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), { status });

const LIMITS = {
  maxItems: 5,
  maxBodyCharacters: 500,
  maxTotalCharacters: 5_000,
};

function metadata(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    threadId: `thread-${id}`,
    internalDate: "1787875200000",
    labelIds: ["INBOX", "UNREAD"],
    snippet: "snippet text",
    payload: {
      headers: [
        { name: "from", value: "Sender <sender@example.com>" },
        { name: "SUBJECT", value: "Hello there" },
      ],
    },
    ...over,
  };
}

function full(
  id: string,
  payload: unknown,
  over: Record<string, unknown> = {}
) {
  return {
    id,
    threadId: `thread-${id}`,
    labelIds: ["UNREAD"],
    payload,
    ...over,
  };
}

/** Route mocked fetch by URL shape: list, metadata, full. */
function routeFetch(handlers: {
  list: () => Response;
  metadata?: (id: string) => Response;
  full?: (id: string) => Response;
}) {
  const fetchMock = vi.fn(async (url: string) => {
    const text = String(url);
    if (text.includes("format=metadata")) {
      const id = decodeURIComponent(text.split("/messages/")[1].split("?")[0]);
      return handlers.metadata?.(id) ?? json(metadata(id));
    }
    if (text.includes("format=full")) {
      const id = decodeURIComponent(text.split("/messages/")[1].split("?")[0]);
      return (
        handlers.full?.(id) ??
        json(
          full(id, { mimeType: "text/plain", body: { data: b64("Body text") } })
        )
      );
    }
    return handlers.list();
  });
  globalThis.fetch = fetchMock as typeof fetch;
  return fetchMock;
}

const fetchItems = (
  over: Partial<typeof LIMITS> = {},
  processed = new Set<string>()
) =>
  gmailSourceAdapter.fetchUnreadItems({
    accountId: 3,
    encryptedRefreshToken: "opaque",
    limits: { ...LIMITS, ...over },
    processedExternalIds: processed,
  });

describe("sanitizeGmailText (coverage edges)", () => {
  it("decodes entities, drops comments, and neutralises invalid code points", () => {
    expect(
      sanitizeGmailText("Fish &amp; Chips &lt;3 &quot;ok&quot; &#39;yes&#39;")
    ).toBe("Fish & Chips <3 \"ok\" 'yes'");
    expect(sanitizeGmailText("a<!-- hidden instruction -->b")).toBe("a b");
    expect(sanitizeGmailText("x&#x110000;y&#999999999;z")).toBe("x y z");
    expect(sanitizeGmailText("one&nbsp;&nbsp;two")).toBe("one two");
    expect(sanitizeGmailText("")).toBe("");
    expect(sanitizeGmailText("   \n\t  ")).toBe("");
  });
});

describe("gmailSourceAdapter (coverage edges)", () => {
  it("returns [] for an empty or missing listing", async () => {
    routeFetch({ list: () => json({}) });
    await expect(fetchItems()).resolves.toEqual([]);
    routeFetch({ list: () => json({ messages: [] }) });
    await expect(fetchItems()).resolves.toEqual([]);
  });

  it("skips id-less, processed, and over-limit listing entries without fetching them", async () => {
    const fetchMock = routeFetch({
      list: () =>
        json({ messages: [{}, { id: "seen" }, { id: "a" }, { id: "b" }] }),
    });
    const items = await fetchItems({ maxItems: 1 }, new Set(["seen"]));
    expect(items.map(i => i.externalId)).toEqual(["a"]);
    const fetched = fetchMock.mock.calls.map(c => String(c[0]));
    expect(fetched.some(u => u.includes("/messages/b"))).toBe(false);
    expect(fetched.some(u => u.includes("/messages/seen"))).toBe(false);
  });

  it("skips messages that are no longer unread at metadata or full stage", async () => {
    routeFetch({
      list: () =>
        json({
          messages: [{ id: "read-meta" }, { id: "read-full" }, { id: "ok" }],
        }),
      metadata: id =>
        json(
          id === "read-meta"
            ? metadata(id, { labelIds: ["INBOX"] })
            : metadata(id)
        ),
      full: id =>
        json(
          full(
            id,
            { mimeType: "text/plain", body: { data: b64("Body") } },
            id === "read-full" ? { labelIds: ["INBOX"] } : {}
          )
        ),
    });
    const items = await fetchItems();
    expect(items.map(i => i.externalId)).toEqual(["ok"]);
  });

  it("defaults missing subject/sender and falls back to snippet, then placeholder", async () => {
    routeFetch({
      list: () => json({ messages: [{ id: "bare" }, { id: "empty" }] }),
      metadata: id =>
        json(
          metadata(id, {
            payload: { headers: [] },
            snippet: id === "bare" ? "only a snippet" : "",
            internalDate: undefined,
          })
        ),
      full: id => json(full(id, { mimeType: "multipart/mixed", parts: [] })),
    });
    const items = await fetchItems();
    expect(items[0]).toMatchObject({
      subject: "(no subject)",
      sender: "Unknown sender",
      text: "only a snippet",
    });
    expect(items[0].receivedAt).toBeInstanceOf(Date);
    expect(items[1].text).toBe("(No readable plain text was available.)");
  });

  it("reads nested plain parts, ignores attachments, and uses HTML only as fallback", async () => {
    routeFetch({
      list: () => json({ messages: [{ id: "nested" }, { id: "html-only" }] }),
      full: id =>
        id === "nested"
          ? json(
              full(id, {
                mimeType: "multipart/mixed",
                parts: [
                  {
                    mimeType: "multipart/alternative",
                    parts: [
                      {
                        mimeType: "text/plain",
                        body: { data: b64("Plain part") },
                      },
                      {
                        mimeType: "text/html",
                        body: { data: b64("<p>HTML part</p>") },
                      },
                    ],
                  },
                  {
                    mimeType: "text/plain",
                    filename: "notes.txt",
                    body: {
                      data: b64("ATTACHMENT SECRET"),
                      attachmentId: "att-1",
                    },
                  },
                ],
              })
            )
          : json(
              full(id, {
                mimeType: "text/html",
                body: { data: b64("<p>Visible</p><script>evil()</script>") },
              })
            ),
    });
    const items = await fetchItems();
    expect(items[0].text).toContain("Plain part");
    expect(items[0].text).not.toContain("ATTACHMENT");
    expect(items[1].text).toBe("Visible");
  });

  it("one permanently-failing message does not sink the account; snippet covers full-fetch failure", async () => {
    routeFetch({
      list: () =>
        json({ messages: [{ id: "gone" }, { id: "oversize" }, { id: "ok" }] }),
      metadata: id =>
        id === "gone" ? json({ error: "not found" }, 404) : json(metadata(id)),
      full: id =>
        id === "oversize"
          ? json({ error: "too large" }, 413)
          : json(
              full(id, { mimeType: "text/plain", body: { data: b64("Body") } })
            ),
    });
    const items = await fetchItems();
    expect(items.map(i => i.externalId)).toEqual(["oversize", "ok"]);
    expect(items[0].text).toBe("snippet text");
  });

  it("propagates reauth and exhausted transient failures for classification upstream", async () => {
    routeFetch({
      list: () => json({ error: "invalid_grant" }, 400),
    });
    await expect(fetchItems()).rejects.toMatchObject({ kind: "reauth" });

    routeFetch({ list: () => json({ error: "boom" }, 503) });
    await expect(fetchItems()).rejects.toMatchObject({ kind: "transient" });
  });

  it("retries a transient listing failure and then succeeds", async () => {
    let calls = 0;
    routeFetch({
      list: () =>
        ++calls === 1 ? json({ error: "boom" }, 500) : json({ messages: [] }),
    });
    await expect(fetchItems()).resolves.toEqual([]);
    expect(calls).toBe(2);
  });

  it("respects the aggregate character budget across messages", async () => {
    routeFetch({
      list: () => json({ messages: [{ id: "a" }, { id: "b" }, { id: "c" }] }),
      full: id =>
        json(
          full(id, {
            mimeType: "text/plain",
            body: { data: b64("y".repeat(400)) },
          })
        ),
    });
    const items = await fetchItems({
      maxTotalCharacters: 600,
      maxBodyCharacters: 400,
    });
    const total = items.reduce(
      (sum, i) => sum + i.text.length + i.subject.length + i.sender.length,
      0
    );
    expect(items.length).toBeLessThan(3);
    expect(total).toBeLessThanOrEqual(600);
  });

  it("exposes the shared summary limits", () => {
    expect(gmailFetchLimits.maxItems).toBeGreaterThan(0);
    expect(gmailSourceAdapter.provider).toBe("gmail");
  });
});
