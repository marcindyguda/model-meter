/**
 * Gemini (Google AI) provider implementation
 *
 * Uses Gemini CLI OAuth credentials (~/.gemini/oauth_creds.json) as primary auth,
 * with browser cookies as fallback for users without Gemini CLI.
 *
 * Quota API: cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota
 */

import { Provider, ProviderAccount, UsageData, UsageMetric, CostMetric, timeUntil } from "./types";
import { getGoogleAIStudioSession, BrowserType } from "../cookies";
import { homedir } from "os";
import { readFile, writeFile, readdir } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { execSync } from "child_process";

// Gemini CLI paths
const GEMINI_DIR = join(homedir(), ".gemini");
const OAUTH_CREDS_PATH = join(GEMINI_DIR, "oauth_creds.json");
const GEMINI_TMP_DIR = join(GEMINI_DIR, "tmp");

// API endpoints
const QUOTA_API = "https://cloudcode-pa.googleapis.com/v1internal:retrieveUserQuota";
const TIER_API = "https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist";
const TOKEN_REFRESH_API = "https://oauth2.googleapis.com/token";

// Pricing per 1M tokens (as of Jan 2026)
// Source: https://ai.google.dev/gemini-api/docs/pricing
const PRICING: Record<string, { input: number; output: number; cacheRead: number }> = {
  // Gemini 3 family (including preview)
  "gemini-3-flash": { input: 0.5, output: 3.0, cacheRead: 0.05 },
  "gemini-3-flash-preview": { input: 0.5, output: 3.0, cacheRead: 0.05 },
  "gemini-3": { input: 2.5, output: 15.0, cacheRead: 0.25 },
  "gemini-3-pro": { input: 2.5, output: 15.0, cacheRead: 0.25 },
  "gemini-3-pro-preview": { input: 2.5, output: 15.0, cacheRead: 0.25 },
  // Gemini 2.5 family
  "gemini-2.5-pro": { input: 1.25, output: 10.0, cacheRead: 0.125 },
  "gemini-2.5-flash": { input: 0.15, output: 0.6, cacheRead: 0.015 },
  "gemini-2.5-flash-lite": { input: 0.075, output: 0.3, cacheRead: 0.0075 },
  // Gemini 2.0 family
  "gemini-2.0-flash": { input: 0.1, output: 0.4, cacheRead: 0.01 },
  "gemini-2.0-flash-lite": { input: 0.075, output: 0.3, cacheRead: 0.0075 },
  // Gemini 1.5 family
  "gemini-1.5-pro": { input: 1.25, output: 5.0, cacheRead: 0.125 },
  "gemini-1.5-flash": { input: 0.075, output: 0.3, cacheRead: 0.0075 },
  "gemini-1.5-flash-8b": { input: 0.0375, output: 0.15, cacheRead: 0.00375 },
  // Default fallback
  default: { input: 0.5, output: 3.0, cacheRead: 0.05 },
};

// Subscription pricing
const GEMINI_ADVANCED_MONTHLY = 19.99; // Google One AI Premium

interface OAuthCredentials {
  access_token: string;
  refresh_token?: string;
  expiry_date: number;
  token_type: string;
  scope?: string;
  id_token?: string;
}

interface QuotaBucket {
  remainingFraction: number;
  resetTime: string;
  modelId?: string;
  tokenType?: string; // "REQUESTS" | "TOKENS"
}

interface QuotaResponse {
  buckets?: QuotaBucket[];
}

interface TierResponse {
  tier?: string;
  claims?: string[];
}

interface SessionMessage {
  model?: string;
  tokens?: {
    input: number;
    output: number;
    cached: number;
    thoughts?: number;
    tool?: number;
    total?: number;
  };
}

interface SessionData {
  sessionId: string;
  startTime: string;
  messages: SessionMessage[];
}

interface ModelTokenUsage {
  input: number;
  output: number;
  cached: number;
  requests: number;
}

/**
 * Read OAuth credentials from Gemini CLI
 */
async function readGeminiCliCredentials(): Promise<OAuthCredentials | null> {
  try {
    if (!existsSync(OAUTH_CREDS_PATH)) {
      return null;
    }
    const content = await readFile(OAUTH_CREDS_PATH, "utf-8");
    return JSON.parse(content) as OAuthCredentials;
  } catch {
    return null;
  }
}

/**
 * Check if token is expired (with 5 min buffer)
 */
function isTokenExpired(creds: OAuthCredentials): boolean {
  const buffer = 5 * 60 * 1000; // 5 minutes
  return Date.now() >= creds.expiry_date - buffer;
}

/**
 * Read today's token usage from local Gemini CLI session files
 */
