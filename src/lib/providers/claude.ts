/**
 * Claude (Anthropic) provider implementation
 *
 * Combines multiple data sources:
 * 1. Local files (~/.claude/stats-cache.json) for token usage
 * 2. Browser cookies + OAuth API for session/weekly limits
 */

import { Provider, ProviderAccount, UsageData, CostMetric, UsageMetric, timeUntil } from "./types";
import { homedir } from "os";
import { readFile, readdir, stat } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { createReadStream } from "fs";
import { createInterface } from "readline";
import { execSync } from "child_process";
import { getClaudeSessionFromAnyBrowser, BrowserType } from "../cookies";

const ANTHROPIC_API_BASE = "https://api.anthropic.com";

// Claude Code local file paths
const CLAUDE_DIR = join(homedir(), ".claude");
const STATS_CACHE_PATH = join(CLAUDE_DIR, "stats-cache.json");
const PROJECTS_DIR = join(CLAUDE_DIR, "projects");

// Pricing per 1M tokens (as of Jan 2026)
const PRICING: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {
  "claude-sonnet-4-5-20250929": { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  "claude-opus-4-5-20251101": { input: 15, output: 75, cacheRead: 1.5, cacheWrite: 18.75 },
  "claude-haiku-4-5-20251001": { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  default: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
};

interface JsonlUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

interface JsonlMessage {
  type?: string;
  model?: string;
  usage?: JsonlUsage;
}

/**
 * Read real-time token usage from today's JSONL conversation logs
 */
async function fetchRealtimeUsage(): Promise<{
  todayTokens: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }>;
  error?: string;
}> {
  const todayTokens: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number }> = {};

  try {
    if (!existsSync(PROJECTS_DIR)) {
      return { todayTokens };
    }

    const today = new Date();
    const startOfDay = new Date(today.getFullYear(), today.getMonth(), today.getDate());

    // Find all JSONL files modified today
    const projectDirs = await readdir(PROJECTS_DIR);

    for (const projectDir of projectDirs) {
      const projectPath = join(PROJECTS_DIR, projectDir);
      const projectStat = await stat(projectPath).catch(() => null);
      if (!projectStat?.isDirectory()) continue;

      // Check if directory was modified today
      if (projectStat.mtime < startOfDay) continue;

      const files = await readdir(projectPath).catch(() => []);
      for (const file of files) {
        if (!file.endsWith(".jsonl")) continue;

        const filePath = join(projectPath, file);
        const fileStat = await stat(filePath).catch(() => null);
        if (!fileStat || fileStat.mtime < startOfDay) continue;

        // Read and parse JSONL file
        try {
          const rl = createInterface({
            input: createReadStream(filePath),
            crlfDelay: Infinity,
          });

          for await (const line of rl) {
            if (!line.trim()) continue;
            try {
              const msg: JsonlMessage = JSON.parse(line);
              if (msg.usage && msg.model) {
                const model = msg.model;
                if (!todayTokens[model]) {
                  todayTokens[model] = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
                }
                todayTokens[model].input += msg.usage.input_tokens || 0;
                todayTokens[model].output += msg.usage.output_tokens || 0;
                todayTokens[model].cacheRead += msg.usage.cache_read_input_tokens || 0;
                todayTokens[model].cacheWrite += msg.usage.cache_creation_input_tokens || 0;
              }
            } catch {
              // Skip malformed JSON lines
            }
          }
        } catch {
          // Skip files we can't read
        }
      }
    }

    return { todayTokens };
  } catch (error) {
    return {
      todayTokens,
      error: error instanceof Error ? error.message : "Failed to read JSONL files",
    };
  }
}

interface StatsCache {
  version: number;
  lastComputedDate: string;
  dailyActivity: Array<{
    date: string;
    messageCount: number;
    sessionCount: number;
    toolCallCount: number;
  }>;
  dailyModelTokens: Array<{
    date: string;
    tokensByModel: Record<string, number>;
  }>;
  modelUsage: Record<
    string,
    {
      inputTokens: number;
      outputTokens: number;
      cacheReadInputTokens: number;
      cacheCreationInputTokens: number;
      webSearchRequests: number;
      costUSD: number;
    }
  >;
  totalSessions: number;
  totalMessages: number;
  hourCounts: Record<string, number>;
}

interface OAuthUsageLimit {
  utilization: number; // 0-100 percentage
  resets_at?: string; // ISO timestamp (note: API uses 'resets_at' not 'reset_at')
}

