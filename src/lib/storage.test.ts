/**
 * Tests for storage functions
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { LocalStorage, getPreferenceValues } from "@raycast/api";
import {
  isFirstRun,
  markInitialized,
  clearAllCache,
  clearProviderCache,
  hasNotified,
  markNotified,
  resetNotificationState,
  getCachedUsage,
  setCachedUsage,
} from "./storage";
import { UsageData } from "./providers/types";

// The @raycast/api mock is auto-loaded from __mocks__ directory

describe("First Run Detection", () => {
  beforeEach(async () => {
    // Reset storage before each test
    (LocalStorage as any)._reset();
    vi.clearAllMocks();
  });

  it("should return true on first run when not initialized", async () => {
    const result = await isFirstRun();
    expect(result).toBe(true);
  });

  it("should return false after markInitialized is called", async () => {
    await markInitialized();
    const result = await isFirstRun();
    expect(result).toBe(false);
  });

  it("should persist initialization across calls", async () => {
    // First call - not initialized
    expect(await isFirstRun()).toBe(true);

    // Initialize
    await markInitialized();

    // Should now be false
    expect(await isFirstRun()).toBe(false);
    expect(await isFirstRun()).toBe(false); // Still false
  });
});

describe("Cache Management", () => {
  beforeEach(async () => {
    (LocalStorage as any)._reset();
    vi.clearAllMocks();
  });

  it("should clear all cache keys", async () => {
    // Set up some cache data
    await LocalStorage.setItem("model_meter_cache_claude", JSON.stringify({ data: "test" }));
    await LocalStorage.setItem("model_meter_cache_openai", JSON.stringify({ data: "test" }));
    await LocalStorage.setItem("other_key", "should not be cleared");

    await clearAllCache();

    // Cache keys should be cleared
    const allItems = await LocalStorage.allItems();
    expect(allItems["model_meter_cache_claude"]).toBeUndefined();
    expect(allItems["model_meter_cache_openai"]).toBeUndefined();
    // Non-cache keys should remain
    expect(allItems["other_key"]).toBe("should not be cleared");
  });
});

describe("Notification State", () => {
  beforeEach(async () => {
    (LocalStorage as any)._reset();
    vi.clearAllMocks();
  });

  it("should return false when no notification has been sent", async () => {
    const result = await hasNotified("claude", "warning");
    expect(result).toBe(false);
  });

  it("should return true after marking warning notified", async () => {
    await markNotified("claude", "warning");
    const result = await hasNotified("claude", "warning");
    expect(result).toBe(true);
  });

  it("should return true for warning if critical was already notified", async () => {
    await markNotified("claude", "critical");
    const result = await hasNotified("claude", "warning");
    expect(result).toBe(true);
  });

  it("should return false for critical if only warning was notified", async () => {
    await markNotified("claude", "warning");
    const result = await hasNotified("claude", "critical");
    expect(result).toBe(false);
  });

  it("should reset notification state", async () => {
    await markNotified("claude", "critical");
    expect(await hasNotified("claude", "critical")).toBe(true);

    await resetNotificationState("claude");
    expect(await hasNotified("claude", "critical")).toBe(false);
  });

  it("should track notifications separately per provider", async () => {
    await markNotified("claude", "warning");

    expect(await hasNotified("claude", "warning")).toBe(true);
    expect(await hasNotified("openai", "warning")).toBe(false);
  });
});

describe("Cache Operations", () => {
  beforeEach(async () => {
    (LocalStorage as any)._reset();
    vi.clearAllMocks();
    vi.mocked(getPreferenceValues).mockReturnValue({
      refreshInterval: "5",
    });
  });

  describe("getCachedUsage", () => {
    it("should return null when cache miss", async () => {
      const result = await getCachedUsage("claude");
      expect(result.data).toBeNull();
      expect(result.isStale).toBe(false);
    });

    it("should return fresh data when within TTL", async () => {
      const usageData: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
      };

      await LocalStorage.setItem(
        "model_meter_cache_claude",
        JSON.stringify({
          data: usageData,
          cachedAt: Date.now(),
        }),
      );

      const result = await getCachedUsage("claude");
      expect(result.data).not.toBeNull();
      expect(result.data?.session?.used).toBe(50);
      expect(result.isStale).toBe(false);
    });

    it("should return null for stale data by default", async () => {
      const usageData: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
      };

      // Cache data from 10 minutes ago (beyond 5 min TTL)
      await LocalStorage.setItem(
        "model_meter_cache_claude",
        JSON.stringify({
          data: usageData,
          cachedAt: Date.now() - 10 * 60 * 1000,
        }),
      );

      const result = await getCachedUsage("claude");
      expect(result.data).toBeNull();
      expect(result.isStale).toBe(true);
    });

    it("should return stale data when allowStale=true", async () => {
      const usageData: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
      };

      // Cache data from 10 minutes ago
      await LocalStorage.setItem(
        "model_meter_cache_claude",
        JSON.stringify({
          data: usageData,
          cachedAt: Date.now() - 10 * 60 * 1000,
        }),
      );

      const result = await getCachedUsage("claude", true);
      expect(result.data).not.toBeNull();
      expect(result.data?.session?.used).toBe(50);
      expect(result.isStale).toBe(true);
    });

    it("should restore Date objects from cache", async () => {
      const resetDate = new Date("2024-06-01T00:00:00Z");
      const usageData: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50, resetsAt: resetDate },
        weekly: { used: 30, resetsAt: resetDate },
        monthly: { used: 20, resetsAt: resetDate },
      };

      await LocalStorage.setItem(
        "model_meter_cache_claude",
        JSON.stringify({
          data: usageData,
          cachedAt: Date.now(),
        }),
      );

      const result = await getCachedUsage("claude");
      expect(result.data?.fetchedAt).toBeInstanceOf(Date);
      expect(result.data?.session?.resetsAt).toBeInstanceOf(Date);
      expect(result.data?.weekly?.resetsAt).toBeInstanceOf(Date);
      expect(result.data?.monthly?.resetsAt).toBeInstanceOf(Date);
    });

    it("should handle invalid JSON gracefully", async () => {
      await LocalStorage.setItem("model_meter_cache_claude", "not-valid-json");

      const result = await getCachedUsage("claude");
      expect(result.data).toBeNull();
      expect(result.isStale).toBe(false);
    });

    it("should respect custom refresh interval preference", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        refreshInterval: "1", // 1 minute
      });

      const usageData: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
      };

      // Cache data from 2 minutes ago (beyond 1 min TTL)
      await LocalStorage.setItem(
        "model_meter_cache_claude",
        JSON.stringify({
          data: usageData,
          cachedAt: Date.now() - 2 * 60 * 1000,
        }),
      );

      const result = await getCachedUsage("claude");
      expect(result.data).toBeNull();
      expect(result.isStale).toBe(true);
    });

    it("should default to 5 minutes when preference is invalid", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        refreshInterval: "invalid",
      });

      const usageData: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
      };

      // Cache data from 3 minutes ago (within default 5 min TTL)
      await LocalStorage.setItem(
        "model_meter_cache_claude",
        JSON.stringify({
          data: usageData,
          cachedAt: Date.now() - 3 * 60 * 1000,
        }),
      );

      // NaN from parseInt will cause 5 to be used
      const result = await getCachedUsage("claude");
      expect(result.data).not.toBeNull();
      expect(result.isStale).toBe(false);
    });
  });

  describe("setCachedUsage", () => {
    it("should store usage data in cache", async () => {
      const usageData: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 75 },
      };

      await setCachedUsage("claude", usageData);

      const stored = await LocalStorage.getItem("model_meter_cache_claude");
      expect(stored).toBeDefined();
      const parsed = JSON.parse(stored as string);
      expect(parsed.data.session.used).toBe(75);
      expect(parsed.cachedAt).toBeDefined();
    });

    it("should overwrite existing cache", async () => {
      const usageData1: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
      };

      const usageData2: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 75 },
      };

      await setCachedUsage("claude", usageData1);
      await setCachedUsage("claude", usageData2);

      const stored = await LocalStorage.getItem("model_meter_cache_claude");
      const parsed = JSON.parse(stored as string);
      expect(parsed.data.session.used).toBe(75);
    });
  });

  describe("clearProviderCache", () => {
    it("should clear cache for specific provider only", async () => {
      const usageData: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
      };

      await LocalStorage.setItem(
        "model_meter_cache_claude",
        JSON.stringify({ data: usageData, cachedAt: Date.now() }),
      );
      await LocalStorage.setItem(
        "model_meter_cache_openai",
        JSON.stringify({ data: { ...usageData, providerId: "openai" }, cachedAt: Date.now() }),
      );

      await clearProviderCache("claude");

      const claudeCache = await LocalStorage.getItem("model_meter_cache_claude");
      const openaiCache = await LocalStorage.getItem("model_meter_cache_openai");

      expect(claudeCache).toBeNull();
      expect(openaiCache).not.toBeNull();
    });

    it("should not throw when cache does not exist", async () => {
      await expect(clearProviderCache("claude")).resolves.not.toThrow();
    });
  });
});

describe("clearAllCache", () => {
  beforeEach(async () => {
    (LocalStorage as any)._reset();
    vi.clearAllMocks();
  });

  it("should only clear model_meter_cache_ prefixed keys", async () => {
    await LocalStorage.setItem("model_meter_cache_claude", JSON.stringify({ data: "test" }));
    await LocalStorage.setItem("model_meter_cache_openai", JSON.stringify({ data: "test" }));
    await LocalStorage.setItem("model_meter_notified_claude", JSON.stringify({ level: "warning" }));
    await LocalStorage.setItem("other_app_key", "should remain");

    await clearAllCache();

    const allItems = await LocalStorage.allItems();
    expect(allItems["model_meter_cache_claude"]).toBeUndefined();
    expect(allItems["model_meter_cache_openai"]).toBeUndefined();
    // Notification state should remain
    expect(allItems["model_meter_notified_claude"]).toBeDefined();
    // Other keys should remain
    expect(allItems["other_app_key"]).toBe("should remain");
  });
});
