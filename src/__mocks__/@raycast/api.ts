/**
 * Mock for @raycast/api
 * Used in tests to simulate Raycast API behavior
 */

import { vi } from "vitest";

// In-memory storage for testing
const storage = new Map<string, string>();

export const LocalStorage = {
  getItem: vi.fn(async (key: string) => storage.get(key) ?? null),
  setItem: vi.fn(async (key: string, value: string) => {
    storage.set(key, value);
  }),
  removeItem: vi.fn(async (key: string) => {
    storage.delete(key);
  }),
  allItems: vi.fn(async () => Object.fromEntries(storage)),
  clear: vi.fn(async () => {
    storage.clear();
  }),
  // Helper for tests to reset storage
  _reset: () => storage.clear(),
  _getStorage: () => storage,
};

export const getPreferenceValues = vi.fn(() => ({
  refreshInterval: "5",
  warningThreshold: "80",
  criticalThreshold: "95",
}));

export const showHUD = vi.fn();
export const showToast = vi.fn();
export const open = vi.fn();
export const openExtensionPreferences = vi.fn();

export const Toast = {
  Style: {
    Success: "success",
    Failure: "failure",
    Animated: "animated",
  },
};

export const Icon = {
  Circle: "circle",
  CheckCircle: "check-circle",
  XMarkCircle: "x-mark-circle",
  Warning: "warning",
  Plus: "plus",
  Gear: "gear",
  ArrowRight: "arrow-right",
  ArrowClockwise: "arrow-clockwise",
  Clock: "clock",
  Trash: "trash",
  CircleProgress: "circle-progress",
  Stars: "stars",
  Wand: "wand",
  LightBulb: "light-bulb",
  ComputerChip: "computer-chip",
  Gauge: "gauge",
  BarChart: "bar-chart",
  Link: "link",
  Coins: "coins",
  ExclamationMark: "exclamation-mark",
};

export const Color = {
  Red: "red",
  Orange: "orange",
  Yellow: "yellow",
  Green: "green",
  Blue: "blue",
  Purple: "purple",
  SecondaryText: "secondary-text",
};

export const MenuBarExtra = {
  Section: ({ children }: { children: React.ReactNode }) => children,
  Item: () => null,
  Submenu: ({ children }: { children: React.ReactNode }) => children,
};