async function fetchLocalTokenUsage(): Promise<Record<string, ModelTokenUsage>> {
  const modelUsage: Record<string, ModelTokenUsage> = {};

  try {
    if (!existsSync(GEMINI_TMP_DIR)) {
      return modelUsage;
    }

    const today = new Date();
    const startOfDay = new Date(today.getFullYear(), today.getMonth(), today.getDate());

    const projectDirs = await readdir(GEMINI_TMP_DIR);

    for (const projectDir of projectDirs) {
      const chatsDir = join(GEMINI_TMP_DIR, projectDir, "chats");

      try {
        const chatFiles = await readdir(chatsDir);

        for (const file of chatFiles) {
          if (!file.endsWith(".json")) continue;

          try {
            const content = await readFile(join(chatsDir, file), "utf-8");
            const session: SessionData = JSON.parse(content);

            // Skip sessions from before today
            const sessionDate = new Date(session.startTime);
            if (sessionDate < startOfDay) continue;

            // Aggregate token usage by model
            for (const msg of session.messages || []) {
              if (msg.model && msg.tokens) {
                if (!modelUsage[msg.model]) {
                  modelUsage[msg.model] = { input: 0, output: 0, cached: 0, requests: 0 };
                }
                modelUsage[msg.model].input += msg.tokens.input || 0;
                modelUsage[msg.model].output += msg.tokens.output || 0;
                modelUsage[msg.model].cached += msg.tokens.cached || 0;
                modelUsage[msg.model].requests += 1;
              }
            }
          } catch {
            // Skip invalid session files
          }
        }
      } catch {
        // Skip dirs without chats
      }
    }
  } catch {
    // Return empty if any error
  }

  return modelUsage;
}

/**
 * Calculate cost from token usage
 */
function calculateCost(modelUsage: Record<string, ModelTokenUsage>): number {
  let totalCost = 0;

  for (const [modelId, usage] of Object.entries(modelUsage)) {
    const pricing = getPricing(modelId);
    const inputCost = (usage.input / 1_000_000) * pricing.input;
    const outputCost = (usage.output / 1_000_000) * pricing.output;
    const cacheCost = (usage.cached / 1_000_000) * pricing.cacheRead;
    totalCost += inputCost + outputCost + cacheCost;
  }

  return totalCost;
}

/**
 * Extract OAuth client credentials from Gemini CLI binary
 */
function extractClientCredentials(): { clientId: string; clientSecret: string } | null {
  try {
    // Try Homebrew path first
    const homebrewPath = execSync("find /opt/homebrew/Cellar/gemini-cli -name 'oauth2.js' 2>/dev/null | head -1", {
      encoding: "utf-8",
    }).trim();

    // Fallback to npm/bun path
    const npmPath = join(homedir(), ".bun/install/global/node_modules/@google/gemini-cli-core/dist/oauth2.js");

    const oauth2Path = homebrewPath || (existsSync(npmPath) ? npmPath : null);
    if (!oauth2Path) return null;

    const content = execSync(`cat "${oauth2Path}"`, { encoding: "utf-8" });

    // Extract client ID and secret using regex
    const clientIdMatch = content.match(/OAUTH_CLIENT_ID\s*=\s*["']([^"']+)["']/);
    const clientSecretMatch = content.match(/OAUTH_CLIENT_SECRET\s*=\s*["']([^"']+)["']/);

    if (clientIdMatch && clientSecretMatch) {
      return {
        clientId: clientIdMatch[1],
        clientSecret: clientSecretMatch[1],
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Refresh the access token using refresh_token
 */
async function refreshAccessToken(creds: OAuthCredentials): Promise<OAuthCredentials | null> {
  if (!creds.refresh_token) return null;

  const clientCreds = extractClientCredentials();
  if (!clientCreds) return null;

  try {
    const response = await fetch(TOKEN_REFRESH_API, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: clientCreds.clientId,
        client_secret: clientCreds.clientSecret,
        refresh_token: creds.refresh_token,
        grant_type: "refresh_token",
      }),
    });

    if (!response.ok) return null;

    const data = await response.json();

    const newCreds: OAuthCredentials = {
      ...creds,
      access_token: data.access_token,
      expiry_date: Date.now() + data.expires_in * 1000,
      id_token: data.id_token || creds.id_token,
    };

    // Save refreshed credentials
    await writeFile(OAUTH_CREDS_PATH, JSON.stringify(newCreds, null, 2));

    return newCreds;
  } catch {
    return null;
  }
}

/**
 * Get valid access token (refresh if needed)
 */
async function getValidAccessToken(): Promise<{ token: string; error?: string } | null> {
  let creds = await readGeminiCliCredentials();
  if (!creds) {
    return null;
  }

  if (isTokenExpired(creds)) {
    const refreshed = await refreshAccessToken(creds);
    if (!refreshed) {
      return { token: "", error: "Token expired and refresh failed. Run 'gemini auth' to re-authenticate." };
    }
    creds = refreshed;
  }

  return { token: creds.access_token };
}

/**
 * Fetch tier/plan information
 */
async function fetchTier(accessToken: string): Promise<{ tier: string; isPremium: boolean }> {
  try {
    const response = await fetch(TIER_API, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });

    if (!response.ok) {
      // If tier API fails, try to infer from quota response
      return { tier: "Free", isPremium: false };
    }

    const data: TierResponse = await response.json();

    // Tier detection based on CodexBar's logic
    if (data.tier === "standard-tier") {
      return { tier: "Paid", isPremium: true };
    } else if (data.tier === "free-tier") {
      const hasWorkspace = data.claims?.includes("hd");
      return { tier: hasWorkspace ? "Workspace" : "Free", isPremium: false };
    } else if (data.tier === "legacy-tier") {
      return { tier: "Legacy", isPremium: false };
    }

    return { tier: data.tier || "Free", isPremium: false };
  } catch {
    return { tier: "Free", isPremium: false };
  }
}

