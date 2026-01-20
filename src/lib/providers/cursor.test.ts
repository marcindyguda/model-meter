/**
 * Tests for Cursor provider
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cursorProvider } from "./cursor";
import type { ProviderAccount } from "./types";
import * as cookies from "../cookies";
import { execSync } from "child_process";
import { getPreferenceValues } from "@raycast/api";

vi.mock("../cookies");
vi.mock("child_process");
vi.mock("@raycast/api");

describe("Cursor Provider", () => {
  const mockAccount: ProviderAccount = {
    id: "cursor-default",
    name: "Cursor",
    providerId: "cursor",
    authType: "cookie",
    enabled: true,
    metadata: { preferredBrowser: "chrome" },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(getPreferenceValues).mockReturnValue({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("Provider interface", () => {
    it("should have correct provider properties", () => {
      expect(cursorProvider.id).toBe("cursor");
      expect(cursorProvider.name).toBe("Cursor");
      expect(cursorProvider.dashboardUrl).toBeDefined();
      expect(cursorProvider.statusUrl).toBeDefined();
      expect(typeof cursorProvider.fetchUsage).toBe("function");
    });
  });

  describe("fetchUsage - Tier 1: Manual Token", () => {
    it("should use manual token from preferences first", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        cursorSessionToken: "manual-token",
      });

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          membershipType: "pro",
          individualUsage: {
            plan: { used: 500, limit: 1000, remaining: 500 },
          },
        }),
      });
      vi.stubGlobal("fetch", mockFetch);

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(true);
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining("cursor.com"),
        expect.objectContaining({
          headers: expect.objectContaining({
            Cookie: expect.stringContaining("manual-token"),
          }),
        }),
      );
    });

    it("should skip to tier 2 when manual token returns error", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        cursorSessionToken: "invalid-token",
      });
      vi.mocked(cookies.getCursorSession).mockResolvedValue({
        accessToken: "cookie-token",
        browser: "chrome",
      });

      const mockFetch = vi
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 401 }) // manual token fails
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            membershipType: "pro",
            individualUsage: { plan: { used: 100, limit: 500 } },
          }),
        }); // cookie token succeeds
      vi.stubGlobal("fetch", mockFetch);

      await cursorProvider.fetchUsage(mockAccount);

      expect(cookies.getCursorSession).toHaveBeenCalled();
    });
  });

  describe("fetchUsage - Tier 2: Browser Cookies", () => {
    it("should try browser cookies when no manual token", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({});
      vi.mocked(cookies.getCursorSession).mockResolvedValue({
        accessToken: "cookie-session",
        browser: "chrome",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            membershipType: "free",
            individualUsage: { plan: { used: 100, limit: 500, remaining: 400 } },
          }),
        }),
      );

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(cookies.getCursorSession).toHaveBeenCalled();
      expect(result.success).toBe(true);
    });

    it("should pass preferred browser to getCursorSession", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({});
      vi.mocked(cookies.getCursorSession).mockResolvedValue({
        error: "No cookie found",
      });
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error("not found");
      });

      await cursorProvider.fetchUsage(mockAccount);

      expect(cookies.getCursorSession).toHaveBeenCalledWith("chrome");
    });
  });

  describe("fetchUsage - Tier 3: Keychain", () => {
    it("should fall back to keychain when no cookies", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({});
      vi.mocked(cookies.getCursorSession).mockResolvedValue({
        error: "No cookie found",
      });
      vi.mocked(execSync).mockReturnValue("keychain-token\n");

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            membershipType: "pro",
            subscriptionStatus: "active",
          }),
        }),
      );

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(execSync).toHaveBeenCalledWith(expect.stringContaining("cursor-access-token"), expect.any(Object));
      expect(result.success).toBe(true);
    });

    it("should return partial data from keychain (plan type only, no usage)", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({});
      vi.mocked(cookies.getCursorSession).mockResolvedValue({
        error: "No cookie",
      });
      vi.mocked(execSync).mockReturnValue("keychain-token\n");

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            membershipType: "pro_trial",
            subscriptionStatus: "trialing",
          }),
        }),
      );

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(result.planType).toBeDefined();
      // Keychain API returns plan status but not usage data
    });
  });

  describe("fetchUsage - Web API Parsing", () => {
    beforeEach(() => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        cursorSessionToken: "token",
      });
    });

    it("should parse membershipType correctly", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            membershipType: "pro",
            individualUsage: { plan: { used: 0, limit: 1000 } },
          }),
        }),
      );

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(result.planType).toBe("Pro");
    });

    it("should calculate usage percentage correctly", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            membershipType: "pro",
            individualUsage: { plan: { used: 750, limit: 1000, remaining: 250 } },
          }),
        }),
      );

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(result.session?.used).toBe(75);
    });

    it("should handle plan.limit of zero", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            membershipType: "free",
            individualUsage: { plan: { used: 0, limit: 0 } },
          }),
        }),
      );

      const result = await cursorProvider.fetchUsage(mockAccount);

      // Should not divide by zero
      expect(result.session?.used).toBe(0);
    });

    it("should format pro_trial membership type", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            membershipType: "pro_trial",
            individualUsage: { plan: { used: 100, limit: 500 } },
          }),
        }),
      );

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(result.planType).toBe("Pro trial");
    });

    it("should parse billing cycle dates", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            membershipType: "pro",
            billingCycleStart: "2026-01-01T00:00:00Z",
            billingCycleEnd: "2026-02-01T00:00:00Z",
            individualUsage: { plan: { used: 500, limit: 1000 } },
          }),
        }),
      );

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(result.session?.resetsAt).toBeInstanceOf(Date);
    });

    it("should include monthly cost for Pro plan", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            membershipType: "pro",
            individualUsage: { plan: { used: 100, limit: 500 } },
          }),
        }),
      );

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(result.costs).toBeDefined();
      expect(result.costs?.length).toBeGreaterThan(0);
      expect(result.costs?.[0].amount).toBe(20); // Cursor Pro monthly
    });
  });

  describe("fetchUsage - Error Handling", () => {
    it("should return notConnected when nothing configured", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({});
      vi.mocked(cookies.getCursorSession).mockResolvedValue({
        error: "Cursor session cookie not found",
      });
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error("not found");
      });

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
      expect(result.notConnected).toBe(true);
    });

    it("should provide actionable connection error when not logged in", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({});
      vi.mocked(cookies.getCursorSession).mockResolvedValue({
        error: "Cookie not found",
      });
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error("not found");
      });

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(result.connectionError).toBeDefined();
      expect(result.connectionError?.actionUrl).toContain("cursor");
    });

    it("should handle API errors gracefully", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        cursorSessionToken: "token",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: false,
          status: 500,
        }),
      );

      // Should fall back to cookie
      vi.mocked(cookies.getCursorSession).mockResolvedValue({
        error: "No cookie",
      });
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error("not found");
      });

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
    });

    it("should handle network errors", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        cursorSessionToken: "token",
      });
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Network error")));
      vi.mocked(cookies.getCursorSession).mockResolvedValue({
        error: "No cookie",
      });
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error("not found");
      });

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(result.success).toBe(false);
    });
  });

  describe("fetchUsage - Free Plan", () => {
    it("should not include costs for free plan", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        cursorSessionToken: "token",
      });

      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          ok: true,
          json: async () => ({
            membershipType: "free",
            individualUsage: { plan: { used: 50, limit: 100 } },
          }),
        }),
      );

      const result = await cursorProvider.fetchUsage(mockAccount);

      expect(result.costs).toBeUndefined();
    });
  });
});
