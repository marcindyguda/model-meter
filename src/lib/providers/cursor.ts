/**
 * Cursor provider implementation
 *
 * Uses browser cookies to fetch usage from cursor.com/api/usage-summary.
 * Falls back to keychain token with api2.cursor.sh for basic status.
 */

import { Provider, ProviderAccount, UsageData, UsageMetric, CostMetric, timeUntil } from "./types";
import { getCursorSession, BrowserType } from "../cookies";
import { execSync } from "child_process";
import { getPreferenceValues } from "@raycast/api";

interface CursorPreferences {
  cursorSessionToken?: string;
}

// Web API (requires browser cookies)
// Note: cursor.com (no www) - www.cursor.com returns 308 redirect
const CURSOR_WEB_API = "https://cursor.com";

// Internal API (works with keychain token, but limited data)
const CURSOR_INTERNAL_API = "https://api2.cursor.sh";

/**
 * Get Cursor access token from macOS Keychain
 */
function getCursorAccessToken(): string | null {
  try {
    const token = execSync('security find-generic-password -s "cursor-access-token" -a "cursor-user" -w 2>/dev/null', {
      encoding: "utf-8",
    }).trim();
    return token || null;
  } catch {
    return null;
  }
}

// Cursor Pro pricing
const CURSOR_PRO_MONTHLY = 20; // USD

// Response from /api/usage-summary
interface CursorUsageSummary {
  membershipType?: string;
  billingCycleStart?: string;
  billingCycleEnd?: string;
  individualUsage?: {
    plan?: {
      enabled: boolean;
      used: number;
      limit: number;
      remaining: number;
      totalPercentUsed?: number;
      apiPercentUsed?: number;
      autoPercentUsed?: number;
    };
    onDemand?: {
      enabled: boolean;
      used: number;
      limit?: number | null;
    };
  };
  teamUsage?: Record<string, unknown>;
  autoModelSelectedDisplayMessage?: string;
  namedModelSelectedDisplayMessage?: string;
}

// Response from api2.cursor.sh/auth/full_stripe_profile
interface CursorStripeProfile {
  membershipType: string;
  subscriptionStatus: string;
}

/**
 * Fetch usage from Cursor web API using browser cookies
 * This provides actual rate limit data from /api/usage-summary
 */
async function fetchCursorWebUsage(sessionCookie: string): Promise<{
  session?: UsageMetric;
  monthly?: UsageMetric;
  isPro?: boolean;
  planType?: string;
  error?: string;
}> {
  try {
    const response = await fetch(`${CURSOR_WEB_API}/api/usage-summary`, {
      headers: {
        Accept: "application/json",
        Cookie: `WorkosCursorSessionToken=${sessionCookie}`,
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      },
    });

    if (!response.ok) {
      return { error: `Cursor API error: ${response.status}` };
    }

    const data: CursorUsageSummary = await response.json();

    const result: {
      session?: UsageMetric;
      monthly?: UsageMetric;
      isPro?: boolean;
      planType?: string;
    } = {};

    result.planType = data.membershipType;
    result.isPro = data.membershipType === "pro" || data.membershipType === "pro_trial";

    // Calculate reset date from billing cycle
    const resetDate = data.billingCycleEnd ? new Date(data.billingCycleEnd) : undefined;

    // Calculate usage from plan data
    if (data.individualUsage?.plan) {
      const plan = data.individualUsage.plan;
      // Calculate percentage from used/limit (not totalPercentUsed which includes bonuses)
      const usedPercent = plan.limit > 0 ? (plan.used / plan.limit) * 100 : 0;

      result.session = {
        used: Math.min(usedPercent, 100),
        limit: plan.limit,
        remaining: plan.remaining,
        resetsAt: resetDate,
        resetsIn: resetDate ? timeUntil(resetDate) : undefined,
      };

      result.monthly = {
        used: usedPercent,
        resetsAt: resetDate,
        resetsIn: resetDate ? timeUntil(resetDate) : undefined,
      };
    }

    return result;
  } catch (error) {
    return {
      error: `Cursor web fetch failed: ${error instanceof Error ? error.message : "Unknown error"}`,
    };
  }
}

/**
 * Fetch basic status from Cursor internal API using keychain token
 * This only provides subscription status, not actual usage
 */
