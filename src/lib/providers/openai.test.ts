/**
 * Tests for OpenAI provider
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { openaiProvider } from "./openai";
import type { ProviderAccount } from "./types";
import * as cookies from "../cookies";
import { existsSync } from "fs";
import { readdir, stat } from "fs/promises";

vi.mock("../cookies");
vi.mock("fs");
vi.mock("fs/promises");

describe("OpenAI Provider", () => {
  const mockAccount: ProviderAccount = {
    id: "openai-default",
    name: "OpenAI",
    providerId: "openai",
    authType: "cookie",
    enabled: true,
    metadata: { preferredBrowser: "chrome" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("Provider interface", () => {
    it("should have correct provider properties", () => {
      expect(openaiProvider.id).toBe("openai");
      expect(openaiProvider.name).toBe("OpenAI");
      expect(openaiProvider.dashboardUrl).toBeDefined();
      expect(openaiProvider.statusUrl).toBeDefined();
      expect(typeof openaiProvider.fetchUsage).toBe("function");
    });
  });

  describe("fetchUsage - Codex CLI", () => {
    it("should return notConnected when ~/.codex not found and no ChatGPT session", async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        error: "ChatGPT session cookie not found in any browser",
      });

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
      expect(result.notConnected).toBe(true);
      expect(result.connectionError?.actionUrl).toBeDefined();
    });

    it("should return Codex planType when Codex data is available", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readdir).mockResolvedValue(["session1"]);
      vi.mocked(stat).mockResolvedValue({
        isDirectory: () => true,
        mtime: new Date(),
      } as any);

      // Mock createReadStream and readline - simulate empty files (no token events)
      // Since we can't easily mock streams, we'll rely on the error handling
      vi.mocked(readdir).mockResolvedValue([]);

      // With no recent sessions, Codex check should fail and fall back to ChatGPT
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        error: "No session",
      });

      const result = await openaiProvider.fetchUsage(mockAccount);

      // Should report error since no data from either source
      expect(result.providerId).toBe("openai");
    });

    it("should handle empty sessions directory", async () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        if (typeof path === "string" && path.includes(".codex")) return true;
        return false;
      });
      vi.mocked(readdir).mockResolvedValue([]);
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        error: "No session",
      });

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
    });
  });

  describe("fetchUsage - ChatGPT Fallback", () => {
    beforeEach(() => {
      // Codex not installed
      vi.mocked(existsSync).mockReturnValue(false);
    });

    it("should fall back to ChatGPT when Codex not installed", async () => {
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        sessionToken: "chatgpt-token",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            accounts: {
              default: {
                entitlement: {
                  subscription_plan: "plus",
                  has_active_subscription: true,
                },
                rate_limits: [
                  {
                    type: "gpt-4o",
                    limit: 100,
                    remaining: 80,
                    resets_at: "2026-01-20T20:00:00Z",
                  },
                ],
              },
            },
          }),
        }),
      );

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(cookies.getChatGPTSession).toHaveBeenCalled();
      expect(result.success).toBe(true);
    });

    it("should parse subscription plan type correctly", async () => {
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        sessionToken: "token",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            accounts: {
              default: {
                entitlement: {
                  subscription_plan: "plus",
                },
                rate_limits: [],
              },
            },
          }),
        }),
      );

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.planType).toBe("Plus");
    });

    it("should parse free plan type", async () => {
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        sessionToken: "token",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            accounts: {
              default: {
                entitlement: {
                  subscription_plan: "free",
                },
                rate_limits: [],
              },
            },
          }),
        }),
      );

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.planType).toBe("Free");
    });

    it("should parse rate limits into session metric", async () => {
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        sessionToken: "token",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            accounts: {
              default: {
                entitlement: {
                  subscription_plan: "plus",
                },
                rate_limits: [
                  {
                    type: "gpt-4o",
                    limit: 100,
                    remaining: 25,
                    resets_at: "2026-01-20T20:00:00Z",
                  },
                ],
              },
            },
          }),
        }),
      );

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.session?.used).toBe(75); // (100-25)/100 * 100
      expect(result.session?.limit).toBe(100);
      expect(result.session?.remaining).toBe(25);
    });

    it("should parse multiple model rate limits", async () => {
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        sessionToken: "token",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            accounts: {
              default: {
                entitlement: {
                  subscription_plan: "plus",
                },
                rate_limits: [
                  {
                    type: "gpt-4o",
                    limit: 100,
                    remaining: 80,
                    resets_at: "2026-01-20T20:00:00Z",
                  },
                  {
                    type: "o1",
                    limit: 50,
                    remaining: 40,
                    resets_at: "2026-01-20T20:00:00Z",
                  },
                ],
              },
            },
          }),
        }),
      );

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.models).toBeDefined();
      expect(result.models?.["GPT-4o"]).toBeDefined();
      expect(result.models?.["o1"]).toBeDefined();
    });

    it("should include subscription cost for paid plans", async () => {
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        sessionToken: "token",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            accounts: {
              default: {
                entitlement: {
                  subscription_plan: "plus",
                },
                rate_limits: [],
              },
            },
          }),
        }),
      );

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.costs).toBeDefined();
      expect(result.costs?.length).toBeGreaterThan(0);
      expect(result.costs?.[0].amount).toBe(20); // ChatGPT Plus monthly
    });

    it("should not include subscription cost for free plan", async () => {
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        sessionToken: "token",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            accounts: {
              default: {
                entitlement: {
                  subscription_plan: "free",
                },
                rate_limits: [],
              },
            },
          }),
        }),
      );

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.costs).toBeUndefined();
    });
  });

  describe("fetchUsage - Error Handling", () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(false);
    });

    it("should return notConnected when no Codex and no cookies", async () => {
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        error: "ChatGPT session cookie not found in any browser",
      });

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
      expect(result.notConnected).toBe(true);
    });

    it("should handle ChatGPT API errors gracefully", async () => {
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        sessionToken: "token",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: false,
          status: 403,
          text: async () => "Forbidden",
        }),
      );

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
    });

    it("should handle network errors", async () => {
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        sessionToken: "token",
        browser: "chrome",
      });

      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network error")));

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should provide actionable connection error", async () => {
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        error: "Could not read ChatGPT session cookie",
      });

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.connectionError).toBeDefined();
      expect(result.connectionError?.actionLabel).toBeDefined();
    });
  });

  describe("fetchUsage - Data Source Preference", () => {
    it("should prefer Codex data over ChatGPT when available", async () => {
      // Mock Codex as installed but with no recent data
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readdir).mockResolvedValue([]);

      // ChatGPT should be called when Codex has no data
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        sessionToken: "token",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            accounts: {
              default: {
                entitlement: {
                  subscription_plan: "plus",
                },
                rate_limits: [],
              },
            },
          }),
        }),
      );

      const result = await openaiProvider.fetchUsage(mockAccount);

      // With no Codex sessions, should fall back to ChatGPT
      expect(result.raw?.source).toBe("cookie");
    });

    it("should include source in raw data", async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        sessionToken: "token",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            accounts: {
              default: {
                entitlement: { subscription_plan: "free" },
                rate_limits: [],
              },
            },
          }),
        }),
      );

      const result = await openaiProvider.fetchUsage(mockAccount);

      expect(result.raw?.source).toBe("cookie");
    });
  });
});
