/**
 * Provider registry for Model Meter
 *
 * Centralizes access to all supported AI providers.
 */

import { getPreferenceValues } from "@raycast/api";
import { Provider, ProviderId, ProviderAccount, UsageData, AllProvidersUsage } from "./types";
import { claudeProvider } from "./claude";
import { openaiProvider } from "./openai";
import { cursorProvider } from "./cursor";
import { geminiProvider } from "./gemini";
import { getCachedUsage, setCachedUsage } from "../storage";

/**
 * All registered providers
 */
export const providers: Record<ProviderId, Provider> = {
  claude: claudeProvider,
  openai: openaiProvider,
  cursor: cursorProvider,
  gemini: geminiProvider,
};

/**
 * Get a provider by ID
 */
export function getProvider(id: ProviderId): Provider {
  return providers[id];
}

/**
 * Get all provider IDs
 */
export function getProviderIds(): ProviderId[] {
  return Object.keys(providers) as ProviderId[];
}

/**
 * Preferences interface (matches package.json preferences)
 */
interface Preferences {
  warningThreshold?: string;
  criticalThreshold?: string;
  preferredBrowser?: string;
}

/**
 * Create accounts from preferences
 *
 * All providers are auto-detected using local files and cookies.
 * Providers that fail to connect are filtered out in the UI.
 */
export function getAccountsFromPreferences(): ProviderAccount[] {
  const prefs = getPreferenceValues<Preferences>();
  const accounts: ProviderAccount[] = [];
  const preferredBrowser = prefs.preferredBrowser || "chrome";

  // Claude Code - reads local files
  accounts.push({
    id: "claude-default",
    name: "Claude Code",
    providerId: "claude",
    authType: "cookie",
    enabled: true,
    metadata: { preferredBrowser },
  });

  // ChatGPT - cookie-based
  accounts.push({
    id: "openai-default",
    name: "ChatGPT",
    providerId: "openai",
    authType: "cookie",
    enabled: true,
    metadata: { preferredBrowser },
  });

  // Cursor - cookie-based
  accounts.push({
    id: "cursor-default",
    name: "Cursor",
    providerId: "cursor",
    authType: "cookie",
    enabled: true,
    metadata: { preferredBrowser },
  });

  // Gemini - cookie-based
  accounts.push({
    id: "gemini-default",
    name: "Gemini",
    providerId: "gemini",
    authType: "cookie",
    enabled: true,
    metadata: { preferredBrowser },
  });

  return accounts;
}

/**
 * Get notification thresholds from preferences
 */
export function getThresholds(): { warning: number; critical: number } {
  const prefs = getPreferenceValues<Preferences>();
  return {
    warning: parseInt(prefs.warningThreshold || "80", 10),
    critical: parseInt(prefs.criticalThreshold || "95", 10),
  };
}

/**
 * Fetch usage for a single account, using cache if available
 */
export async function fetchAccountUsage(account: ProviderAccount, useCache = true): Promise<UsageData> {
  const provider = getProvider(account.providerId);

  // Try cache first (only return fresh cache)
  if (useCache) {
    const { data } = await getCachedUsage(account.providerId, false);
    if (data) {
      return data;
    }
  }

  // Fetch fresh data
  const usage = await provider.fetchUsage(account);

  // Cache if successful
  if (usage.success) {
    await setCachedUsage(account.providerId, usage);
  }

  return usage;
}

/**
 * Get cached usage data for immediate display
 * Returns data and whether it needs refresh based on TTL settings
 */
export async function getCachedAllUsage(): Promise<{ data: AllProvidersUsage | null; needsRefresh: boolean }> {
  const accounts = getAccountsFromPreferences();
  const result: AllProvidersUsage = {
    providers: {
      claude: null,
      openai: null,
      cursor: null,
      gemini: null,
    },
    fetchedAt: new Date(),
    hasErrors: false,
    isLoading: false,
  };

  let hasAnyData = false;
  let hasAnyStale = false;

  // Get all cached data in parallel (allow stale for display)
  await Promise.all(
    accounts.map(async (account) => {
      const { data, isStale } = await getCachedUsage(account.providerId, true);
      if (data) {
        result.providers[account.providerId] = data;
        hasAnyData = true;
        if (!data.success) {
          result.hasErrors = true;
        }
      }
      if (isStale || !data) {
        hasAnyStale = true;
      }
    }),
  );

  return {
    data: hasAnyData ? result : null,
    needsRefresh: hasAnyStale || !hasAnyData,
  };
}

/**
 * Fetch usage for all configured accounts
 */
export async function fetchAllUsage(useCache = true): Promise<AllProvidersUsage> {
  const accounts = getAccountsFromPreferences();
  const result: AllProvidersUsage = {
    providers: {
      claude: null,
      openai: null,
      cursor: null,
      gemini: null,
    },
    fetchedAt: new Date(),
    hasErrors: false,
    isLoading: false,
  };

  // Fetch all accounts in parallel
  const promises = accounts.map(async (account) => {
    const usage = await fetchAccountUsage(account, useCache);
    result.providers[account.providerId] = usage;
    if (!usage.success) {
      result.hasErrors = true;
    }
  });

  await Promise.all(promises);

  return result;
}

/**
 * Get configured provider IDs (those with API keys)
 */
export function getConfiguredProviderIds(): ProviderId[] {
  const accounts = getAccountsFromPreferences();
  return accounts.map((a) => a.providerId);
}

/**
 * Check if any providers are configured
 */
export function hasConfiguredProviders(): boolean {
  return getAccountsFromPreferences().length > 0;
}
