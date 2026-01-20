/**
 * OpenAI/ChatGPT provider implementation
 *
 * Supports multiple data sources:
 * 1. Codex CLI: Reads local JSONL files from ~/.codex/sessions for rate limits
 * 2. Cookie: Uses ChatGPT backend API for individual user data
 */

import { Provider, ProviderAccount, UsageData, UsageMetric, CostMetric, timeUntil } from "./types";
import { getChatGPTSession, BrowserType } from "../cookies";
import { homedir } from "os";
import { readdir, stat } from "fs/promises";
import { existsSync } from "fs";
import { join } from "path";
import { createReadStream } from "fs";
import { createInterface } from "readline";

const CHATGPT_BACKEND_API = "https://chatgpt.com/backend-api";

// Codex CLI local file paths
const CODEX_DIR = join(homedir(), ".codex");
const CODEX_SESSIONS_DIR = join(CODEX_DIR, "sessions");

// Pricing per 1M tokens (GPT-4o class models)
const CODEX_PRICING: Record<string, { input: number; output: number; cachedInput: number }> = {
  "gpt-4o": { input: 2.5, output: 10, cachedInput: 1.25 },
  "gpt-4o-mini": { input: 0.15, output: 0.6, cachedInput: 0.075 },
  "gpt-5": { input: 3, output: 15, cachedInput: 1.5 },
  "gpt-5.2": { input: 3, output: 15, cachedInput: 1.5 },
  o1: { input: 15, output: 60, cachedInput: 7.5 },
  "o1-mini": { input: 1.1, output: 4.4, cachedInput: 0.55 },
  "o1-pro": { input: 150, output: 600, cachedInput: 75 },
  default: { input: 3, output: 15, cachedInput: 1.5 },
};

// ChatGPT Plus pricing
const CHATGPT_PLUS_MONTHLY = 20; // USD

interface ChatGPTAccountResponse {
  account_user_role: string;
  accounts: {
    [key: string]: {
      account: {
        account_user_role: string;
        account_user_id: string;
        processor: {
          a001: {
            has_customer_object: boolean;
          };
          b001: {
            has_transaction_history: boolean;
          };
        };
        account_id: string;
        organization_id: string | null;
        is_most_recent_expired_subscription_gratis: boolean;
        has_previously_paid_subscription: boolean;
        name: string | null;
        profile_picture_id: string | null;
        profile_picture_url: string | null;
        structure: string;
        plan_type: string;
        is_deactivated: boolean;
        promo_data: Record<string, unknown>;
      };
      features: string[];
      entitlement: {
        subscription_id: string | null;
        has_active_subscription: boolean;
        subscription_plan: string;
        expires_at: string | null;
        billing_period: string | null;
      };
      rate_limits: Array<{
        type: string;
        limit: number;
        remaining: number;
        resets_at: string;
      }>;
      last_active_subscription: {
        subscription_id: string | null;
        purchase_origin_platform: string | null;
        will_renew: boolean;
      };
    };
  };
}

interface CodexTokenCount {
  type: "token_count";
  info: {
    total_token_usage: {
      input_tokens: number;
      cached_input_tokens: number;
      output_tokens: number;
      reasoning_output_tokens: number;
      total_tokens: number;
    };
  };
  rate_limits: {
    primary: {
      used_percent: number;
      window_minutes: number;
      resets_at: number;
    };
    secondary: {
      used_percent: number;
      window_minutes: number;
      resets_at: number;
    };
    plan_type: string | null;
  };
}

interface CodexJsonlMessage {
  timestamp: string;
  type: string;
  payload: CodexTokenCount | unknown;
}

/**
 * Find the most recent JSONL files from Codex sessions
 */
