import { describe, expect, it } from "vitest";
import {
  DISCORD_BOT_DM_CONTEXT,
  getRecommendedModels,
  INTERACTION_COOLDOWNS_MS,
  isRecommendedModel,
} from "./maildmConfig";

describe("MailDM recommended model catalogue", () => {
  it("keeps model selection constrained to supported provider recommendations", () => {
    const openaiModel = getRecommendedModels("openai")[0];
    expect(openaiModel).toBeTruthy();
    expect(isRecommendedModel("openai", openaiModel)).toBe(true);
    expect(isRecommendedModel("anthropic", openaiModel)).toBe(false);
    expect(getRecommendedModels("nvidia").length).toBeGreaterThan(0);
  });

  it("contains no retired/deprecated models (verified 2026-12-24)", () => {
    // OpenAI shutdown 2027-01-14; Anthropic Sonnet 4.5 retired 2026-11-30;
    // NVIDIA llama-3.3-70b endpoint deprecated, deepseek-r1 not hosted.
    expect(getRecommendedModels("openai")).toEqual([
      "gpt-6-luna",
      "gpt-6.1-terra",
    ]);
    expect(getRecommendedModels("anthropic")).toEqual([
      "claude-haiku-5-5",
      "claude-sonnet-5-6",
    ]);
    expect(getRecommendedModels("nvidia")).toEqual([
      "nvidia/nemotron-3.5-bolt-e4b",
      "nvidia/nemotron-3.5-lightning-30b-a3b",
    ]);
    for (const retired of [
      "gpt-4o-mini",
      "gpt-4.1-mini",
      "claude-sonnet-4-5-20250929",
      "meta/llama-3.3-70b-instruct",
      "deepseek-ai/deepseek-r1",
    ]) {
      for (const provider of ["openai", "anthropic", "nvidia"] as const) {
        expect(isRecommendedModel(provider, retired)).toBe(false);
      }
    }
  });

  it("pins bot-DM context and cooldowns for expensive actions", () => {
    expect(DISCORD_BOT_DM_CONTEXT).toBe(1);
    expect(INTERACTION_COOLDOWNS_MS["summary-now"]).toBeGreaterThan(0);
    expect(INTERACTION_COOLDOWNS_MS["api-key-modal"]).toBeGreaterThan(0);
    expect(INTERACTION_COOLDOWNS_MS.disconnect).toBeGreaterThan(0);
    expect(INTERACTION_COOLDOWNS_MS["delete-my-data"]).toBeGreaterThan(0);
  });
});
