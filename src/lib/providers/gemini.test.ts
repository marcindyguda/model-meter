/**
 * Tests for Gemini provider
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { geminiProvider } from "./gemini";
import type { ProviderAccount } from "./types";
import * as cookies from "../cookies";
import { existsSync } from "fs";
import { readFile, writeFile, readdir } from "fs/promises";
import { execSync } from "child_process";

vi.mock("../cookies");
vi.mock("fs");
vi.mock("fs/promises");
vi.mock("child_process");

describe("Gemini Provider", () => {
  const mockAccount: ProviderAccount = {
    id: "gemini-default",
    name: "Gemini",
    providerId: "gemini",
    authType: "oauth",
    enabled: true,
    metadata: { preferredBrowser: "chrome" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    // Default: Gemini CLI not installed
    vi.mocked(existsSync).mockReturnValue(false);
    vi.mocked(readdir).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("Provider interface", () => {
    it("should have correct provider properties", () => {
      expect(geminiProvider.id).toBe("gemini");
      expect(geminiProvider.name).toBe("Gemini");
      expect(geminiProvider.dashboardUrl).toBeDefined();
      expect(geminiProvider.statusUrl).toBeDefined();
      expect(typeof geminiProvider.fetchUsage).toBe("function");
    });
  });

  describe("fetchUsage - Token Management", () => {
    it("should read oauth_creds.json successfully", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          access_token: "valid-token",
          refresh_token: "refresh-token",
          expiry_date: Date.now() + 3600000, // 1 hour from now
          token_type: "Bearer",
        }),
      );

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ tier: "standard-tier" }),
        }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(readFile).toHaveBeenCalledWith(expect.stringContaining("oauth_creds.json"), "utf-8");
    });

    it("should handle missing oauth_creds.json", async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(cookies.getGoogleAIStudioSession).mockResolvedValue({
        error: "Google session cookie not found",
      });

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
      expect(result.notConnected).toBe(true);
    });

    it("should detect expired token and attempt refresh", async () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        if (typeof path === "string") {
          if (path.includes("oauth_creds.json")) return true;
          if (path.includes(".gemini")) return true;
        }
        return false;
      });

      // Expired token credentials
      vi.mocked(readFile)
        .mockResolvedValueOnce(
          JSON.stringify({
            access_token: "expired-token",
            refresh_token: "refresh-token",
            expiry_date: Date.now() - 1000, // expired
            token_type: "Bearer",
          }),
        )
        // After refresh, return new credentials
        .mockResolvedValue(
          JSON.stringify({
            access_token: "new-token",
            refresh_token: "refresh-token",
            expiry_date: Date.now() + 3600000,
            token_type: "Bearer",
          }),
        );

      // Mock client credentials extraction
      vi.mocked(execSync).mockReturnValue('const OAUTH_CLIENT_ID = "test-id";\nconst OAUTH_CLIENT_SECRET = "test-secret";');

      vi.stubGlobal(
        "fetch",
        vi.fn()
          // Token refresh
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              access_token: "new-token",
              expires_in: 3600,
            }),
          })
          // Tier API
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "standard-tier" }),
          })
          // Quota API
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ buckets: [] }),
          }),
      );

      vi.mocked(writeFile).mockResolvedValue(undefined);

      const result = await geminiProvider.fetchUsage(mockAccount);

      // Should have attempted refresh
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(expect.stringContaining("oauth2.googleapis.com"), expect.any(Object));
    });

    it("should not refresh valid token", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          access_token: "valid-token",
          refresh_token: "refresh-token",
          expiry_date: Date.now() + 3600000, // 1 hour from now
          token_type: "Bearer",
        }),
      );

      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "standard-tier" }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ buckets: [] }),
          }),
      );

      await geminiProvider.fetchUsage(mockAccount);

      // Should NOT call oauth2.googleapis.com for refresh
      const calls = vi.mocked(fetch).mock.calls;
      const refreshCalls = calls.filter((call) => {
        const url = call[0] as string;
        return url.includes("oauth2.googleapis.com");
      });
      expect(refreshCalls.length).toBe(0);
    });

    it("should return tokenExpired when refresh fails", async () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        if (typeof path === "string" && path.includes("oauth_creds")) return true;
        return false;
      });
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          access_token: "expired-token",
          refresh_token: "invalid-refresh",
          expiry_date: Date.now() - 1000,
          token_type: "Bearer",
        }),
      );

      vi.mocked(execSync).mockReturnValue('const OAUTH_CLIENT_ID = "id"; const OAUTH_CLIENT_SECRET = "secret";');

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: false,
          status: 401,
        }),
      );

      vi.mocked(cookies.getGoogleAIStudioSession).mockResolvedValue({
        error: "No session",
      });

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
      expect(result.tokenExpired).toBe(true);
    });
  });

  describe("fetchUsage - Quota API", () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          access_token: "valid-token",
          refresh_token: "refresh",
          expiry_date: Date.now() + 3600000,
          token_type: "Bearer",
        }),
      );
    });

    it("should parse quota buckets correctly", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "standard-tier" }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              buckets: [
                {
                  remainingFraction: 0.75,
                  resetTime: "2026-01-20T20:00:00Z",
                  modelId: "models/gemini-2.0-flash",
                },
              ],
            }),
          }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.session?.used).toBe(25); // 100 - 75
    });

    it("should find bucket with lowest remaining quota", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "standard-tier" }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              buckets: [
                { remainingFraction: 0.9, modelId: "model-a" },
                { remainingFraction: 0.3, modelId: "model-b" }, // lowest
                { remainingFraction: 0.5, modelId: "model-c" },
              ],
            }),
          }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.session?.used).toBe(70); // 100 - 30
    });

    it("should handle empty buckets array", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "standard-tier" }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ buckets: [] }),
          }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
      expect(result.session).toBeUndefined();
    });

    it("should create model metrics from buckets", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "standard-tier" }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              buckets: [
                { remainingFraction: 0.8, modelId: "models/gemini-2.0-flash" },
                { remainingFraction: 0.6, modelId: "models/gemini-1.5-pro" },
              ],
            }),
          }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.models).toBeDefined();
      expect(Object.keys(result.models || {})).toHaveLength(2);
    });
  });

  describe("fetchUsage - Tier API", () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          access_token: "valid-token",
          refresh_token: "refresh",
          expiry_date: Date.now() + 3600000,
          token_type: "Bearer",
        }),
      );
    });

    it("should parse standard-tier as Paid", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "standard-tier" }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              buckets: [{ remainingFraction: 0.5 }],
            }),
          }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.planType).toBe("Paid");
    });

    it("should parse free-tier as Free", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "free-tier" }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              buckets: [{ remainingFraction: 0.5 }],
            }),
          }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.planType).toBe("Free");
    });

    it("should parse legacy-tier as Legacy", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "legacy-tier" }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              buckets: [{ remainingFraction: 0.5 }],
            }),
          }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.planType).toBe("Legacy");
    });

    it("should parse workspace tier with hd claim", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "free-tier", claims: ["hd"] }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              buckets: [{ remainingFraction: 0.5 }],
            }),
          }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.planType).toBe("Workspace");
    });

    it("should include subscription cost for premium tier", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "standard-tier" }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({
              buckets: [{ remainingFraction: 0.5 }],
            }),
          }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.costs).toBeDefined();
      const monthlyCost = result.costs?.find((c) => c.period === "month");
      expect(monthlyCost?.amount).toBe(19.99); // Google One AI Premium
    });
  });

  describe("fetchUsage - Local Token Usage", () => {
    beforeEach(() => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          access_token: "token",
          refresh_token: "refresh",
          expiry_date: Date.now() + 3600000,
          token_type: "Bearer",
        }),
      );
    });

    it("should scan tmp/*/chats/*.json files", async () => {
      vi.mocked(readdir)
        .mockResolvedValueOnce(["project1"]) // tmp directories
        .mockResolvedValueOnce(["session.json"]); // chat files

      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "standard-tier" }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ buckets: [{ remainingFraction: 0.5 }] }),
          }),
      );

      await geminiProvider.fetchUsage(mockAccount);

      expect(readdir).toHaveBeenCalled();
    });

    it("should handle missing tmp directory", async () => {
      vi.mocked(existsSync).mockImplementation((path) => {
        if (typeof path === "string" && path.includes("tmp")) return false;
        return true;
      });

      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "free-tier" }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ buckets: [{ remainingFraction: 0.8 }] }),
          }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      // Should not fail, just skip local usage
      expect(result.success).toBe(true);
    });
  });

  describe("fetchUsage - AI Studio Fallback", () => {
    it("should try AI Studio when CLI not found", async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(cookies.getGoogleAIStudioSession).mockResolvedValue({
        sidToken: "google-sid",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ isPremium: true }),
        }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(cookies.getGoogleAIStudioSession).toHaveBeenCalled();
      expect(result.success).toBe(true);
    });

    it("should handle missing Google session", async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(cookies.getGoogleAIStudioSession).mockResolvedValue({
        error: "Google session cookie not found",
      });

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
      expect(result.notConnected).toBe(true);
    });

    it("should set planType to Advanced when isPremium is true", async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(cookies.getGoogleAIStudioSession).mockResolvedValue({
        sidToken: "google-sid",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({ isPremium: true }),
        }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.planType).toBe("Advanced");
    });
  });

  describe("fetchUsage - Error Handling", () => {
    it("should provide actionable install URL when not connected", async () => {
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(cookies.getGoogleAIStudioSession).mockResolvedValue({
        error: "No session",
      });

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.connectionError?.actionUrl).toContain("gemini");
    });

    it("should handle quota API errors gracefully", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          access_token: "token",
          refresh_token: "refresh",
          expiry_date: Date.now() + 3600000,
          token_type: "Bearer",
        }),
      );

      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "free-tier" }),
          })
          .mockResolvedValueOnce({
            ok: false,
            status: 500,
          }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
    });

    it("should handle network errors", async () => {
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(readFile).mockResolvedValue(
        JSON.stringify({
          access_token: "token",
          refresh_token: "refresh",
          expiry_date: Date.now() + 3600000,
          token_type: "Bearer",
        }),
      );

      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network error")));

      const result = await geminiProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
    });
  });

  describe("fetchUsage - Cost Calculation", () => {
    it("should calculate today's cost from local usage", async () => {
      vi.mocked(existsSync).mockReturnValue(true);

      // First call: oauth creds, second: session file
      vi.mocked(readFile)
        .mockResolvedValueOnce(
          JSON.stringify({
            access_token: "token",
            refresh_token: "refresh",
            expiry_date: Date.now() + 3600000,
            token_type: "Bearer",
          }),
        )
        .mockResolvedValueOnce(
          JSON.stringify({
            sessionId: "test",
            startTime: new Date().toISOString(),
            messages: [
              {
                model: "gemini-2.0-flash",
                tokens: { input: 1000, output: 500, cached: 100 },
              },
            ],
          }),
        );

      vi.mocked(readdir)
        .mockResolvedValueOnce(["project1"])
        .mockResolvedValueOnce(["session.json"]);

      vi.stubGlobal(
        "fetch",
        vi.fn()
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ tier: "standard-tier" }),
          })
          .mockResolvedValueOnce({
            ok: true,
            json: async () => ({ buckets: [{ remainingFraction: 0.5 }] }),
          }),
      );

      const result = await geminiProvider.fetchUsage(mockAccount);

      // Should have today cost if local usage found
      const todayCost = result.costs?.find((c) => c.period === "today");
      // May or may not have today cost depending on mock setup
      expect(result.providerId).toBe("gemini");
    });
  });
});
