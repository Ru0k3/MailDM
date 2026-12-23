import { afterEach, describe, expect, it, vi } from "vitest";
import {
  assertPublicHttpsBaseUrl,
  briefJsonSchema,
  capItemsForBrief,
  getAiAdapter,
  parseGroundedBrief,
  providerChoices,
  resolveSupportedModel,
  screenModelText,
} from "./aiProviders";
import type { NormalizedSourceItem } from "./maildmTypes";

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

const item = (n: number, text = "body"): NormalizedSourceItem => ({
  sourceProvider: "gmail",
  sourceAccountId: 1,
  externalId: `m${n}`,
  sourceLabel: "Work",
  sender: `sender${n}@example.com`,
  subject: `Subject ${n}`,
  receivedAt: new Date("2026-08-28T00:00:00.000Z"),
  text,
});

const briefJson = JSON.stringify({
  headline: "One thing needs you",
  overview: "Overview",
  noImportantMail: false,
  items: [
    {
      itemId: "item-1",
      priority: "high",
      summary: "Do it",
      reason: "Deadline",
    },
  ],
});

const respond = (payload: unknown, status = 200) =>
  vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status }));

describe("AI provider helpers (coverage edges)", () => {
  it("providerChoices lists the three hosted providers, not compatible", () => {
    expect(providerChoices()).toEqual(["openai", "anthropic", "nvidia"]);
    expect(getAiAdapter("compatible").provider).toBe("compatible");
  });

  it("resolveSupportedModel keeps supported, migrates retired, defaults unknown", () => {
    expect(resolveSupportedModel("compatible", "any-model")).toEqual({
      model: "any-model",
    });
    const migrated = resolveSupportedModel("openai", "gpt-4o-mini");
    expect(migrated.migratedFrom).toBe("gpt-4o-mini");
    expect(migrated.model).not.toBe("gpt-4o-mini");
    const unknown = resolveSupportedModel("anthropic", "no-such-model");
    expect(unknown.migratedFrom).toBe("no-such-model");
    expect(unknown.model.length).toBeGreaterThan(0);
  });

  it("screenModelText strips links/mentions and caps length", () => {
    expect(screenModelText("see https://evil.example/x now", 100)).toBe(
      "see [link removed] now"
    );
    expect(screenModelText("[click](https://evil.example)", 100)).toBe("click");
    expect(screenModelText("<@123456> <#789> @everyone", 100)).not.toContain(
      "<@"
    );
    expect(screenModelText("x".repeat(50), 10)).toHaveLength(10);
    // Bare domains (Discord auto-links them) and discord.gg invites.
    expect(screenModelText("join discord.gg/abc123 now", 100)).toBe(
      "join [link removed] now"
    );
    expect(screenModelText("visit evil-phish.com/login please", 100)).toBe(
      "visit [link removed] please"
    );
    expect(screenModelText("[click](evil.example.net/x)", 100)).toBe("click");
    // Invisible/bidi characters cannot split a domain or mention apart.
    expect(screenModelText("discord\u200b.gg/abc", 100)).not.toContain(
      "discord"
    );
    expect(screenModelText("@\u202eeveryone hi", 100)).not.toContain(
      "@everyone"
    );
    expect(screenModelText("a\u{E0041}b\ufeffc", 100)).toBe("abc");
    // Ordinary dotted words survive.
    expect(screenModelText("the report.pdf is ready, e.g. today", 100)).toBe(
      "the report.pdf is ready, e.g. today"
    );
  });

  it("briefJsonSchema enumerates real item ids and tolerates none", () => {
    const withIds = JSON.stringify(briefJsonSchema(["item-1", "item-2"]));
    expect(withIds).toContain("item-1");
    expect(() => briefJsonSchema([])).not.toThrow();
  });

  it("capItemsForBrief reserves a share for later items", () => {
    const items = [
      item(1, "a".repeat(30_000)),
      item(2, "b".repeat(30_000)),
      item(3, "c"),
    ];
    const capped = capItemsForBrief(items);
    expect(capped).toHaveLength(3);
    expect(capped[1].text.length).toBeGreaterThan(0);
    expect(capped[2].text).toBe("c");
    expect(capItemsForBrief([])).toEqual([]);
  });

  it("parseGroundedBrief dedupes, sorts by priority, and screens empty fields", () => {
    const raw = JSON.stringify({
      headline: "",
      overview: "",
      noImportantMail: true,
      items: [
        { itemId: "item-2", priority: "low", summary: "", reason: "" },
        { itemId: "item-1", priority: "high", summary: "S", reason: "R" },
        { itemId: "item-1", priority: "high", summary: "dup", reason: "dup" },
        {
          itemId: "item-99",
          priority: "high",
          summary: "invented",
          reason: "invented",
        },
      ],
    });
    const brief = parseGroundedBrief(`\`\`\`json\n${raw}\n\`\`\``, [
      item(1),
      item(2),
    ]);
    expect(brief.noImportantMail).toBe(false);
    expect(brief.items.map(i => i.itemId)).toEqual(["item-1", "item-2"]);
    expect(brief.items[1].summary).toBe("(summary unavailable)");
    expect(brief.headline.length).toBeGreaterThan(0);
  });

  it("parseGroundedBrief rejects malformed JSON and schema violations permanently", () => {
    expect(() => parseGroundedBrief("not json", [item(1)])).toThrow(
      expect.objectContaining({
        kind: "permanent",
        safeCode: "ai_output_unparseable",
      })
    );
    expect(() => parseGroundedBrief('{"headline":1}', [item(1)])).toThrow(
      expect.objectContaining({ safeCode: "ai_output_unparseable" })
    );
    const empty = parseGroundedBrief(
      JSON.stringify({
        headline: "H",
        overview: "O",
        noImportantMail: true,
        items: [],
      }),
      [item(1)]
    );
    expect(empty).toMatchObject({ noImportantMail: true, items: [] });
  });

  it("SSRF guard accepts public https and rejects the private/reserved zoo", () => {
    expect(assertPublicHttpsBaseUrl("https://api.example.com/v1/")).toBe(
      "https://api.example.com/v1"
    );
    expect(assertPublicHttpsBaseUrl("https://8.8.8.8/v1")).toContain("8.8.8.8");
    for (const bad of [
      "not a url",
      "http://api.example.com",
      "https://user:pass@api.example.com",
      "https://api.example.com:8443",
      "https://localhost",
      "https://service.internal",
      "https://10.0.0.5",
      "https://172.16.0.5",
      "https://192.168.1.5",
      "https://169.254.169.254",
      "https://[::1]",
      "https://[fe80::1]",
      "https://[2001:db8::1]",
    ]) {
      expect(() => assertPublicHttpsBaseUrl(bad), bad).toThrow();
    }
  });
});