async function fetchCursorKeychainStatus(accessToken: string): Promise<{
  isPro?: boolean;
  planType?: string;
  error?: string;
}> {
  try {
    const response = await fetch(`${CURSOR_INTERNAL_API}/auth/full_stripe_profile`, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!response.ok) {
      return { error: `Cursor API error: ${response.status}` };
    }

    const profile: CursorStripeProfile = await response.json();

    return {
      isPro: profile.membershipType === "pro" || profile.subscriptionStatus === "active",
      planType: profile.membershipType,
    };
  } catch (error) {
    return {
      error: `Cursor keychain fetch failed: ${error instanceof Error ? error.message : "Unknown error"}`,
    };
  }
}

/**
 * Fetch usage from Cursor
 * Priority: Manual token > Browser cookies > Keychain token
 */
async function fetchCursorUsage(preferredBrowser?: BrowserType): Promise<{
  session?: UsageMetric;
  monthly?: UsageMetric;
  isPro?: boolean;
  planType?: string;
  source?: "manual" | "cookie" | "keychain";
  error?: string;
}> {
  // 1. First try manual token from preferences
  const prefs = getPreferenceValues<CursorPreferences>();
  if (prefs.cursorSessionToken) {
    const webResult = await fetchCursorWebUsage(prefs.cursorSessionToken);
    if (!webResult.error || webResult.session) {
      return { ...webResult, source: "manual" };
    }
  }

  // 2. Try browser cookies for full usage data
  const cookieResult = await getCursorSession(preferredBrowser);

  if (cookieResult.accessToken) {
    const webResult = await fetchCursorWebUsage(cookieResult.accessToken);
    if (!webResult.error || webResult.session) {
      return { ...webResult, source: "cookie" };
    }
  }

  // 3. Fall back to keychain token for basic status
  const keychainToken = getCursorAccessToken();

  if (keychainToken) {
    const keychainResult = await fetchCursorKeychainStatus(keychainToken);
    if (!keychainResult.error) {
      return {
        ...keychainResult,
        source: "keychain",
        // No session/monthly data available from keychain API
      };
    }
  }

  // Nothing worked
  return {
    error:
      cookieResult.error || "Could not read Cursor credentials. Add session token in settings or log in at cursor.com",
  };
}

export const cursorProvider: Provider = {
  id: "cursor",
  name: "Cursor",
  icon: "cursor-icon.png",
  dashboardUrl: "https://cursor.com/settings",
  statusUrl: "https://status.cursor.com",

  async fetchUsage(account: ProviderAccount): Promise<UsageData> {
    const now = new Date();
    const preferredBrowser = account.metadata?.preferredBrowser as BrowserType | undefined;

    // Try keychain first, then fall back to cookie-based auth
    const cursorUsage = await fetchCursorUsage(preferredBrowser);

    if (cursorUsage.error && !cursorUsage.session) {
      // Check if this is a "not connected" error (no session cookie)
      const isNotConnected = cursorUsage.error.includes("not found") || cursorUsage.error.includes("Could not read");

      // Determine the specific error and provide actionable guidance
      let connectionError;
      if (isNotConnected) {
        connectionError = {
          message: "Not logged in to Cursor",
          actionLabel: "Open Cursor Settings",
          actionUrl: "https://cursor.com/settings",
        };
      } else if (cursorUsage.error.includes("token")) {
        connectionError = {
          message: "Session token invalid",
          actionLabel: "Add token in settings",
        };
      } else {
        connectionError = {
          message: "Could not connect to Cursor",
          actionLabel: "Open Cursor",
          actionUrl: "https://cursor.com",
        };
      }

      return {
        providerId: "cursor",
        fetchedAt: now,
        success: false,
        notConnected: isNotConnected,
        error: cursorUsage.error,
        connectionError,
      };
    }

    // Build cost info based on plan type
    const costs: CostMetric[] = [];
    if (cursorUsage.isPro) {
      costs.push({
        amount: CURSOR_PRO_MONTHLY,
        period: "month",
      });
    }

    // Capitalize plan type for display
    const displayPlanType = cursorUsage.planType
      ? cursorUsage.planType.charAt(0).toUpperCase() + cursorUsage.planType.slice(1).replace(/_/g, " ")
      : cursorUsage.isPro
        ? "Pro"
        : "Free";

    return {
      providerId: "cursor",
      fetchedAt: now,
      success: true,
      planType: displayPlanType,
      session: cursorUsage.session,
      monthly: cursorUsage.monthly,
      costs: costs.length > 0 ? costs : undefined,
      raw: {
        source: cursorUsage.source || "unknown",
        isPro: cursorUsage.isPro,
        planType: cursorUsage.planType,
      },
    };
  },
};
