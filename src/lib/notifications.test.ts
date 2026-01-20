/**
 * Tests for notification system
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { checkAndNotify, getProviderStatusIcon, getUsageColor, formatUsageBar } from "./notifications";
import { UsageData, ThresholdConfig } from "./providers/types";
import { showToast, Toast } from "@raycast/api";
import * as storage from "./storage";
import * as providers from "./providers";

// Mock dependencies
vi.mock("@raycast/api");
vi.mock("./storage");
vi.mock("./providers");

describe("notifications", () => {
  const defaultThresholds: ThresholdConfig = {
    warning: 80,
    critical: 95,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    // Default mock implementations
    vi.mocked(providers.getThresholds).mockReturnValue(defaultThresholds);
    vi.mocked(providers.getProvider).mockReturnValue({
      id: "claude",
      name: "Claude",
      icon: "🤖",
      dashboardUrl: "https://claude.ai",
      fetchUsage: vi.fn(),
    });
    vi.mocked(storage.hasNotified).mockResolvedValue(false);
    vi.mocked(storage.markNotified).mockResolvedValue(undefined);
    vi.mocked(storage.resetNotificationState).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe("checkAndNotify", () => {
    it("should skip notification for failed usage data", async () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: false,
        error: "Failed to fetch",
      };

      await checkAndNotify(usage);

      expect(showToast).not.toHaveBeenCalled();
    });

    it("should check session usage when available", async () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 96 }, // Critical level
      };

      await checkAndNotify(usage);

      expect(showToast).toHaveBeenCalledWith({
        style: Toast.Style.Failure,
        title: "Claude session usage critical!",
        message: "96% used - approaching limit",
      });
    });

    it("should check weekly usage when available", async () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        weekly: { used: 85 }, // Warning level
      };

      await checkAndNotify(usage);

      expect(showToast).toHaveBeenCalledWith({
        style: Toast.Style.Animated,
        title: "Claude weekly usage warning",
        message: "85% used",
      });
    });

    it("should check monthly usage when available", async () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        monthly: { used: 97 }, // Critical level
      };

      await checkAndNotify(usage);

      expect(showToast).toHaveBeenCalledWith({
        style: Toast.Style.Failure,
        title: "Claude monthly usage critical!",
        message: "97% used - approaching limit",
      });
    });

    it("should check all metrics when all are available", async () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 }, // Normal
        weekly: { used: 85 }, // Warning
        monthly: { used: 96 }, // Critical
      };

      await checkAndNotify(usage);

      // Should notify for warning and critical
      expect(showToast).toHaveBeenCalledTimes(2);
    });

    it("should not notify again if already notified for critical", async () => {
      vi.mocked(storage.hasNotified).mockResolvedValue(true);

      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 96 },
      };

      await checkAndNotify(usage);

      expect(showToast).not.toHaveBeenCalled();
    });

    it("should reset notification state when usage returns to normal", async () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 }, // Normal level
      };

      await checkAndNotify(usage);

      expect(storage.resetNotificationState).toHaveBeenCalled();
      expect(showToast).not.toHaveBeenCalled();
    });

    it("should mark as notified after showing critical toast", async () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 96 },
      };

      await checkAndNotify(usage);

      expect(storage.markNotified).toHaveBeenCalledWith("claude-session", "critical");
    });

    it("should mark as notified after showing warning toast", async () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 85 },
      };

      await checkAndNotify(usage);

      expect(storage.markNotified).toHaveBeenCalledWith("claude-session", "warning");
    });
  });

  describe("getProviderStatusIcon", () => {
    it("should return warning icon for failed usage", () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: false,
      };

      expect(getProviderStatusIcon(usage, defaultThresholds)).toBe("⚠️");
    });

    it("should return green icon for normal usage", () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
        weekly: { used: 30 },
      };

      expect(getProviderStatusIcon(usage, defaultThresholds)).toBe("🟢");
    });

    it("should return yellow icon for warning usage", () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
        weekly: { used: 85 }, // Warning
      };

      expect(getProviderStatusIcon(usage, defaultThresholds)).toBe("🟡");
    });

    it("should return red icon for critical usage", () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 50 },
        weekly: { used: 96 }, // Critical
      };

      expect(getProviderStatusIcon(usage, defaultThresholds)).toBe("🔴");
    });

    it("should return worst status when multiple metrics have different levels", () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 30 }, // Normal
        weekly: { used: 85 }, // Warning
        monthly: { used: 97 }, // Critical
      };

      // Should return critical (worst)
      expect(getProviderStatusIcon(usage, defaultThresholds)).toBe("🔴");
    });

    it("should handle usage with no metrics", () => {
      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
      };

      expect(getProviderStatusIcon(usage, defaultThresholds)).toBe("🟢");
    });

    it("should respect custom thresholds", () => {
      const customThresholds: ThresholdConfig = {
        warning: 50,
        critical: 70,
      };

      const usage: UsageData = {
        providerId: "claude",
        fetchedAt: new Date(),
        success: true,
        session: { used: 60 }, // Warning with custom thresholds
      };

      expect(getProviderStatusIcon(usage, customThresholds)).toBe("🟡");
    });
  });

  describe("getUsageColor", () => {
    it("should return green color for normal usage", () => {
      expect(getUsageColor(50, defaultThresholds)).toBe("#44BB44");
    });

    it("should return orange color for warning usage", () => {
      expect(getUsageColor(85, defaultThresholds)).toBe("#FFAA00");
    });

    it("should return red color for critical usage", () => {
      expect(getUsageColor(96, defaultThresholds)).toBe("#FF4444");
    });

    it("should return green for exactly at warning threshold minus 1", () => {
      expect(getUsageColor(79, defaultThresholds)).toBe("#44BB44");
    });

    it("should return warning at exactly warning threshold", () => {
      expect(getUsageColor(80, defaultThresholds)).toBe("#FFAA00");
    });

    it("should return warning at exactly critical threshold minus 1", () => {
      expect(getUsageColor(94, defaultThresholds)).toBe("#FFAA00");
    });

    it("should return critical at exactly critical threshold", () => {
      expect(getUsageColor(95, defaultThresholds)).toBe("#FF4444");
    });

    it("should handle 0% usage", () => {
      expect(getUsageColor(0, defaultThresholds)).toBe("#44BB44");
    });

    it("should handle 100% usage", () => {
      expect(getUsageColor(100, defaultThresholds)).toBe("#FF4444");
    });

    it("should respect custom thresholds", () => {
      const customThresholds: ThresholdConfig = {
        warning: 30,
        critical: 60,
      };

      expect(getUsageColor(25, customThresholds)).toBe("#44BB44");
      expect(getUsageColor(35, customThresholds)).toBe("#FFAA00");
      expect(getUsageColor(65, customThresholds)).toBe("#FF4444");
    });
  });

  describe("formatUsageBar", () => {
    it("should format 0% usage correctly", () => {
      expect(formatUsageBar(0)).toBe("░░░░░");
    });

    it("should format 100% usage correctly", () => {
      expect(formatUsageBar(100)).toBe("█████");
    });

    it("should format 50% usage correctly", () => {
      // 50% of 5 = 2.5, rounds to 3
      expect(formatUsageBar(50)).toBe("███░░");
    });

    it("should format 20% usage correctly", () => {
      // 20% of 5 = 1
      expect(formatUsageBar(20)).toBe("█░░░░");
    });

    it("should format 80% usage correctly", () => {
      // 80% of 5 = 4
      expect(formatUsageBar(80)).toBe("████░");
    });

    it("should handle custom width", () => {
      expect(formatUsageBar(50, 10)).toBe("█████░░░░░");
    });

    it("should handle width of 1", () => {
      expect(formatUsageBar(100, 1)).toBe("█");
      expect(formatUsageBar(0, 1)).toBe("░");
    });

    it("should handle rounding correctly at boundaries", () => {
      // 10% of 5 = 0.5, rounds to 1
      expect(formatUsageBar(10)).toBe("█░░░░");
      // 9% of 5 = 0.45, rounds to 0
      expect(formatUsageBar(9)).toBe("░░░░░");
    });
  });
});