/**
 * Fetch quota from Gemini CLI API
 */
async function fetchQuotaFromCli(accessToken: string): Promise<{
  session?: UsageMetric;
  models?: Record<string, UsageMetric>;
  tier: string;
  isPremium: boolean;
  error?: string;
}> {
  try {
    // Fetch tier info
    const tierInfo = await fetchTier(accessToken);

    // Fetch quota
    const response = await fetch(QUOTA_API, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({}),
    });

    if (!response.ok) {
      return {
        ...tierInfo,
        error: `Quota API returned ${response.status}`,
      };
    }

    const data: QuotaResponse = await response.json();

    if (!data.buckets || data.buckets.length === 0) {
      return {
        ...tierInfo,
        error: "No quota data available",
      };
    }

    const models: Record<string, UsageMetric> = {};
    let lowestRemaining: UsageMetric | undefined;

    for (const bucket of data.buckets) {
      const percentUsed = (1 - bucket.remainingFraction) * 100;
      const resetDate = bucket.resetTime ? new Date(bucket.resetTime) : undefined;

      const modelName = bucket.modelId
        ? bucket.modelId.replace("models/", "").replace("gemini-", "Gemini ")
        : bucket.tokenType || "General";

      const metric: UsageMetric = {
        used: Math.min(percentUsed, 100),
        remaining: bucket.remainingFraction * 100,
        resetsAt: resetDate,
        resetsIn: resetDate ? timeUntil(resetDate) : undefined,
      };

      models[modelName] = metric;

      // Track the bucket with lowest remaining quota
      if (!lowestRemaining || metric.used > lowestRemaining.used) {
        lowestRemaining = metric;
      }
    }

    return {
      session: lowestRemaining,
      models: Object.keys(models).length > 0 ? models : undefined,
      ...tierInfo,
    };
  } catch (error) {
    return {
      tier: "Unknown",
      isPremium: false,
      error: `Quota fetch failed: ${error instanceof Error ? error.message : "Unknown error"}`,
    };
  }
}

/**
 * Fallback: Fetch usage from Google AI Studio using browser cookies
 */
async function fetchAIStudioFallback(preferredBrowser?: BrowserType): Promise<{
  session?: UsageMetric;
  isPremium?: boolean;
  error?: string;
}> {
  try {
    const cookieResult = await getGoogleAIStudioSession(preferredBrowser);

    if (!cookieResult.sidToken) {
      return { error: cookieResult.error || "Could not read Google session cookie" };
    }

    // Try AI Studio API (may not be available)
    const response = await fetch("https://aistudio.google.com/api/user/info", {
      headers: {
        Accept: "application/json",
        Cookie: `SID=${cookieResult.sidToken}`,
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      },
    });

    if (!response.ok) {
      return {
        error: "AI Studio API not available. Install Gemini CLI for better tracking.",
      };
    }

    interface UserInfo {
      isPremium?: boolean;
      plan?: string;
    }

    const data: UserInfo = await response.json();

    return {
      isPremium: data.isPremium || data.plan === "premium",
    };
  } catch {
    return {
      error: "Could not fetch AI Studio usage. Install Gemini CLI for better tracking.",
    };
  }
}

/**
 * Get pricing for a model
 */
function getPricing(modelId: string): { input: number; output: number; cacheRead: number } {
  // Normalize model name
  const normalized = modelId.toLowerCase().replace("models/", "");

  // Try exact match first
  if (PRICING[normalized]) {
    return PRICING[normalized];
  }

  // Try prefix match
  for (const [key, pricing] of Object.entries(PRICING)) {
    if (normalized.startsWith(key) || normalized.includes(key)) {
      return pricing;
    }
  }

  return PRICING.default;
}

