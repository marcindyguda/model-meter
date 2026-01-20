/**
 * Storage layer for Model Meter
 * Handles caching of usage data and account management
 */

import { LocalStorage, getPreferenceValues } from "@raycast/api";
import { ProviderId, UsageData } from "./providers/types";

const CACHE_PREFIX = "model_meter_cache_";

interface StoragePreferences {
  refreshInterval?: string;
}

/**
 * Get cache TTL in milliseconds based on user preference
 */
function getCacheTTL(): number {
  const prefs = getPreferenceValues<StoragePreferences>();
  const minutes = parseInt(prefs.refreshInterval || "5", 10);
  return minutes * 60 * 1000;
}

interface CachedUsageData {
  data: UsageData;
  cachedAt: number;
}

/**
 * Get cached usage data for a provider
 * @param providerId - Provider to get cache for
 * @param allowStale - If true, return data even if expired (for immediate display)
 * @returns Cached data and whether it's stale
 */
export async function getCachedUsage(
  providerId: ProviderId,
  allowStale = false,
): Promise<{ data: UsageData | null; isStale: boolean }> {
  try {
    const key = `${CACHE_PREFIX}${providerId}`;
    const cached = await LocalStorage.getItem<string>(key);

    if (!cached) return { data: null, isStale: false };

    const parsed: CachedUsageData = JSON.parse(cached);
    const age = Date.now() - parsed.cachedAt;
    const isStale = age > getCacheTTL();

    if (isStale && !allowStale) {
      return { data: null, isStale: true };
    }

    // Restore Date objects
    const data = parsed.data;
    data.fetchedAt = new Date(data.fetchedAt);
    if (data.session?.resetsAt) data.session.resetsAt = new Date(data.session.resetsAt);
    if (data.weekly?.resetsAt) data.weekly.resetsAt = new Date(data.weekly.resetsAt);
    if (data.monthly?.resetsAt) data.monthly.resetsAt = new Date(data.monthly.resetsAt);

    return { data, isStale };
  } catch (error) {
    console.error(`Failed to get cached usage for ${providerId}:`, error);
    return { data: null, isStale: false };
  }
}

/**
 * Cache usage data for a provider
 */
export async function setCachedUsage(providerId: ProviderId, data: UsageData): Promise<void> {
  try {
    const key = `${CACHE_PREFIX}${providerId}`;
    const cached: CachedUsageData = {
      data,
      cachedAt: Date.now(),
    };
    await LocalStorage.setItem(key, JSON.stringify(cached));
  } catch (error) {
    console.error(`Failed to cache usage for ${providerId}:`, error);
  }
}

/**
 * Clear all cached usage data
 */
export async function clearAllCache(): Promise<void> {
  try {
    const allItems = await LocalStorage.allItems();
    const cacheKeys = Object.keys(allItems).filter((key) => key.startsWith(CACHE_PREFIX));
    await Promise.all(cacheKeys.map((key) => LocalStorage.removeItem(key)));
  } catch (error) {
    console.error("Failed to clear cache:", error);
  }
}

/**
 * Clear cached usage for a specific provider
 */
export async function clearProviderCache(providerId: ProviderId): Promise<void> {
  try {
    const key = `${CACHE_PREFIX}${providerId}`;
    await LocalStorage.removeItem(key);
  } catch (error) {
    console.error(`Failed to clear cache for ${providerId}:`, error);
  }
}

// Notification state tracking
const NOTIFIED_PREFIX = "model_meter_notified_";

interface NotificationState {
  /** Last threshold level notified for */
  level: "warning" | "critical" | null;
  /** When we last notified */
  notifiedAt: number;
}

/**
 * Check if we've already notified for a threshold
 */
export async function hasNotified(providerId: ProviderId, level: "warning" | "critical"): Promise<boolean> {
  try {
    const key = `${NOTIFIED_PREFIX}${providerId}`;
    const stored = await LocalStorage.getItem<string>(key);

    if (!stored) return false;

    const state: NotificationState = JSON.parse(stored);

    // If we've notified for this level or higher, don't notify again
    if (level === "warning" && (state.level === "warning" || state.level === "critical")) {
      return true;
    }
    if (level === "critical" && state.level === "critical") {
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * Mark that we've notified for a threshold
 */
export async function markNotified(providerId: ProviderId, level: "warning" | "critical"): Promise<void> {
  try {
    const key = `${NOTIFIED_PREFIX}${providerId}`;
    const state: NotificationState = {
      level,
      notifiedAt: Date.now(),
    };
    await LocalStorage.setItem(key, JSON.stringify(state));
  } catch (error) {
    console.error(`Failed to mark notified for ${providerId}:`, error);
  }
}

/**
 * Reset notification state (called when usage resets or drops below threshold)
 */
export async function resetNotificationState(providerId: ProviderId): Promise<void> {
  try {
    const key = `${NOTIFIED_PREFIX}${providerId}`;
    await LocalStorage.removeItem(key);
  } catch (error) {
    console.error(`Failed to reset notification state for ${providerId}:`, error);
  }
}

// First-run detection
const FIRST_RUN_KEY = "model_meter_initialized";

/**
 * Check if this is the first time the extension is running
 */
export async function isFirstRun(): Promise<boolean> {
  const initialized = await LocalStorage.getItem<string>(FIRST_RUN_KEY);
  return !initialized;
}

/**
 * Mark the extension as initialized (called after user completes onboarding)
 */
export async function markInitialized(): Promise<void> {
  await LocalStorage.setItem(FIRST_RUN_KEY, "done");
}