async function findRecentCodexFiles(daysBack: number = 30): Promise<string[]> {
  const files: string[] = [];

  if (!existsSync(CODEX_SESSIONS_DIR)) {
    return files;
  }

  const cutoffDate = new Date();
  cutoffDate.setDate(cutoffDate.getDate() - daysBack);

  async function walkDir(dir: string) {
    try {
      const entries = await readdir(dir);
      for (const entry of entries) {
        const fullPath = join(dir, entry);
        const fileStat = await stat(fullPath).catch(() => null);
        if (!fileStat) continue;

        if (fileStat.isDirectory()) {
          await walkDir(fullPath);
        } else if (entry.endsWith(".jsonl") && fileStat.mtime >= cutoffDate) {
          files.push(fullPath);
        }
      }
    } catch {
      // Skip directories we can't read
    }
  }

  await walkDir(CODEX_SESSIONS_DIR);
  return files;
}

/**
 * Read Codex CLI usage from local JSONL files
 */
async function fetchCodexUsage(): Promise<{
  session?: UsageMetric;
  weekly?: UsageMetric;
  costs: CostMetric[];
  totalTokens: { input: number; output: number; cached: number };
  error?: string;
}> {
  const result: {
    session?: UsageMetric;
    weekly?: UsageMetric;
    costs: CostMetric[];
    totalTokens: { input: number; output: number; cached: number };
    error?: string;
  } = {
    costs: [],
    totalTokens: { input: 0, output: 0, cached: 0 },
  };

  try {
    if (!existsSync(CODEX_DIR)) {
      return { ...result, error: "Codex CLI not installed" };
    }

    const files = await findRecentCodexFiles(30);
    if (files.length === 0) {
      return { ...result, error: "No recent Codex sessions found" };
    }

    let latestRateLimits: CodexTokenCount["rate_limits"] | null = null;
    let latestTimestamp = 0;

    const today = new Date();
    const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    const todayTokens = { input: 0, output: 0, cached: 0 };

    // Process all files to get token totals and find latest rate limits
    for (const filePath of files) {
      try {
        const rl = createInterface({
          input: createReadStream(filePath),
          crlfDelay: Infinity,
        });

        let lastTokenUsage: CodexTokenCount["info"]["total_token_usage"] | null = null;
        const fileDate = await stat(filePath).then((s) => s.mtime);

        for await (const line of rl) {
          if (!line.trim()) continue;
          try {
            const msg: CodexJsonlMessage = JSON.parse(line);

            if (msg.type === "event_msg" && msg.payload && typeof msg.payload === "object") {
              const payload = msg.payload as CodexTokenCount;
              if (payload.type === "token_count") {
                const timestamp = new Date(msg.timestamp).getTime();

                // Track latest rate limits
                if (timestamp > latestTimestamp && payload.rate_limits) {
                  latestTimestamp = timestamp;
                  latestRateLimits = payload.rate_limits;
                }

                // Track token usage
                if (payload.info?.total_token_usage) {
                  lastTokenUsage = payload.info.total_token_usage;
                }
              }
            }
          } catch {
            // Skip malformed JSON lines
          }
        }

        // Add this file's token usage to totals
        if (lastTokenUsage) {
          result.totalTokens.input += lastTokenUsage.input_tokens;
          result.totalTokens.output += lastTokenUsage.output_tokens;
          result.totalTokens.cached += lastTokenUsage.cached_input_tokens;

          // Add to today's tokens if file is from today
          if (fileDate >= startOfToday) {
            todayTokens.input += lastTokenUsage.input_tokens;
            todayTokens.output += lastTokenUsage.output_tokens;
            todayTokens.cached += lastTokenUsage.cached_input_tokens;
          }
        }
      } catch {
        // Skip files we can't read
      }
    }

    // Parse rate limits into metrics
    const now = Date.now();
    if (latestRateLimits) {
      // Primary = 5-hour session limit
      if (latestRateLimits.primary) {
        const resetTime = latestRateLimits.primary.resets_at * 1000;
        const isExpired = resetTime <= now;
        const resetDate = isExpired ? undefined : new Date(resetTime);
        result.session = {
          used: isExpired ? 0 : latestRateLimits.primary.used_percent,
          resetsAt: resetDate,
          resetsIn: resetDate ? timeUntil(resetDate) : undefined,
        };
      }

      // Secondary = 7-day weekly limit
      if (latestRateLimits.secondary) {
        const resetTime = latestRateLimits.secondary.resets_at * 1000;
        const isExpired = resetTime <= now;
        const resetDate = isExpired ? undefined : new Date(resetTime);
        result.weekly = {
          used: isExpired ? 0 : latestRateLimits.secondary.used_percent,
          resetsAt: resetDate,
          resetsIn: resetDate ? timeUntil(resetDate) : undefined,
        };
      }
    }

    // Calculate costs
    const pricing = CODEX_PRICING.default;
    const totalAllTokens = result.totalTokens.input + result.totalTokens.output + result.totalTokens.cached;
    const monthlyCost =
      (result.totalTokens.input / 1_000_000) * pricing.input +
      (result.totalTokens.output / 1_000_000) * pricing.output +
      (result.totalTokens.cached / 1_000_000) * pricing.cachedInput;

    result.costs.push({
      amount: monthlyCost,
      tokens: totalAllTokens,
      period: "month",
    });

    // Add today's cost if we have data
    const todayAllTokens = todayTokens.input + todayTokens.output + todayTokens.cached;
    if (todayAllTokens > 0) {
      const todayCost =
        (todayTokens.input / 1_000_000) * pricing.input +
        (todayTokens.output / 1_000_000) * pricing.output +
        (todayTokens.cached / 1_000_000) * pricing.cachedInput;

      result.costs.unshift({
        amount: todayCost,
        tokens: todayAllTokens,
        period: "today",
      });
    }

    return result;
  } catch (error) {
    return {
      ...result,
      error: error instanceof Error ? error.message : "Failed to read Codex data",
    };
  }
}