interface OAuthUsageResponse {
  five_hour?: OAuthUsageLimit;
  seven_day?: OAuthUsageLimit;
  seven_day_opus?: OAuthUsageLimit;
  seven_day_sonnet?: OAuthUsageLimit;
}

interface ClaudeCodeCredentials {
  claudeAiOauth?: {
    accessToken?: string;
    refreshToken?: string;
  };
}

/**
 * Get Claude Code OAuth token from macOS Keychain
 */
function getClaudeCodeOAuthToken(): string | null {
  try {
    const credentialsJson = execSync('security find-generic-password -s "Claude Code-credentials" -w 2>/dev/null', {
      encoding: "utf-8",
    }).trim();

    if (!credentialsJson) return null;

    const credentials: ClaudeCodeCredentials = JSON.parse(credentialsJson);
    return credentials.claudeAiOauth?.accessToken || null;
  } catch {
    return null;
  }
}

/**
 * Fetch session/weekly limits from OAuth API using Claude Code credentials or browser session cookie
 */
async function fetchOAuthUsage(preferredBrowser?: BrowserType): Promise<{
  session?: UsageMetric;
  weekly?: UsageMetric;
  weeklyOpus?: UsageMetric;
  weeklySonnet?: UsageMetric;
  error?: string;
  tokenExpired?: boolean;
}> {
  try {
    // First try to get OAuth token from Claude Code keychain
    let accessToken = getClaudeCodeOAuthToken();
    const hadKeychainToken = !!accessToken;

    // Fall back to browser cookies if no keychain token
    if (!accessToken) {
      const cookieResult = await getClaudeSessionFromAnyBrowser(preferredBrowser);
      if (cookieResult.sessionKey) {
        accessToken = cookieResult.sessionKey;
      }
    }

    if (!accessToken) {
      return { error: "Could not read Claude credentials from keychain or browser" };
    }

    // Call OAuth usage API
    const response = await fetch(`${ANTHROPIC_API_BASE}/api/oauth/usage`, {
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "ModelMeter/1.0.0",
        Authorization: `Bearer ${accessToken}`,
        "anthropic-beta": "oauth-2025-04-20",
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      // Check if this is an auth error with a keychain token - indicates expired token
      const isAuthError = response.status === 401 || response.status === 403;
      if (isAuthError && hadKeychainToken) {
        return {
          error: "Claude Code token expired. Run Claude Code to refresh.",
          tokenExpired: true,
        };
      }
      return { error: `OAuth API error: ${response.status} - ${errorText}` };
    }

    const data: OAuthUsageResponse = await response.json();

    const result: {
      session?: UsageMetric;
      weekly?: UsageMetric;
      weeklyOpus?: UsageMetric;
      weeklySonnet?: UsageMetric;
    } = {};

    // Parse five-hour (session) limit
    // Note: API returns utilization as percentage (0-100), not fraction (0-1)
    if (data.five_hour) {
      const resetDate = data.five_hour.resets_at ? new Date(data.five_hour.resets_at) : undefined;
      result.session = {
        used: data.five_hour.utilization,
        resetsAt: resetDate,
        resetsIn: resetDate ? timeUntil(resetDate) : undefined,
      };
    }

    // Parse seven-day (weekly) limit
    if (data.seven_day) {
      const resetDate = data.seven_day.resets_at ? new Date(data.seven_day.resets_at) : undefined;
      result.weekly = {
        used: data.seven_day.utilization,
        resetsAt: resetDate,
        resetsIn: resetDate ? timeUntil(resetDate) : undefined,
      };
    }

    // Parse Opus-specific weekly limit
    if (data.seven_day_opus) {
      const resetDate = data.seven_day_opus.resets_at ? new Date(data.seven_day_opus.resets_at) : undefined;
      result.weeklyOpus = {
        used: data.seven_day_opus.utilization,
        resetsAt: resetDate,
        resetsIn: resetDate ? timeUntil(resetDate) : undefined,
      };
    }

    // Parse Sonnet-specific weekly limit
    if (data.seven_day_sonnet) {
      const resetDate = data.seven_day_sonnet.resets_at ? new Date(data.seven_day_sonnet.resets_at) : undefined;
      result.weeklySonnet = {
        used: data.seven_day_sonnet.utilization,
        resetsAt: resetDate,
        resetsIn: resetDate ? timeUntil(resetDate) : undefined,
      };
    }

    return result;
  } catch (error) {
    return {
      error: `OAuth fetch failed: ${error instanceof Error ? error.message : "Unknown error"}`,
    };
  }
}

/**
 * Read Claude Code usage from local stats cache
 */
async function fetchLocalUsage(): Promise<{
  costs: CostMetric[];
  raw: Record<string, unknown>;
  error?: string;
}> {
  try {
    if (!existsSync(STATS_CACHE_PATH)) {
      return {
        costs: [],
        raw: {},
        error: "Claude Code not installed or no usage data found",
      };
    }

    const content = await readFile(STATS_CACHE_PATH, "utf-8");
    const stats: StatsCache = JSON.parse(content);
    const now = new Date();

    // Calculate today's tokens
    const today = now.toISOString().split("T")[0];
    const todayActivity = stats.dailyActivity.find((d) => d.date === today);
    const todayTokens = stats.dailyModelTokens.find((d) => d.date === today);

    let todayTotalTokens = 0;
    if (todayTokens) {
      todayTotalTokens = Object.values(todayTokens.tokensByModel).reduce((sum, t) => sum + t, 0);
    }

    // Calculate total cost from model usage
    let totalCost = 0;
    const modelBreakdown: Record<string, { tokens: number; cost: number }> = {};

    for (const [model, usage] of Object.entries(stats.modelUsage)) {
      const pricing = PRICING[model as keyof typeof PRICING] || PRICING.default;
      const cost =
        (usage.inputTokens / 1_000_000) * pricing.input +
        (usage.outputTokens / 1_000_000) * pricing.output +
        (usage.cacheReadInputTokens / 1_000_000) * pricing.cacheRead +
        (usage.cacheCreationInputTokens / 1_000_000) * pricing.cacheWrite;

      totalCost += cost;

      const modelName = model.includes("sonnet") ? "Sonnet" : model.includes("opus") ? "Opus" : model;
      modelBreakdown[modelName] = {
        tokens: usage.inputTokens + usage.outputTokens,
        cost,
      };
    }

    // Calculate weekly tokens (last 7 days)
    const weekAgo = new Date(now);
    weekAgo.setDate(weekAgo.getDate() - 7);
    const weekAgoStr = weekAgo.toISOString().split("T")[0];

    let weeklyTokens = 0;
    let weeklySessions = 0;
    for (const day of stats.dailyModelTokens) {
      if (day.date >= weekAgoStr) {
        weeklyTokens += Object.values(day.tokensByModel).reduce((sum, t) => sum + t, 0);
      }
    }
    for (const day of stats.dailyActivity) {
      if (day.date >= weekAgoStr) {
        weeklySessions += day.sessionCount;
      }
    }

    // Calculate total tokens including cache
    const totalInputOutput = Object.values(stats.modelUsage).reduce(
      (sum, u) => sum + u.inputTokens + u.outputTokens,
      0,
    );
    const totalCacheTokens = Object.values(stats.modelUsage).reduce(
      (sum, u) => sum + u.cacheReadInputTokens + u.cacheCreationInputTokens,
      0,
    );
    const totalAllTokens = totalInputOutput + totalCacheTokens;
    const cachePercent = totalAllTokens > 0 ? Math.round((totalCacheTokens / totalAllTokens) * 100) : 0;

    const costs: CostMetric[] = [
      {
        amount: totalCost,
        tokens: totalAllTokens,
        cachePercent,
        period: "month",
      },
    ];

    // Add today's cost if we have data
    if (todayTokens) {
      let todayCost = 0;
      for (const [model, tokens] of Object.entries(todayTokens.tokensByModel)) {
        const pricing = PRICING[model as keyof typeof PRICING] || PRICING.default;
        todayCost += (tokens * 0.2 * pricing.input + tokens * 0.8 * pricing.output) / 1_000_000;
      }
      costs.unshift({
        amount: todayCost,
        tokens: todayTotalTokens,
        period: "today",
      });
    }

    return {
      costs,
      raw: {
        source: "local",
        totalSessions: stats.totalSessions,
        totalMessages: stats.totalMessages,
        todayMessages: todayActivity?.messageCount || 0,
        todaySessions: todayActivity?.sessionCount || 0,
        weeklyTokens,
        weeklySessions,
        modelBreakdown,
        lastComputedDate: stats.lastComputedDate,
      },
    };
  } catch (error) {
    return {
      costs: [],
      raw: {},
      error: error instanceof Error ? error.message : "Failed to read Claude Code stats",
    };
  }
}

export const claudeProvider: Provider = {
  id: "claude",
  name: "Claude",
  icon: "claude-icon.png",
  dashboardUrl: "https://claude.ai/settings/usage",
  statusUrl: "https://status.anthropic.com",

  async fetchUsage(account: ProviderAccount): Promise<UsageData> {
    const now = new Date();

    // Get preferred browser from metadata
    const preferredBrowser = account.metadata?.preferredBrowser as BrowserType | undefined;

    // Fetch all data sources in parallel
    const [oauthUsage, localUsage, realtimeUsage] = await Promise.all([
      fetchOAuthUsage(preferredBrowser),
      fetchLocalUsage(),
      fetchRealtimeUsage(),
    ]);

    // Calculate today's cost from real-time JSONL data
    let todayRealtimeCost = 0;
    let todayRealtimeTokens = 0;
    const realtimeModelBreakdown: Record<string, { tokens: number; cost: number }> = {};

    for (const [model, tokens] of Object.entries(realtimeUsage.todayTokens)) {
      const pricing = PRICING[model] || PRICING.default;
      const cost =
        (tokens.input / 1_000_000) * pricing.input +
        (tokens.output / 1_000_000) * pricing.output +
        (tokens.cacheRead / 1_000_000) * pricing.cacheRead +
        (tokens.cacheWrite / 1_000_000) * pricing.cacheWrite;

      todayRealtimeCost += cost;
      todayRealtimeTokens += tokens.input + tokens.output;

      const modelName = model.includes("sonnet")
        ? "Sonnet"
        : model.includes("opus")
          ? "Opus"
          : model.includes("haiku")
            ? "Haiku"
            : model;
      realtimeModelBreakdown[modelName] = {
        tokens: tokens.input + tokens.output,
        cost,
      };
    }

    // Build costs array - prefer real-time for today, use local for historical
    const costs: CostMetric[] = [];

    // Add today's real-time data if we have it
    if (todayRealtimeTokens > 0) {
      costs.push({
        amount: todayRealtimeCost,
        tokens: todayRealtimeTokens,
        period: "today",
      });
    }

    // Add monthly total from local cache
    const monthlyCost = localUsage.costs.find((c) => c.period === "month");
    if (monthlyCost) {
      costs.push(monthlyCost);
    }

    // Combine all data sources
    const hasOAuthData = oauthUsage.session || oauthUsage.weekly;
    const hasLocalData = localUsage.costs.length > 0 || todayRealtimeTokens > 0;

    // Check if Claude Code is installed
    const claudeCodeInstalled = existsSync(CLAUDE_DIR);

    if (!hasOAuthData && !hasLocalData) {
      // Determine the specific error and provide actionable guidance
      let connectionError;
      if (!claudeCodeInstalled) {
        connectionError = {
          message: "Claude Code not installed",
          actionLabel: "Install Claude Code",
          actionUrl: "https://claude.ai/download",
        };
      } else if (oauthUsage.tokenExpired) {
        connectionError = {
          message: "Claude Code token expired",
          actionLabel: "Run Claude Code to refresh",
        };
      } else if (oauthUsage.error?.includes("keychain") || oauthUsage.error?.includes("Keychain")) {
        connectionError = {
          message: "Keychain access denied",
          actionLabel: "Allow in Keychain Access",
        };
      } else {
        connectionError = {
          message: "Not logged in to Claude",
          actionLabel: "Open Claude",
          actionUrl: "https://claude.ai",
        };
      }

      return {
        providerId: "claude",
        fetchedAt: now,
        success: false,
        notConnected: !claudeCodeInstalled && !oauthUsage.tokenExpired,
        tokenExpired: oauthUsage.tokenExpired,
        error: claudeCodeInstalled
          ? oauthUsage.error || localUsage.error || "No Claude data available"
          : "Claude Code not installed",
        connectionError,
      };
    }

    // Build model-specific usage from OAuth limits only (matching Claude Code /usage)
    const models: Record<string, UsageMetric> = {};

    // Add Opus from OAuth if available
    if (oauthUsage.weeklyOpus) {
      models["Opus"] = oauthUsage.weeklyOpus;
    }

    // Add Sonnet from OAuth if available
    if (oauthUsage.weeklySonnet) {
      models["Sonnet"] = oauthUsage.weeklySonnet;
    }

    return {
      providerId: "claude",
      fetchedAt: now,
      success: true,
      planType: hasOAuthData ? "Max" : undefined,
      session: oauthUsage.session,
      weekly: oauthUsage.weekly,
      models: Object.keys(models).length > 0 ? models : undefined,
      costs: costs.length > 0 ? costs : localUsage.costs,
      raw: {
        ...localUsage.raw,
        realtimeTokens: realtimeUsage.todayTokens,
        realtimeModelBreakdown,
        oauthError: oauthUsage.error,
      },
    };
  },
};
