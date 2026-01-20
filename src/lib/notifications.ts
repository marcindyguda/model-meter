/**
 * Notification system for Model Meter
 *
 * Handles threshold-based alerts when usage approaches limits.
 */

import { showToast, Toast } from "@raycast/api";
import { ProviderId, UsageData, UsageStatus, getUsageStatus, ThresholdConfig } from "./providers/types";
import { hasNotified, markNotified, resetNotificationState } from "./storage";
import { getProvider, getThresholds } from "./providers";

/**
 * Check usage and send notifications if thresholds are crossed
 */
export async function checkAndNotify(usage: UsageData): Promise<void> {
  if (!usage.success) return;

  const thresholds = getThresholds();
  const provider = getProvider(usage.providerId);

  // Check session usage
  if (usage.session) {
    await checkMetricAndNotify(usage.providerId, "session", usage.session.used, thresholds, provider.name);
  }

  // Check weekly usage
  if (usage.weekly) {
    await checkMetricAndNotify(usage.providerId, "weekly", usage.weekly.used, thresholds, provider.name);
  }

  // Check monthly usage
  if (usage.monthly) {
    await checkMetricAndNotify(usage.providerId, "monthly", usage.monthly.used, thresholds, provider.name);
  }
}

/**
 * Check a specific metric and notify if needed
 */
async function checkMetricAndNotify(
  providerId: ProviderId,
  metricType: string,
  usedPercent: number,
  thresholds: ThresholdConfig,
  providerName: string,
): Promise<void> {
  const status = getUsageStatus(usedPercent, thresholds);
  const notifyKey = `${providerId}-${metricType}` as ProviderId;

  if (status === "critical") {
    const alreadyNotified = await hasNotified(notifyKey, "critical");
    if (!alreadyNotified) {
      await showToast({
        style: Toast.Style.Failure,
        title: `${providerName} ${metricType} usage critical!`,
        message: `${usedPercent.toFixed(0)}% used - approaching limit`,
      });
      await markNotified(notifyKey, "critical");
    }
  } else if (status === "warning") {
    const alreadyNotified = await hasNotified(notifyKey, "warning");
    if (!alreadyNotified) {
      await showToast({
        style: Toast.Style.Animated,
        title: `${providerName} ${metricType} usage warning`,
        message: `${usedPercent.toFixed(0)}% used`,
      });
      await markNotified(notifyKey, "warning");
    }
  } else {
    // Usage is back to normal, reset notification state
    await resetNotificationState(notifyKey);
  }
}

/**
 * Get the overall status icon for a provider based on all metrics
 */
export function getProviderStatusIcon(usage: UsageData, thresholds: ThresholdConfig): string {
  if (!usage.success) return "⚠️";

  const statuses: UsageStatus[] = [];

  if (usage.session) {
    statuses.push(getUsageStatus(usage.session.used, thresholds));
  }
  if (usage.weekly) {
    statuses.push(getUsageStatus(usage.weekly.used, thresholds));
  }
  if (usage.monthly) {
    statuses.push(getUsageStatus(usage.monthly.used, thresholds));
  }

  // Return the worst status
  if (statuses.includes("critical")) return "🔴";
  if (statuses.includes("warning")) return "🟡";
  return "🟢";
}

/**
 * Get color for a usage percentage
 */
export function getUsageColor(percent: number, thresholds: ThresholdConfig): string {
  const status = getUsageStatus(percent, thresholds);
  switch (status) {
    case "critical":
      return "#FF4444";
    case "warning":
      return "#FFAA00";
    default:
      return "#44BB44";
  }
}

/**
 * Format usage as a text bar (for menu bar title)
 */
export function formatUsageBar(percent: number, width = 5): string {
  const filled = Math.round((percent / 100) * width);
  const empty = width - filled;
  return "█".repeat(filled) + "░".repeat(empty);
}
