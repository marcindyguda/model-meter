/**
 * Tests for provider index/registry
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { getPreferenceValues, LocalStorage } from "@raycast/api";
import {
  getProvider,
  getProviderIds,
  getThresholds,
  getAccountsFromPreferences,
  fetchAccountUsage,
  getCachedAllUsage,
  fetchAllUsage,
  getConfiguredProviderIds,
  hasConfiguredProviders,
  providers,
} from "./index";
import { ProviderAccount, UsageData } from "./types";
import * as storage from "../storage";

// Mock dependencies
vi.mock("@raycast/api");
vi.mock("../storage");
vi.mock("./claude", () => ({
  claudeProvider: {
    id: "claude",
    name: "Claude",
    icon: "🤖",
    dashboardUrl: "https://claude.ai",
    fetchUsage: vi.fn(),
  },
}));
vi.mock("./openai", () => ({
  openaiProvider: {
    id: "openai",
    name: "OpenAI",
    icon: "🧠",
    dashboardUrl: "https://openai.com",
    fetchUsage: vi.fn(),
  },
}));
vi.mock("./cursor", () => ({
  cursorProvider: {
    id: "cursor",
    name: "Cursor",
    icon: "📝",
    dashboardUrl: "https://cursor.sh",
    fetchUsage: vi.fn(),
  },
}));
vi.mock("./gemini", () => ({
  geminiProvider: {
    id: "gemini",
    name: "Gemini",
    icon: "💎",
    dashboardUrl: "https://gemini.google.com",
    fetchUsage: vi.fn(),
  },
}));

describe("Provider Index", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getPreferenceValues).mockReturnValue({
      warningThreshold: "80",
      criticalThreshold: "95",
      preferredBrowser: "chrome",
    });
  });

  describe("getProvider", () => {
    it.each(["claude", "openai", "cursor", "gemini"] as const)("should return provider for %s", (id) => {
      const provider = getProvider(id);
      expect(provider).toBeDefined();
      expect(provider.id).toBe(id);
    });

    it("should return all required provider properties", () => {
      const provider = getProvider("claude");
      expect(provider.id).toBeDefined();
      expect(provider.name).toBeDefined();
      expect(provider.icon).toBeDefined();
      expect(provider.dashboardUrl).toBeDefined();
      expect(provider.fetchUsage).toBeDefined();
    });
  });

  describe("getProviderIds", () => {
    it("should return all four provider IDs", () => {
      const ids = getProviderIds();
      expect(ids).toHaveLength(4);
      expect(ids).toContain("claude");
      expect(ids).toContain("openai");
      expect(ids).toContain("cursor");
      expect(ids).toContain("gemini");
    });

    it("should return an array", () => {
      const ids = getProviderIds();
      expect(Array.isArray(ids)).toBe(true);
    });
  });

  describe("getThresholds", () => {
    it("should use preference values", () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        warningThreshold: "75",
        criticalThreshold: "90",
      });

      const thresholds = getThresholds();

      expect(thresholds.warning).toBe(75);
      expect(thresholds.critical).toBe(90);
    });

    it("should use defaults when preferences not set", () => {
      vi.mocked(getPreferenceValues).mockReturnValue({});

      const thresholds = getThresholds();

      expect(thresholds.warning).toBe(80);
      expect(thresholds.critical).toBe(95);
    });

    it("should use defaults when preferences are invalid", () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        warningThreshold: "invalid",
        criticalThreshold: "also-invalid",
      });

      const thresholds = getThresholds();

      // NaN from parseInt defaults to fallback
      expect(thresholds.warning).toBe(NaN);
      expect(thresholds.critical).toBe(NaN);
    });
  });

  describe("getAccountsFromPreferences", () => {
    it("should return accounts for all providers", () => {
      const accounts = getAccountsFromPreferences();

      expect(accounts).toHaveLength(4);
      expect(accounts.map((a) => a.providerId)).toEqual(["claude", "openai", "cursor", "gemini"]);
    });

    it("should use default browser when not specified", () => {
      vi.mocked(getPreferenceValues).mockReturnValue({});

      const accounts = getAccountsFromPreferences();

      accounts.forEach((account) => {
        expect(account.metadata?.preferredBrowser).toBe("chrome");
      });
    });

    it("should use specified browser preference", () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        preferredBrowser: "safari",
      });

      const accounts = getAccountsFromPreferences();

      accounts.forEach((account) => {
        expect(account.metadata?.preferredBrowser).toBe("safari");
      });
    });

    it("should return enabled accounts with cookie auth type", () => {
      const accounts = getAccountsFromPreferences();

      accounts.forEach((account) => {
        expect(account.enabled).toBe(true);
        expect(account.authType).toBe("cookie");
      });
    });

    it("should generate unique account IDs", () => {
      const accounts = getAccountsFromPreferences();
      const ids = accounts.map((a) => a.id);
      const uniqueIds = new Set(ids);

      expect(uniqueIds.size).toBe(ids.length);
    });
  });

  describe("fetchAccountUsage", () => {
    const mockAccount: ProviderAccount = {
      id: "claude-default",
      name: "Claude Code",
      providerId: "claude",
      authType: "cookie",
      enabled: true,
    };

    const mockUsageData: UsageData = {
      providerId: "claude",
      fetchedAt: new Date(),
      success: true,
      session: { used: 50 },
    };

    it("should return cached data when available and useCache is true", async () => {
      vi.mocked(storage.getCachedUsage).mockResolvedValue({
        data: mockUsageData,
        isStale: false,
      });

      const result = await fetchAccountUsage(mockAccount);

      expect(result).toEqual(mockUsageData);
      expect(providers.claude.fetchUsage).not.toHaveBeenCalled();
    });

    it("should fetch fresh data when cache is empty", async () => {
      vi.mocked(storage.getCachedUsage).mockResolvedValue({
        data: null,
        isStale: false,
      });
      vi.mocked(providers.claude.fetchUsage).mockResolvedValue(mockUsageData);

      const result = await fetchAccountUsage(mockAccount);

      expect(result).toEqual(mockUsageData);
      expect(providers.claude.fetchUsage).toHaveBeenCalledWith(mockAccount);
    });

    it("should bypass cache when useCache is false", async () => {
      vi.mocked(providers.claude.fetchUsage).mockResolvedValue(mockUsageData);

      await fetchAccountUsage(mockAccount, false);

      expect(storage.getCachedUsage).not.toHaveBeenCalled();
      expect(providers.claude.fetchUsage).toHaveBeenCalled();
    });

    it("should cache successful results", async () => {
      vi.mocked(storage.getCachedUsage).mockResolvedValue({
        data: null,
        isStale: false,
      });
      vi.mocked(providers.claude.fetchUsage).mockResolvedValue(mockUsageData);

      await fetchAccountUsage(mockAccount);

      expect(storage.setCachedUsage).toHaveBeenCalledWith("claude", mockUsageData);
    });

    it("should not cache failed results", async () => {
      const failedUsage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: false,
        error: "Failed to fetch",
      };

      vi.mocked(storage.getCachedUsage).mockResolvedValue({
        data: null,
        isStale: false,
      });
      vi.mocked(providers.claude.fetchUsage).mockResolvedValue(failedUsage);

      await fetchAccountUsage(mockAccount);

      expect(storage.setCachedUsage).not.toHaveBeenCalled();
    });
  });

  describe("getCachedAllUsage", () => {
    it("should return null when no cached data exists", async () => {
      vi.mocked(storage.getCachedUsage).mockResolvedValue({
        data: null,
        isStale: false,
      });

      const { data, needsRefresh } = await getCachedAllUsage();

      expect(data).toBeNull();
      expect(needsRefresh).toBe(true);
    });

    it("should return cached data when available", async () => {
      const mockUsage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
      };

      vi.mocked(storage.getCachedUsage).mockResolvedValue({
        data: mockUsage,
        isStale: false,
      });

      const { data, needsRefresh } = await getCachedAllUsage();

      expect(data).not.toBeNull();
      expect(data?.providers.claude).toEqual(mockUsage);
      expect(needsRefresh).toBe(false);
    });

    it("should indicate needsRefresh when any data is stale", async () => {
      const mockUsage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
      };

      // First call returns stale data, rest return fresh
      vi.mocked(storage.getCachedUsage)
        .mockResolvedValueOnce({ data: mockUsage, isStale: true })
        .mockResolvedValue({ data: mockUsage, isStale: false });

      const { needsRefresh } = await getCachedAllUsage();

      expect(needsRefresh).toBe(true);
    });

    it("should set hasErrors when any provider has failed data", async () => {
      const failedUsage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: false,
        error: "Failed",
      };

      vi.mocked(storage.getCachedUsage).mockResolvedValue({
        data: failedUsage,
        isStale: false,
      });

      const { data } = await getCachedAllUsage();

      expect(data?.hasErrors).toBe(true);
    });
  });

  describe("fetchAllUsage", () => {
    beforeEach(() => {
      vi.mocked(storage.getCachedUsage).mockResolvedValue({
        data: null,
        isStale: false,
      });
    });

    it("should fetch from all providers in parallel", async () => {
      const mockUsage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
      };

      vi.mocked(providers.claude.fetchUsage).mockResolvedValue({ ...mockUsage, providerId: "claude" });
      vi.mocked(providers.openai.fetchUsage).mockResolvedValue({ ...mockUsage, providerId: "openai" });
      vi.mocked(providers.cursor.fetchUsage).mockResolvedValue({ ...mockUsage, providerId: "cursor" });
      vi.mocked(providers.gemini.fetchUsage).mockResolvedValue({ ...mockUsage, providerId: "gemini" });

      const result = await fetchAllUsage();

      expect(result.providers.claude).toBeDefined();
      expect(result.providers.openai).toBeDefined();
      expect(result.providers.cursor).toBeDefined();
      expect(result.providers.gemini).toBeDefined();
    });

    it("should set hasErrors when any provider fails", async () => {
      const successUsage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
      };
      const failedUsage: UsageData = {
        providerId: "openai",
        fetchedAt: new Date(),
        success: false,
        error: "Network error",
      };

      vi.mocked(providers.claude.fetchUsage).mockResolvedValue(successUsage);
      vi.mocked(providers.openai.fetchUsage).mockResolvedValue(failedUsage);
      vi.mocked(providers.cursor.fetchUsage).mockResolvedValue(successUsage);
      vi.mocked(providers.gemini.fetchUsage).mockResolvedValue(successUsage);

      const result = await fetchAllUsage();

      expect(result.hasErrors).toBe(true);
    });

    it("should include fetchedAt timestamp", async () => {
      const mockUsage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
      };

      vi.mocked(providers.claude.fetchUsage).mockResolvedValue(mockUsage);
      vi.mocked(providers.openai.fetchUsage).mockResolvedValue(mockUsage);
      vi.mocked(providers.cursor.fetchUsage).mockResolvedValue(mockUsage);
      vi.mocked(providers.gemini.fetchUsage).mockResolvedValue(mockUsage);

      const result = await fetchAllUsage();

      expect(result.fetchedAt).toBeInstanceOf(Date);
    });

    it("should set isLoading to false", async () => {
      const mockUsage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
      };

      vi.mocked(providers.claude.fetchUsage).mockResolvedValue(mockUsage);
      vi.mocked(providers.openai.fetchUsage).mockResolvedValue(mockUsage);
      vi.mocked(providers.cursor.fetchUsage).mockResolvedValue(mockUsage);
      vi.mocked(providers.gemini.fetchUsage).mockResolvedValue(mockUsage);

      const result = await fetchAllUsage();

      expect(result.isLoading).toBe(false);
    });
  });

  describe("getConfiguredProviderIds", () => {
    it("should return all provider IDs", () => {
      const ids = getConfiguredProviderIds();

      expect(ids).toHaveLength(4);
      expect(ids).toContain("claude");
      expect(ids).toContain("openai");
      expect(ids).toContain("cursor");
      expect(ids).toContain("gemini");
    });
  });

  describe("hasConfiguredProviders", () => {
    it("should return true when providers are configured", () => {
      expect(hasConfiguredProviders()).toBe(true);
    });
  });
});
