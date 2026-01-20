/**
 * Model Meter - Menu Bar Command
 *
 * Displays AI usage metrics in the macOS menu bar with a dropdown
 * showing detailed usage for each configured provider.
 *
 * Design inspired by CodexBar - shows only connected providers with
 * detailed usage metrics and quick actions.
 */

import { MenuBarExtra, open, openExtensionPreferences, Icon, Color, getPreferenceValues, LocalStorage } from "@raycast/api";
import { useCachedState } from "@raycast/utils";
import { useEffect, useMemo, useState } from "react";
import {
  fetchAllUsage,
  getConfiguredProviderIds,
  getProviderIds,
  getProvider,
  getThresholds,
  getCachedAllUsage,
} from "./lib/providers";
import { AllProvidersUsage, ProviderId, UsageMetric, CostMetric } from "./lib/providers/types";
import { checkAndNotify } from "./lib/notifications";
import { clearAllCache, isFirstRun, markInitialized } from "./lib/storage";

interface Preferences {
  menuBarIcon?: string;
  showToolbarInfo?: boolean;
  toolbarProvider?: string;
  toolbarDataType?: string;
  usageDisplayMode?: string;
  refreshInterval?: string;
}

/**
 * Map icon preference to Raycast Icon
 */
function getMenuBarIcon(iconPref: string): Icon {
  switch (iconPref) {
    case "stars":
      return Icon.Stars;
    case "wand":
      return Icon.Wand;
    case "lightbulb":
      return Icon.LightBulb;
    case "chip":
      return Icon.ComputerChip;
    case "gauge":
      return Icon.Gauge;
    case "barchart":
      return Icon.BarChart;
    default:
      return Icon.Stars;
  }
}

// Login URLs for each provider (where users can authenticate)
const PROVIDER_LOGIN_URLS: Record<ProviderId, string> = {
  claude: "https://claude.ai",
  openai: "https://chatgpt.com",
  cursor: "https://cursor.com/settings",
  gemini: "https://aistudio.google.com",
};

