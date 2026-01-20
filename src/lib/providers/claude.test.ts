/**
 * Tests for Claude provider
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { claudeProvider } from "./claude";
import type { ProviderAccount } from "./types";
import * as cookies from "../cookies";
import { execSync } from "child_process";
import { existsSync } from "fs";
import { readFile, readdir, stat } from "fs/promises";

vi.mock("../cookies");
vi.mock("child_process");
vi.mock("fs");
vi.mock("fs/promises");

describe("Claude Provider", () => {
  const mockAccount: ProviderAccount = {
    id: "claude-default",
    name: "Claude",
    providerId: "claude",
    authType: "cookie",
    enabled: true,
    metadata: { preferredBrowser: "chrome" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    // Default: Claude Code directory exists
    vi.mocked(existsSync).mockReturnValue(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("Provider interface", () => {
    it("should have correct provider properties", () => {
      expect(claudeProvider.id).toBe("claude");
      expect(claudeProvider.name).toBe("Claude");
      expect(claudeProvider.dashboardUrl).toBeDefined();
      expect(claudeProvider.statusUrl).toBeDefined();
      expect(typeof claudeProvider.fetchUsage).toBe("function");
    });
  });

  describe("fetchUsage - Authentication", () => {
    it("should use keychain OAuth token when available", async () => {
      const keychainData = { claudeAiOauth: { accessToken: "test-token" } };
      vi.mocked(execSync).mockReturnValue(JSON.stringify(keychainData));

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          five_hour: { utilization: 50, resets_at: "2026-01-20T18:00:00Z" },
        }),
      });
      vi.stubGlobal("fetch", mockFetch);

      // Mock local file reading
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          modelUsage: {},
          dailyActivity: [],
          dailyModelTokens: [],
        }),
      );
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("oauth/usage"),
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer test-token",
          }),
        }),
      );
    });

    it("should fall back to browser cookies when keychain empty", async () => {
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error("keychain item not found");
      });
      vi.mocked(cookies.getClaudeSessionFromAnyBrowser).mockResolvedValue({
        sessionKey: "browser-session",
        value: "browser-session",
      });

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          five_hour: { utilization: 30 },
        }),
      });
      vi.stubGlobal("fetch", mockFetch);

      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          modelUsage: {},
          dailyActivity: [],
          dailyModelTokens: [],
        }),
      );
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(cookies.getClaudeSessionFromAnyBrowser).toHaveBeenCalled();
      expect(result.success).toBe(true);
    });

    it("should return notConnected when Claude Code not installed", async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error("not found");
      });
      vi.mocked(cookies.getClaudeSessionFromAnyBrowser).mockResolvedValue({
        error: "Cookie not found",
      });
      vi.mocked(readFile).mockRejectedValue(new Error("ENOENT"));
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
      expect(result.notConnected).toBe(true);
      expect(result.connectionError?.actionUrl).toContain("claude.ai");
    });

    it("should return tokenExpired when OAuth returns 401 with keychain token", async () => {
      const keychainData = { claudeAiOauth: { accessToken: "expired-token" } };
      vi.mocked(execSync).mockReturnValue(JSON.stringify(keychainData));

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: false,
          status: 401,
          text: async () => "Unauthorized",
        }),
      );

      vi.mocked(readFile).mockRejectedValue(new Error("ENOENT"));
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
      expect(result.tokenExpired).toBe(true);
    });

    it("should return tokenExpired when OAuth returns 403 with keychain token", async () => {
      const keychainData = { claudeAiOauth: { accessToken: "expired-token" } };
      vi.mocked(execSync).mockReturnValue(JSON.stringify(keychainData));

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: false,
          status: 403,
          text: async () => "Forbidden",
        }),
      );

      vi.mocked(readFile).mockRejectedValue(new Error("ENOENT"));
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
      expect(result.tokenExpired).toBe(true);
    });
  });

  describe("fetchUsage - OAuth API Parsing", () => {
    beforeEach(() => {
      const keychainData = { claudeAiOauth: { accessToken: "valid-token" } };
      vi.mocked(execSync).mockReturnValue(JSON.stringify(keychainData));
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          modelUsage: {},
          dailyActivity: [],
          dailyModelTokens: [],
        }),
      );
      vi.mocked(readdir).mockResolvedValue([]);
    });

    it("should parse five_hour utilization as session limit", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            five_hour: { utilization: 75, resets_at: "2026-01-20T18:00:00Z" },
          }),
        }),
      );

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(true);
      expect(result.session?.used).toBe(75);
      expect(result.session?.resetsAt).toBeInstanceOf(Date);
    });

    it("should parse seven_day utilization as weekly limit", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            seven_day: { utilization: 40, resets_at: "2026-01-25T00:00:00Z" },
          }),
        }),
      );

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.weekly?.used).toBe(40);
    });

    it("should parse model-specific weekly limits", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            five_hour: { utilization: 50 },
            seven_day_opus: { utilization: 60, resets_at: "2026-01-25T00:00:00Z" },
            seven_day_sonnet: { utilization: 30, resets_at: "2026-01-25T00:00:00Z" },
          }),
        }),
      );

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.models?.Opus?.used).toBe(60);
      expect(result.models?.Sonnet?.used).toBe(30);
    });

    it("should handle missing resets_at field", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            five_hour: { utilization: 50 }, // no resets_at
          }),
        }),
      );

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(true);
      expect(result.session?.used).toBe(50);
      expect(result.session?.resetsAt).toBeUndefined();
    });

    it("should handle empty response body", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({}),
        }),
      );

      const result = await claudeProvider.fetchUsage(mockAccount);

      // With no OAuth data but local data available, should still succeed
      expect(result.providerId).toBe("claude");
    });

    it("should set planType to Max when OAuth data available", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            five_hour: { utilization: 25 },
          }),
        }),
      );

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(true);
      expect(result.planType).toBe("Max");
    });
  });

  describe("fetchUsage - Local File Reading", () => {
    beforeEach(() => {
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error("no keychain");
      });
      vi.mocked(cookies.getClaudeSessionFromAnyBrowser).mockResolvedValue({
        error: "No cookie found",
      });
    });

    it("should read stats-cache.json for cost data", async () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        if (typeof path === "string" && path.includes(".claude")) return true;
        return false;
      });
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          modelUsage: {
            "claude-sonnet-4-5-20250929": {
              inputTokens: 1000,
              outputTokens: 500,
              cacheReadInputTokens: 100,
              cacheCreationInputTokens: 50,
              webSearchRequests: 0,
              costUSD: 0.01,
            },
          },
          dailyActivity: [],
          dailyModelTokens: [],
          totalSessions: 10,
          totalMessages: 50,
        }),
      );
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.costs).toBeDefined();
      expect(result.costs?.length).toBeGreaterThan(0);
    });

    it("should handle missing stats-cache.json gracefully", async () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        if (typeof path === "string" && path.includes("stats-cache")) return false;
        if (typeof path === "string" && path.includes(".claude")) return true;
        return false;
      });
      vi.mocked(readFile).mockRejectedValue(new Error("ENOENT"));
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      // Should not throw, may return error or partial data
      expect(result.providerId).toBe("claude");
    });

    it("should handle malformed JSON in stats-cache.json", async () => {
      vi.mocked(readFile).mockResolvedValue("not valid json");
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      // Should handle gracefully, not throw
      expect(result.providerId).toBe("claude");
    });

    it("should include raw data with session statistics", async () => {
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          modelUsage: {},
          dailyActivity: [{ date: "2026-01-20", messageCount: 5, sessionCount: 2, toolCallCount: 10 }],
          dailyModelTokens: [],
          totalSessions: 100,
          totalMessages: 500,
          lastComputedDate: "2026-01-20",
        }),
      );
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.raw?.totalSessions).toBe(100);
      expect(result.raw?.totalMessages).toBe(500);
    });
  });

  describe("fetchUsage - Error Handling", () => {
    it("should handle network errors gracefully", async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network error")));
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error("no keychain");
      });
      vi.mocked(cookies.getClaudeSessionFromAnyBrowser).mockResolvedValue({
        error: "No cookie",
      });
      vi.mocked(readFile).mockRejectedValue(new Error("ENOENT"));
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
      expect(result.error).toBeDefined();
    });

    it("should handle HTTP 500 errors", async () => {
      const keychainData = { claudeAiOauth: { accessToken: "token" } };
      vi.mocked(execSync).mockReturnValue(JSON.stringify(keychainData));

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: false,
          status: 500,
          text: async () => "Internal Server Error",
        }),
      );

      vi.mocked(readFile).mockRejectedValue(new Error("ENOENT"));
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
    });

    it("should handle rate limit (429) errors", async () => {
      const keychainData = { claudeAiOauth: { accessToken: "token" } };
      vi.mocked(execSync).mockReturnValue(JSON.stringify(keychainData));

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: false,
          status: 429,
          text: async () => "Rate limited",
        }),
      );

      vi.mocked(readFile).mockRejectedValue(new Error("ENOENT"));
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
    });

    it("should provide actionable connection error for not installed state", async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error("not found");
      });
      vi.mocked(cookies.getClaudeSessionFromAnyBrowser).mockResolvedValue({
        error: "No cookie",
      });
      vi.mocked(readFile).mockRejectedValue(new Error("ENOENT"));
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.connectionError).toBeDefined();
      expect(result.connectionError?.message).toContain("not installed");
      expect(result.connectionError?.actionLabel).toBeDefined();
    });
  });

  describe("fetchUsage - Cost Calculation", () => {
    beforeEach(() => {
      const keychainData = { claudeAiOauth: { accessToken: "valid-token" } };
      vi.mocked(execSync).mockReturnValue(JSON.stringify(keychainData));
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            five_hour: { utilization: 50 },
          }),
        }),
      );
    });

    it("should calculate costs from model usage data", async () => {
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          modelUsage: {
            "claude-sonnet-4-5-20250929": {
              inputTokens: 1000000,
              outputTokens: 500000,
              cacheReadInputTokens: 100000,
              cacheCreationInputTokens: 50000,
              webSearchRequests: 0,
              costUSD: 10.5,
            },
          },
          dailyActivity: [],
          dailyModelTokens: [],
          totalSessions: 10,
          totalMessages: 50,
        }),
      );
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      expect(result.costs).toBeDefined();
      const monthlyCost = result.costs?.find((c) => c.period === "month");
      expect(monthlyCost).toBeDefined();
      expect(monthlyCost?.amount).toBeGreaterThan(0);
    });

    it("should include cache percentage in cost metrics", async () => {
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          modelUsage: {
            "claude-sonnet-4-5-20250929": {
              inputTokens: 1000,
              outputTokens: 1000,
              cacheReadInputTokens: 500,
              cacheCreationInputTokens: 500,
              webSearchRequests: 0,
              costUSD: 0.01,
            },
          },
          dailyActivity: [],
          dailyModelTokens: [],
          totalSessions: 1,
          totalMessages: 1,
        }),
      );
      vi.mocked(readdir).mockResolvedValue([]);

      const result = await claudeProvider.fetchUsage(mockAccount);

      const monthlyCost = result.costs?.find((c) => c.period === "month");
      expect(monthlyCost?.cachePercent).toBeDefined();
      expect(monthlyCost?.cachePercent).toBeGreaterThan(0);
    });
  });
});
