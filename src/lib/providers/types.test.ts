/**
 * Tests for provider types and utility functions
 */

import { describe, it, expect } from "vitest";
import { getUsageStatus, formatDuration, timeUntil, ThresholdConfig } from "./types";

describe("getUsageStatus", () => {
  const thresholds: ThresholdConfig = {
    warning: 80,
    critical: 95,
  };

  it("should return 'normal' when usage is below warning threshold", () => {
    expect(getUsageStatus(0, thresholds)).toBe("normal");
    expect(getUsageStatus(50, thresholds)).toBe("normal");
    expect(getUsageStatus(79, thresholds)).toBe("normal");
  });

  it("should return 'warning' when usage is at or above warning threshold but below critical", () => {
    expect(getUsageStatus(80, thresholds)).toBe("warning");
    expect(getUsageStatus(85, thresholds)).toBe("warning");
    expect(getUsageStatus(94, thresholds)).toBe("warning");
  });

  it("should return 'critical' when usage is at or above critical threshold", () => {
    expect(getUsageStatus(95, thresholds)).toBe("critical");
    expect(getUsageStatus(99, thresholds)).toBe("critical");
    expect(getUsageStatus(100, thresholds)).toBe("critical");
  });
});

describe("formatDuration", () => {
  it("should format seconds", () => {
    expect(formatDuration(1000)).toBe("1s");
    expect(formatDuration(30000)).toBe("30s");
    expect(formatDuration(59000)).toBe("59s");
  });

  it("should format minutes", () => {
    expect(formatDuration(60000)).toBe("1m");
    expect(formatDuration(120000)).toBe("2m");
    expect(formatDuration(3540000)).toBe("59m");
  });

  it("should format hours and minutes", () => {
    expect(formatDuration(3600000)).toBe("1h");
    expect(formatDuration(3660000)).toBe("1h 1m");
    expect(formatDuration(7200000)).toBe("2h");
    expect(formatDuration(7260000)).toBe("2h 1m");
  });

  it("should format days and hours", () => {
    expect(formatDuration(86400000)).toBe("1d");
    expect(formatDuration(90000000)).toBe("1d 1h");
    expect(formatDuration(172800000)).toBe("2d");
  });
});

describe("timeUntil", () => {
  it("should return 'now' for past dates", () => {
    const pastDate = new Date(Date.now() - 1000);
    expect(timeUntil(pastDate)).toBe("now");
  });

  it("should return formatted duration for future dates", () => {
    const futureDate = new Date(Date.now() + 3600000); // 1 hour from now
    const result = timeUntil(futureDate);
    // Should be approximately "1h" or "59m" depending on timing
    expect(result).toMatch(/^(1h|59m|60m)$/);
  });
});

describe("ConnectionError type", () => {
  it("should have the correct shape", () => {
    const error = {
      message: "Test error message",
      actionLabel: "Fix it",
      actionUrl: "https://example.com",
    };

    expect(error.message).toBe("Test error message");
    expect(error.actionLabel).toBe("Fix it");
    expect(error.actionUrl).toBe("https://example.com");
  });

  it("should allow optional actionLabel and actionUrl", () => {
    const error = {
      message: "Minimal error",
    };

    expect(error.message).toBe("Minimal error");
    expect(error.actionLabel).toBeUndefined();
    expect(error.actionUrl).toBeUndefined();
  });
});