/**
 * Fetch usage from ChatGPT backend API using session cookie
 */
async function fetchChatGPTUsage(preferredBrowser?: BrowserType): Promise<{
  session?: UsageMetric;
  weekly?: UsageMetric;
  models?: Record<string, UsageMetric>;
  planType?: string;
  error?: string;
}> {
  try {
    const cookieResult = await getChatGPTSession(preferredBrowser);

    if (!cookieResult.sessionToken) {
      return { error: cookieResult.error || "Could not read ChatGPT session cookie" };
    }

    // Fetch account info which includes rate limits
    const response = await fetch(`${CHATGPT_BACKEND_API}/accounts/check/v4-2023-04-27`, {
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        Cookie: `__Secure-next-auth.session-token=${cookieResult.sessionToken}`,
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36",
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      return { error: `ChatGPT API error: ${response.status} - ${errorText}` };
    }

    const data: ChatGPTAccountResponse = await response.json();

    const result: {
      session?: UsageMetric;
      weekly?: UsageMetric;
      models?: Record<string, UsageMetric>;
      planType?: string;
    } = {};

    // Parse account data
    const accounts = Object.values(data.accounts);
    if (accounts.length > 0) {
      const primaryAccount = accounts[0];
      result.planType = primaryAccount.entitlement?.subscription_plan || "free";

      // Parse rate limits
      if (primaryAccount.rate_limits && primaryAccount.rate_limits.length > 0) {
        const models: Record<string, UsageMetric> = {};

        for (const rateLimit of primaryAccount.rate_limits) {
          const resetDate = rateLimit.resets_at ? new Date(rateLimit.resets_at) : undefined;
          const used = ((rateLimit.limit - rateLimit.remaining) / rateLimit.limit) * 100;

          const metric: UsageMetric = {
            used,
            limit: rateLimit.limit,
            remaining: rateLimit.remaining,
            resetsAt: resetDate,
            resetsIn: resetDate ? timeUntil(resetDate) : undefined,
          };

          // Map rate limit types to friendly names
          const typeMap: Record<string, string> = {
            "gpt-4": "GPT-4",
            "gpt-4o": "GPT-4o",
            "gpt-4o-mini": "GPT-4o Mini",
            o1: "o1",
            "o1-mini": "o1 Mini",
            "o1-pro": "o1 Pro",
            default: rateLimit.type,
          };

          const modelName = typeMap[rateLimit.type] || rateLimit.type;
          models[modelName] = metric;

          // Use the first rate limit as session metric
          if (!result.session) {
            result.session = metric;
          }
        }

        if (Object.keys(models).length > 0) {
          result.models = models;
        }
      }
    }

    return result;
  } catch (error) {
    return {
      error: `ChatGPT fetch failed: ${error instanceof Error ? error.message : "Unknown error"}`,
    };
  }
}

export const openaiProvider: Provider = {
  id: "openai",
  name: "OpenAI",
  icon: "openai-icon.png",
  dashboardUrl: "https://platform.openai.com/usage",
  statusUrl: "https://status.openai.com",

  async fetchUsage(account: ProviderAccount): Promise<UsageData> {
    const now = new Date();
    const preferredBrowser = account.metadata?.preferredBrowser as BrowserType | undefined;

    // Try Codex CLI local files first (like Claude Code)
    const codexUsage = await fetchCodexUsage();

    // Check if Codex is installed and has data
    const codexInstalled = existsSync(CODEX_DIR);
    const hasCodexData = codexUsage.session || codexUsage.weekly || codexUsage.costs.length > 0;

    if (hasCodexData) {
      return {
        providerId: "openai",
        fetchedAt: now,
        success: true,
        planType: "Codex",
        session: codexUsage.session,
        weekly: codexUsage.weekly,
        costs: codexUsage.costs.length > 0 ? codexUsage.costs : undefined,
        raw: {
          source: "codex",
          totalTokens: codexUsage.totalTokens,
        },
      };
    }

    // Fall back to ChatGPT cookie-based auth
    const chatgptUsage = await fetchChatGPTUsage(preferredBrowser);

    if (chatgptUsage.error && !chatgptUsage.session) {
      // Check if this is a "not connected" error
      const isNotConnected =
        !codexInstalled && (chatgptUsage.error.includes("not found") || chatgptUsage.error.includes("Could not read"));

      // Determine the specific error and provide actionable guidance
      let connectionError;
      if (!codexInstalled && isNotConnected) {
        connectionError = {
          message: "Codex CLI not installed",
          actionLabel: "Install Codex CLI",
          actionUrl: "https://github.com/openai/codex",
        };
      } else if (chatgptUsage.error.includes("cookie") || chatgptUsage.error.includes("Could not read")) {
        connectionError = {
          message: "Not logged in to ChatGPT",
          actionLabel: "Open ChatGPT",
          actionUrl: "https://chatgpt.com",
        };
      } else {
        connectionError = {
          message: "Could not connect to OpenAI",
          actionLabel: "Open OpenAI Dashboard",
          actionUrl: "https://platform.openai.com",
        };
      }

      return {
        providerId: "openai",
        fetchedAt: now,
        success: false,
        notConnected: isNotConnected,
        error: codexUsage.error || chatgptUsage.error,
        connectionError,
      };
    }

    // Build cost info based on plan type
    const costs: CostMetric[] = [];
    if (chatgptUsage.planType && chatgptUsage.planType !== "free") {
      costs.push({
        amount: CHATGPT_PLUS_MONTHLY,
        period: "month",
      });
    }

    return {
      providerId: "openai",
      fetchedAt: now,
      success: true,
      planType: chatgptUsage.planType === "free" ? "Free" : chatgptUsage.planType === "plus" ? "Plus" : "Pro",
      session: chatgptUsage.session,
      models: chatgptUsage.models,
      costs: costs.length > 0 ? costs : undefined,
      raw: {
        source: "cookie",
        planType: chatgptUsage.planType,
        cookieError: chatgptUsage.error,
      },
    };
  },
};