export const geminiProvider: Provider = {
  id: "gemini",
  name: "Gemini",
  icon: "gemini-icon.png",
  dashboardUrl: "https://aistudio.google.com/usage",
  statusUrl: "https://status.cloud.google.com",

  async fetchUsage(account: ProviderAccount): Promise<UsageData> {
    const now = new Date();
    const preferredBrowser = account.metadata?.preferredBrowser as BrowserType | undefined;

    // Always fetch local token usage for cost calculation
    const localUsage = await fetchLocalTokenUsage();
    const todayCost = calculateCost(localUsage);
    const totalTokensToday = Object.values(localUsage).reduce((sum, u) => sum + u.input + u.output, 0);

    // Primary: Try Gemini CLI OAuth credentials
    const tokenResult = await getValidAccessToken();

    if (tokenResult?.token) {
      const quotaResult = await fetchQuotaFromCli(tokenResult.token);

      // Build cost info
      const costs: CostMetric[] = [];
      if (todayCost > 0) {
        costs.push({
          amount: todayCost,
          tokens: totalTokensToday,
          period: "today",
        });
      }
      if (quotaResult.isPremium) {
        costs.push({
          amount: GEMINI_ADVANCED_MONTHLY,
          period: "month",
        });
      }

      // Merge local usage models with quota models
      const models: Record<string, UsageMetric> = { ...quotaResult.models };

      // Add local usage models that aren't in quota response
      for (const [modelId, usage] of Object.entries(localUsage)) {
        const displayName = modelId.replace("gemini-", "Gemini ").replace("-preview", "");
        if (!models[displayName]) {
          // Create a metric from local data (no quota info available)
          models[displayName] = {
            used: 0, // No quota percentage available
            remaining: undefined,
            resetsAt: undefined,
            resetsIn: undefined,
          };
        }
      }

      // If quota fetch failed but we have local data, still show success
      if (quotaResult.error && !quotaResult.session && Object.keys(localUsage).length > 0) {
        return {
          providerId: "gemini",
          fetchedAt: now,
          success: true,
          planType: quotaResult.tier,
          models: Object.keys(models).length > 0 ? models : undefined,
          costs: costs.length > 0 ? costs : undefined,
          raw: {
            source: "gemini-cli-local",
            tier: quotaResult.tier,
            isPremium: quotaResult.isPremium,
            localUsage,
            quotaError: quotaResult.error,
          },
        };
      }

      if (quotaResult.error && !quotaResult.session && !quotaResult.models) {
        // CLI available but quota fetch failed and no local data
        return {
          providerId: "gemini",
          fetchedAt: now,
          success: false,
          error: quotaResult.error,
          planType: quotaResult.tier,
        };
      }

      return {
        providerId: "gemini",
        fetchedAt: now,
        success: true,
        planType: quotaResult.tier,
        session: quotaResult.session,
        models: Object.keys(models).length > 0 ? models : undefined,
        costs: costs.length > 0 ? costs : undefined,
        raw: {
          source: "gemini-cli",
          tier: quotaResult.tier,
          isPremium: quotaResult.isPremium,
          localUsage,
        },
      };
    }

    // Token expired and couldn't refresh
    if (tokenResult?.error) {
      return {
        providerId: "gemini",
        fetchedAt: now,
        success: false,
        tokenExpired: true,
        error: tokenResult.error,
        connectionError: {
          message: "Gemini token expired",
          actionLabel: "Run 'gemini auth'",
        },
      };
    }

    // Fallback: Try browser cookies for AI Studio
    const fallbackResult = await fetchAIStudioFallback(preferredBrowser);

    if (fallbackResult.error && !fallbackResult.session) {
      // Determine the specific error and provide actionable guidance
      const connectionError = {
        message: "Gemini CLI not found",
        actionLabel: "Install Gemini CLI",
        actionUrl: "https://github.com/google-gemini/gemini-cli",
      };

      return {
        providerId: "gemini",
        fetchedAt: now,
        success: false,
        notConnected: true,
        error: "Gemini CLI not found. Run 'gemini auth' or log in to AI Studio.",
        connectionError,
      };
    }

    const costs: CostMetric[] = [];
    if (fallbackResult.isPremium) {
      costs.push({
        amount: GEMINI_ADVANCED_MONTHLY,
        period: "month",
      });
    }

    return {
      providerId: "gemini",
      fetchedAt: now,
      success: true,
      planType: fallbackResult.isPremium ? "Advanced" : "Free",
      session: fallbackResult.session,
      costs: costs.length > 0 ? costs : undefined,
      raw: {
        source: "cookie-fallback",
        isPremium: fallbackResult.isPremium,
      },
    };
  },
};

// Export pricing for potential use elsewhere
export { PRICING as GEMINI_PRICING, getPricing as getGeminiPricing };
