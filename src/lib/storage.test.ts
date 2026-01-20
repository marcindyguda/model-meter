/**
 * Tests for storage functions
 */

import { describe, it, expect, beforeEach, vi } from "vitest";
import { LocalStorage } from "@raycast/api";
import { isFirstRun, markInitialized, clearAllCache, hasNotified, markNotified, resetNotificationState } from "./storage";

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