describe("AI credential validation (coverage edges)", () => {
  it.each([
    [403, "invalid_key", false],
    [404, "model_unavailable", false],
    [408, "transient", true],
    [429, "rate_limited", true],
    [503, "transient", true],
    [400, "permanent", false],
  ])("classifies HTTP %s as %s", async (status, classification, retryable) => {
    globalThis.fetch = respond({}, status) as typeof fetch;
    const result = await getAiAdapter("anthropic").validateCredential("key");
    expect(result).toMatchObject({ valid: false, classification, retryable });
  });

  it("network failure during validation is transient for every provider", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new TypeError("down")) as typeof fetch;
    for (const provider of ["openai", "anthropic", "nvidia"] as const) {
      await expect(
        getAiAdapter(provider).validateCredential("key")
      ).resolves.toMatchObject({
        valid: false,
        classification: "transient",
        retryable: true,
      });
    }
  });

  it("NVIDIA validation checks the model catalogue when a model is pinned", async () => {
    globalThis.fetch = respond({
      data: [{ id: "some/other-model" }],
    }) as typeof fetch;
    await expect(
      getAiAdapter("nvidia").validateCredential("key", {
        model: "deepseek-ai/deepseek-r1",
      })
    ).resolves.toMatchObject({
      valid: false,
      classification: "model_unavailable",
    });

    // Unparseable catalogue after a 200 must not invalidate a working key.
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response("not json", { status: 200 })
      ) as typeof fetch;
    await expect(
      getAiAdapter("nvidia").validateCredential("key", {
        model: "deepseek-ai/deepseek-r1",
      })
    ).resolves.toMatchObject({ valid: true, classification: "ok" });
  });

  it("compatible validation requires a public base URL", async () => {
    await expect(
      getAiAdapter("compatible").validateCredential("key")
    ).resolves.toMatchObject({
      valid: false,
      classification: "permanent",
    });
    await expect(
      getAiAdapter("compatible").validateCredential("key", {
        baseUrl: "https://127.0.0.1",
      })
    ).resolves.toMatchObject({ valid: false, classification: "permanent" });
    globalThis.fetch = respond({}) as typeof fetch;
    await expect(
      getAiAdapter("compatible").validateCredential("key", {
        baseUrl: "https://api.example.com/v1",
        model: "m1",
      })
    ).resolves.toMatchObject({ valid: true });
  });
});