export default function Command() {
  const [usageData, setUsageData] = useCachedState<AllProvidersUsage | null>("usageData", null);
  const [firstRun, setFirstRun] = useState<boolean | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const configuredProviders = useMemo(() => getConfiguredProviderIds(), []);
  const prefs = useMemo(() => getPreferenceValues<Preferences>(), []);
  const refreshIntervalMinutes = useMemo(() => {
    return parseInt(prefs.refreshInterval || "5", 10);
  }, [prefs.refreshInterval]);
  const usageDisplayMode = useMemo(() => {
    return (prefs.usageDisplayMode || "used") as "used" | "remaining";
  }, [prefs.usageDisplayMode]);
  const menuBarIcon = useMemo(() => getMenuBarIcon(prefs.menuBarIcon || "stars"), [prefs.menuBarIcon]);

  // Compute countdown directly from persisted data
  const countdown = useMemo(() => {
    if (!usageData?.fetchedAt) return "";

    const fetchedAt = new Date(usageData.fetchedAt).getTime();
    const intervalMs = refreshIntervalMinutes * 60 * 1000;
    const nextRefresh = fetchedAt + intervalMs;
    const remaining = nextRefresh - Date.now();

    if (remaining <= 0) return "now";

    const minutes = Math.floor(remaining / 60000);
    const seconds = Math.floor((remaining % 60000) / 1000);
    return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`;
  }, [usageData?.fetchedAt, refreshIntervalMinutes]);

  async function refresh() {
    setIsLoading(true);
    try {
      const data = await fetchAllUsage(false);
      setUsageData(data);

      for (const providerId of configuredProviders) {
        const usage = data.providers[providerId];
        if (usage?.success) {
          await checkAndNotify(usage);
        }
      }
    } catch (error) {
      console.error("Failed to fetch usage data:", error);
    } finally {
      setIsLoading(false);
    }
  }

  useEffect(() => {
    async function checkAndRefresh() {
      const { needsRefresh } = await getCachedAllUsage();
      if (needsRefresh) {
        refresh();
      }
    }
    checkAndRefresh();
  }, []);

  // Check for first run
  useEffect(() => {
    isFirstRun().then(setFirstRun);
  }, []);

  // Filter to only connected providers
  const connectedProviders = configuredProviders.filter((id) => {
    const usage = usageData?.providers[id];
    return usage?.success && !usage?.notConnected;
  });

  const menuBarDisplay = buildMenuBarDisplay(usageData, connectedProviders, prefs, usageDisplayMode, menuBarIcon);

  // Show loading state while checking first run status
  if (firstRun === null) {
    return <MenuBarExtra icon={menuBarIcon} tooltip="Model Meter - AI Usage" isLoading />;
  }

  // Show welcome screen on first run
  if (firstRun) {
    return (
      <MenuBarExtra icon={menuBarIcon} tooltip="Model Meter - AI Usage">
        <MenuBarExtra.Section>
          <MenuBarExtra.Item title="Welcome to Model Meter!" subtitle="Track your AI usage" />
          {isLoading ? (
            <MenuBarExtra.Item title="Connecting to providers..." icon={Icon.CircleProgress} />
          ) : (
            <MenuBarExtra.Item
              title="Get Started"
              icon={Icon.ArrowRight}
              onAction={async () => {
                await markInitialized();
                await refresh();
                setFirstRun(false);
              }}
            />
          )}
        </MenuBarExtra.Section>
        <MenuBarExtra.Section>
          <MenuBarExtra.Item
            title="Settings"
            icon={Icon.Gear}
            shortcut={{ modifiers: ["cmd"], key: "," }}
            onAction={() => openExtensionPreferences()}
          />
        </MenuBarExtra.Section>
      </MenuBarExtra>
    );
  }

  return (
    <MenuBarExtra icon={menuBarDisplay.icon} title={menuBarDisplay.title} tooltip="Model Meter - AI Usage">
      {/* Connected Providers Only */}
      {connectedProviders.map((id) => {
        const provider = getProvider(id);
        const usage = usageData?.providers[id];

        return (
          <ProviderSection
            key={id}
            name={provider.name}
            icon={provider.icon}
            session={usage?.session}
            weekly={usage?.weekly}
            monthly={usage?.monthly}
            models={usage?.models}
            costs={usage?.costs}
            dashboardUrl={provider.dashboardUrl}
            displayMode={usageDisplayMode}
          />
        );
      })}

      {/* Add Provider Submenu */}
      <MenuBarExtra.Submenu title="Add Provider" icon={Icon.Plus}>
        {getProviderIds().map((id) => {
          const provider = getProvider(id);
          const usage = usageData?.providers[id];
          const isConnected = connectedProviders.includes(id);
          const connectionError = usage?.connectionError;

          // Determine icon and subtitle based on state
          let icon: { source: string; tintColor?: Color };
          let subtitle: string;
          let onAction: (() => void) | undefined;

          if (isConnected) {
            icon = { source: provider.icon, tintColor: Color.SecondaryText };
            subtitle = "Connected";
            onAction = undefined;
          } else if (connectionError) {
            // Use actionable error message from provider
            icon = { source: provider.icon, tintColor: Color.Orange };
            subtitle = connectionError.message;
            onAction = connectionError.actionUrl ? () => open(connectionError.actionUrl!) : undefined;
          } else {
            icon = { source: provider.icon };
            subtitle = "Click to login";
            onAction = () => open(PROVIDER_LOGIN_URLS[id]);
          }

          return (
            <MenuBarExtra.Item key={id} title={provider.name} icon={icon} subtitle={subtitle} onAction={onAction} />
          );
        })}
      </MenuBarExtra.Submenu>

      {/* Global Actions */}
      <MenuBarExtra.Section>
        <MenuBarExtra.Item
          title="Refresh"
          icon={Icon.ArrowClockwise}
          shortcut={{ modifiers: ["cmd"], key: "r" }}
          onAction={async () => {
            await clearAllCache();
            await refresh();
          }}
        />
        {countdown && (
          <MenuBarExtra.Item
            title={`Next refresh in ${countdown}`}
            icon={{ source: Icon.Clock, tintColor: Color.SecondaryText }}
          />
        )}
        <MenuBarExtra.Item title="Settings" icon={Icon.Gear} onAction={() => openExtensionPreferences()} />
        <MenuBarExtra.Item
          title="Reset Extension"
          icon={Icon.Trash}
          onAction={async () => {
            await LocalStorage.clear();
            setUsageData(null);
            setFirstRun(true);
          }}
        />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}

/**
 * Helper to determine if icon is an asset file or emoji
 */
function getIconSource(icon: string): { source: string } | string {
  if (icon.endsWith(".png") || icon.endsWith(".svg")) {
    return { source: icon };
  }
  return icon;
}

/**
 * Provider section showing all data for a single provider
 */
function ProviderSection({
  name,
  icon,
  session,
  weekly,
  monthly,
  models,
  costs,
  dashboardUrl,
  displayMode,
}: {
  name: string;
  icon: string;
  session?: UsageMetric;
  weekly?: UsageMetric;
  monthly?: UsageMetric;
  models?: Record<string, UsageMetric>;
  costs?: CostMetric[];
  dashboardUrl: string;
  displayMode: "used" | "remaining";
}) {
  const hasUsageData = session || weekly || monthly || (models && Object.keys(models).length > 0);
  const hasCostData = costs && costs.length > 0;
  const iconSource = getIconSource(icon);

  return (
    <MenuBarExtra.Section>
      {/* Provider header with icon */}
      <MenuBarExtra.Item title={name} icon={iconSource} />
      {/* Usage */}
      {hasUsageData ? (
        <>
          {session && <UsageItem label="Session" metric={session} displayMode={displayMode} />}
          {weekly && <UsageItem label="Weekly" metric={weekly} displayMode={displayMode} />}
          {monthly && <UsageItem label="Monthly" metric={monthly} displayMode={displayMode} />}

          {/* Model-specific usage */}
          {models &&
            Object.entries(models).map(([modelName, metric]) => (
              <UsageItem key={modelName} label={modelName} metric={metric} displayMode={displayMode} />
            ))}
        </>
      ) : (
        <MenuBarExtra.Item
          title="Usage: unavailable"
          subtitle="Log in for usage limits"
          icon={{ source: Icon.ExclamationMark, tintColor: Color.Orange }}
          onAction={() => open(dashboardUrl)}
        />
      )}

      {/* Cost */}
      {hasCostData ? (
        costs.map((cost, index) => (
          <MenuBarExtra.Item
            key={index}
            title={`${formatPeriod(cost.period)}: $${cost.amount.toFixed(2)}`}
            subtitle={cost.tokens ? `(${formatTokens(cost.tokens)} tokens)` : undefined}
            icon={Icon.Coins}
          />
        ))
      ) : (
        <MenuBarExtra.Item title="Cost: unavailable" icon={{ source: Icon.Coins, tintColor: Color.SecondaryText }} />
      )}

      {/* Actions */}
      <MenuBarExtra.Item title="Dashboard" icon={Icon.Link} onAction={() => open(dashboardUrl)} />
    </MenuBarExtra.Section>
  );
}

/**
 * Usage item component showing progress and reset time
 */
function UsageItem({
  label,
  metric,
  displayMode,
}: {
  label: string;
  metric: UsageMetric;
  displayMode: "used" | "remaining";
}) {
  const thresholds = getThresholds();

  // Calculate display value based on mode
  const displayValue = displayMode === "remaining" ? 100 - metric.used : metric.used;
  const displayLabel = displayMode === "remaining" ? "left" : "used";

  // Color logic: for "remaining" mode, invert the thresholds
  const statusColor =
    displayMode === "remaining"
      ? displayValue <= 100 - thresholds.critical
        ? Color.Red
        : displayValue <= 100 - thresholds.warning
          ? Color.Orange
          : Color.Green
      : metric.used >= thresholds.critical
        ? Color.Red
        : metric.used >= thresholds.warning
          ? Color.Orange
          : Color.Green;

  // Build title with reset time in brackets if available
  const resetPart = metric.resetsIn ? ` (Resets in: ${metric.resetsIn})` : "";
  const title = `${label}: ${displayValue.toFixed(0)}% ${displayLabel}${resetPart}`;

  // If no reset time but has remaining (tokens), show as subtitle
  const hasTokenCount = !metric.resetsIn && metric.remaining !== undefined;
  const subtitle = hasTokenCount ? `${formatTokens(metric.remaining!)} tokens` : undefined;

  return <MenuBarExtra.Item title={title} subtitle={subtitle} icon={{ source: Icon.Circle, tintColor: statusColor }} />;
}

interface MenuBarDisplay {
  icon: Icon | { source: string };
  title: string;
}

/**
 * Build the menu bar icon and title
 */
function buildMenuBarDisplay(
  data: AllProvidersUsage | null,
  connectedProviders: ProviderId[],
  prefs: Preferences,
  displayMode: "used" | "remaining",
  defaultIcon: Icon,
): MenuBarDisplay {
  // If showToolbarInfo is disabled, just show the default icon
  if (!prefs.showToolbarInfo || !data) {
    return { icon: defaultIcon, title: "" };
  }

  // Determine which provider to show
  let targetProviderId: ProviderId | null = null;

  if (prefs.toolbarProvider === "first" || !prefs.toolbarProvider) {
    targetProviderId = connectedProviders[0] || null;
  } else {
    const requestedProvider = prefs.toolbarProvider as ProviderId;
    if (connectedProviders.includes(requestedProvider)) {
      targetProviderId = requestedProvider;
    }
  }

  if (!targetProviderId) {
    return { icon: defaultIcon, title: "—" };
  }

  const provider = getProvider(targetProviderId);
  const usage = data.providers[targetProviderId];

  if (!usage?.success) {
    // Show warning indicator for expired tokens instead of generic dash
    if (usage?.tokenExpired) {
      return { icon: { source: provider.icon }, title: "!" };
    }
    return { icon: defaultIcon, title: "—" };
  }

  // Get the metric based on toolbarDataType
  const dataType = prefs.toolbarDataType || "session";
  let metric: UsageMetric | undefined;

  if (dataType === "highest") {
    // Find the highest usage among session, weekly, monthly
    const candidates = [usage.session, usage.weekly, usage.monthly].filter(Boolean) as UsageMetric[];
    metric = candidates.reduce((highest, current) => {
      return current.used > (highest?.used ?? 0) ? current : highest;
    }, candidates[0]);
  } else {
    metric = dataType === "session" ? usage.session : dataType === "weekly" ? usage.weekly : usage.monthly;
  }

  if (!metric) {
    return { icon: { source: provider.icon }, title: "—" };
  }

  // Format the display value
  const displayValue = displayMode === "remaining" ? 100 - metric.used : metric.used;
  const displayLabel = displayMode === "remaining" ? "left" : "used";

  return {
    icon: { source: provider.icon },
    title: `${displayValue.toFixed(0)}% ${displayLabel}`,
  };
}

/**
 * Format period label
 */
function formatPeriod(period: string): string {
  switch (period) {
    case "today":
      return "Today";
    case "week":
      return "This week";
    case "month":
      return "This month";
    case "billing_cycle":
      return "Billing cycle";
    default:
      return period;
  }
}

/**
 * Format token count for display
 */
function formatTokens(tokens: number): string {
  if (tokens >= 1_000_000_000) {
    return `${(tokens / 1_000_000_000).toFixed(1)}B`;
  }
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1)}K`;
  }
  return tokens.toString();
}
