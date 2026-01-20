/**
 * Core types for Model Meter providers
 */

export type ProviderId = "claude" | "openai" | "cursor" | "gemini";

export interface UsageMetric {
  /** Current usage as percentage (0-100) */
  used: number;
  /** Total limit (tokens, requests, etc.) */
  limit?: number;
  /** Remaining amount */
  remaining?: number;
  /** When this metric resets */
  resetsAt?: Date;
  /** Human-readable reset time (e.g., "3h 53m") */
  resetsIn?: string;
}

export interface CostMetric {
  /** Cost in USD */
  amount: number;
  /** Token count associated with this cost */
  tokens?: number;
  /** Percentage of tokens from cache (0-100) */
  cachePercent?: number;
  /** Time period for this cost */
  period: "today" | "week" | "month" | "billing_cycle";
}

/**
 * Actionable connection error with user guidance
 */
export interface ConnectionError {
  /** Human-readable error message */
  message: string;
  /** Label for the action button (e.g., "Open Privacy Settings") */
  actionLabel?: string;
  /** URL to open when action is clicked */
  actionUrl?: string;
}

export interface UsageData {
  /** Provider identifier */
  providerId: ProviderId;
  /** When this data was fetched */
  fetchedAt: Date;
  /** Whether the fetch was successful */
  success: boolean;
  /** Whether the provider is not connected (no session/not logged in) */
  notConnected?: boolean;
  /** Whether the OAuth token is expired (credentials exist but need refresh) */
  tokenExpired?: boolean;
  /** Error message if fetch failed */
  error?: string;
  /** Actionable connection error with guidance for users */
  connectionError?: ConnectionError;
  /** User's plan type (e.g., "Pro", "Max", "Free") */
  planType?: string;

  /** Session/short-term usage (typically resets every few hours) */
  session?: UsageMetric;
  /** Weekly usage */
  weekly?: UsageMetric;
  /** Monthly usage */
  monthly?: UsageMetric;

  /** Model-specific usage (e.g., Sonnet, GPT-4) */
  models?: Record<string, UsageMetric>;

  /** Cost information */
  costs?: CostMetric[];

  /** Extra/overage usage tracking */
  extraUsage?: {
    used: number;
    limit: number;
    /** Cost of extra usage in USD */
    cost?: number;
  };

  /** Raw data from the provider (for debugging) */
  raw?: unknown;
}

export interface ProviderAccount {
  /** Unique identifier for this account */
  id: string;
  /** Display name for the account */
  name: string;
  /** Provider this account belongs to */
  providerId: ProviderId;
  /** How we authenticate with this provider */
  authType: "api_key" | "cookie" | "oauth";
  /** API key (stored securely via Raycast preferences) */
  apiKey?: string;
  /** Whether this account is enabled */
  enabled: boolean;
  /** Last successful fetch timestamp */
  lastFetchedAt?: Date;
  /** Provider-specific metadata */
  metadata?: Record<string, unknown>;
}

export interface Provider {
  /** Unique identifier */
  id: ProviderId;
  /** Display name */
  name: string;
  /** Icon for the provider (emoji or asset name) */
  icon: string;
  /** Provider's dashboard URL */
  dashboardUrl: string;
  /** Provider's status page URL */
  statusUrl?: string;
  /** Fetch usage data for an account */
  fetchUsage: (account: ProviderAccount) => Promise<UsageData>;
}

export interface ProviderConfig {
  /** API key from preferences */
  apiKey?: string;
  /** Whether this provider is enabled */
  enabled: boolean;
}

export interface AllProvidersUsage {
  /** Usage data by provider ID */
  providers: Record<ProviderId, UsageData | null>;
  /** When this data was fetched */
  fetchedAt: Date;
  /** Whether any provider has errors */
  hasErrors: boolean;
  /** Whether data is currently being fetched */
  isLoading: boolean;
}

/**
 * Notification threshold configuration
 */
export interface ThresholdConfig {
  /** Warning threshold percentage (default: 80) */
  warning: number;
  /** Critical threshold percentage (default: 95) */
  critical: number;
}

/**
 * Get the status level based on usage percentage
 */
export type UsageStatus = "normal" | "warning" | "critical";

export function getUsageStatus(used: number, thresholds: ThresholdConfig): UsageStatus {
  if (used >= thresholds.critical) return "critical";
  if (used >= thresholds.warning) return "warning";
  return "normal";
}

/**
 * Format a duration in milliseconds to a human-readable string
 */
export function formatDuration(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

  if (days > 0) {
    const remainingHours = hours % 24;
    return remainingHours > 0 ? `${days}d ${remainingHours}h` : `${days}d`;
  }
  if (hours > 0) {
    const remainingMinutes = minutes % 60;
    return remainingMinutes > 0 ? `${hours}h ${remainingMinutes}m` : `${hours}h`;
  }
  if (minutes > 0) {
    return `${minutes}m`;
  }
  return `${seconds}s`;
}

/**
 * Calculate time until a date and format it
 */
export function timeUntil(date: Date): string {
  const now = new Date();
  const diff = date.getTime() - now.getTime();
  if (diff <= 0) return "now";
  return formatDuration(diff);
}