describe("AI createBrief error paths (coverage edges)", () => {
  const create = (
    provider: "openai" | "anthropic" | "nvidia" | "compatible",
    extra = {}
  ) =>
    getAiAdapter(provider).createBrief({
      apiKey: "key",
      model: "model-x",
      items: [item(1)],
      ...extra,
    });

  it.each([
    [401, {}, "permanent", "ai_auth_failed"],
    [404, {}, "permanent", "ai_model_unavailable"],
    [429, {}, "quota", "ai_rate_limited"],
    [500, {}, "transient", "ai_http_500"],
    [400, {}, "permanent", "ai_http_400"],
    [
      429,
      { error: { code: "insufficient_quota" } },
      "permanent",
      "ai_quota_exhausted",
    ],
  ])("classifies provider HTTP %s", async (status, body, kind, safeCode) => {
    globalThis.fetch = respond(body, status) as typeof fetch;
    await expect(create("openai")).rejects.toMatchObject({ kind, safeCode });
  });

  it("network failure during createBrief is transient, never a bad-key verdict", async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new TypeError("down")) as typeof fetch;
    await expect(create("anthropic")).rejects.toMatchObject({
      kind: "transient",
      safeCode: "ai_network_error",
    });
  });

  it("empty provider outputs are permanent empty-brief failures", async () => {
    globalThis.fetch = respond({ output: [] }) as typeof fetch;
    await expect(create("openai")).rejects.toMatchObject({
      safeCode: "ai_output_empty",
    });
    globalThis.fetch = respond({
      content: [{ type: "thinking", text: "hmm" }],
    }) as typeof fetch;
    await expect(create("anthropic")).rejects.toMatchObject({
      safeCode: "ai_output_empty",
    });
    globalThis.fetch = respond({ choices: [] }) as typeof fetch;
    await expect(create("nvidia")).rejects.toMatchObject({
      safeCode: "ai_output_empty",
    });
    globalThis.fetch = respond({
      choices: [{ finish_reason: "content_filter", message: { content: "" } }],
    }) as typeof fetch;
    await expect(create("nvidia")).rejects.toMatchObject({
      safeCode: "ai_refusal",
    });
  });

  it("happy paths parse grounded briefs for anthropic/nvidia/compatible", async () => {
    globalThis.fetch = respond({
      content: [{ type: "text", text: briefJson }],
      stop_reason: "end_turn",
    }) as typeof fetch;
    await expect(create("anthropic")).resolves.toMatchObject({
      noImportantMail: false,
    });

    globalThis.fetch = respond({
      choices: [{ finish_reason: "stop", message: { content: briefJson } }],
    }) as typeof fetch;
    await expect(create("nvidia")).resolves.toMatchObject({
      headline: "One thing needs you",
    });
  });

  it("compatible createBrief requires baseUrl and falls back from strict schema once", async () => {
    await expect(create("compatible")).rejects.toMatchObject({
      safeCode: "ai_base_url_missing",
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 422 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              { finish_reason: "stop", message: { content: briefJson } },
            ],
          }),
          { status: 200 }
        )
      );
    globalThis.fetch = fetchMock as typeof fetch;
    const brief = await create("compatible", {
      baseUrl: "https://api.example.com/v1",
    });
    expect(brief.noImportantMail).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse(String(fetchMock.mock.calls[1][1].body));
    expect(secondBody.response_format).toEqual({ type: "json_object" });
  });

  it("caps provider bodies while streaming, cancelling instead of buffering", async () => {
    // An endless 256KiB-chunk stream with no content-length: the cap must
    // trip mid-stream after ~1MiB, not after buffering the whole body.
    let pulls = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(256 * 1024).fill(120));
      },
      cancel() {
        cancelled = true;
      },
    });
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response(stream, { status: 200 })) as typeof fetch;
    await expect(create("openai")).rejects.toMatchObject({
      kind: "permanent",
      safeCode: "ai_response_too_large",
    });
    expect(cancelled).toBe(true);
    // 1MiB cap / 256KiB chunks = 4 chunks fit, the 5th trips it; allow
    // one chunk of stream-internal read-ahead.
    expect(pulls).toBeLessThanOrEqual(6);
  });

  it("rejects an over-cap declared content-length without reading", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new TextEncoder().encode("{}"));
        controller.close();
      },
      cancel() {
        cancelled = true;
      },
    });
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { "content-length": String(64 * 1024 * 1024) },
      })
    ) as typeof fetch;
    await expect(create("openai")).rejects.toMatchObject({
      safeCode: "ai_response_too_large",
    });
    expect(cancelled).toBe(true);
  });

  it("compatible fallback cancels the rejected body instead of draining it", async () => {
    // The 422 body never ends; draining it (the old response.text())
    // would hang forever. Cancelling lets the json_object retry proceed.
    let cancelled = false;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array(64 * 1024).fill(120));
      },
      cancel() {
        cancelled = true;
      },
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(endless, { status: 422 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            choices: [
              { finish_reason: "stop", message: { content: briefJson } },
            ],
          }),
          { status: 200 }
        )
      );
    globalThis.fetch = fetchMock as typeof fetch;
    const brief = await create("compatible", {
      baseUrl: "https://api.example.com/v1",
    });
    expect(brief.noImportantMail).toBe(false);
    expect(cancelled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
