# Comprehensive Test Suite for Model Meter

## Overview

Build a comprehensive test suite to increase coverage from **5.19% to 80%+** across all modules. The test suite will cover cookie extraction, provider implementations, storage operations, notifications, and utility functions.

**Current State:**
- 34 tests passing
- `types.ts` at 100% coverage
- `storage.ts` at 45% coverage
- All provider files at 0% coverage
- Cookie extraction at 0% functional coverage

## Problem Statement

The extension handles sensitive authentication data (OAuth tokens, browser cookies, keychain access) and makes critical API calls to track AI usage limits. Without comprehensive test coverage:

1. **Security risks** - SQL injection, token handling, and temp file operations are undertested
2. **Reliability gaps** - Provider error handling paths are untested
3. **Regression risk** - Future changes could break functionality silently
4. **Confidence** - Can't refactor safely without tests

## Proposed Solution

Implement a layered testing strategy:

```
┌─────────────────────────────────────────────────────────────┐
│                    Integration Tests (10%)                   │
│           Full flows with comprehensive mocking              │
└──────────────────────────┬──────────────────────────────────┘
                           │
┌──────────────────────────┴──────────────────────────────────┐
│                      Unit Tests (90%)                        │
│      Pure functions + isolated modules with mocks            │
└─────────────────────────────────────────────────────────────┘
```

## Technical Approach

### Phase 1: Expand Mock Infrastructure

Create comprehensive mocks for system dependencies.

#### 1.1 Filesystem Mock (`src/__mocks__/fs.ts`)

```typescript
import { vi } from "vitest";

const mockFiles = new Map<string, string | Buffer>();
const mockDirs = new Set<string>();

export const existsSync = vi.fn((path: string) => {
  return mockFiles.has(path) || mockDirs.has(path);
});

export const readFileSync = vi.fn((path: string) => {
  if (!mockFiles.has(path)) {
    const error = new Error(`ENOENT: no such file or directory, open '${path}'`) as NodeJS.ErrnoException;
    error.code = "ENOENT";
    throw error;
  }
  return mockFiles.get(path);
});

export const createReadStream = vi.fn((path: string) => {
  const content = mockFiles.get(path) || "";
  const { Readable } = require("stream");
  return Readable.from(content.toString().split("\n"));
});

// Test helpers
export const _setMockFile = (path: string, content: string | Buffer) => mockFiles.set(path, content);
export const _setMockDir = (path: string) => mockDirs.add(path);
export const _reset = () => { mockFiles.clear(); mockDirs.clear(); };
```

#### 1.2 Filesystem Promises Mock (`src/__mocks__/fs/promises.ts`)

```typescript
import { vi } from "vitest";

const mockFiles = new Map<string, string | Buffer>();

export const readFile = vi.fn(async (path: string) => {
  if (!mockFiles.has(path)) {
    const error = new Error(`ENOENT`) as NodeJS.ErrnoException;
    error.code = "ENOENT";
    throw error;
  }
  return mockFiles.get(path);
});

export const writeFile = vi.fn(async (path: string, content: string) => {
  mockFiles.set(path, content);
});

export const readdir = vi.fn(async (path: string) => []);
export const stat = vi.fn(async (path: string) => ({ mtime: new Date() }));
export const copyFile = vi.fn(async () => {});
export const unlink = vi.fn(async () => {});

export const _setMockFile = (path: string, content: string) => mockFiles.set(path, content);
export const _reset = () => mockFiles.clear();
```

#### 1.3 Child Process Mock (`src/__mocks__/child_process.ts`)

```typescript
import { vi } from "vitest";

const commandResponses = new Map<string, string | Error>();

export const execSync = vi.fn((command: string) => {
  // Check for matching command pattern
  for (const [pattern, response] of commandResponses) {
    if (command.includes(pattern)) {
      if (response instanceof Error) throw response;
      return Buffer.from(response);
    }
  }
  return Buffer.from("");
});

// Test helpers
export const _setCommandResponse = (pattern: string, response: string | Error) => {
  commandResponses.set(pattern, response);
};
export const _reset = () => commandResponses.clear();
```

### Phase 2: Cookie Extraction Tests

**File:** `src/lib/cookies/index.test.ts`

Expand existing security tests with functional tests.

#### 2.1 SQL Escaping (Existing - Expand)

```typescript
describe("escapeSqlString", () => {
  it.each([
    ["'; DROP TABLE--", "''; DROP TABLE--"],
    ["test\\path", "test\\\\path"],
    ["100%", "100\\%"],
    ["under_score", "under\\_score"],
    ["null\0byte", "nullbyte"],
    ["'test'", "''test''"],
  ])("should escape %s to %s", (input, expected) => {
    expect(escapeSqlString(input)).toBe(expected);
  });
});
```

#### 2.2 Chrome Encryption Key

```typescript
describe("getChromeEncryptionKey", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetKeyCache();
  });

  it("should retrieve key from keychain", () => {
    _setCommandResponse("security find-generic-password", "mock-password\n");

    const key = getChromeEncryptionKey();

    expect(execSync).toHaveBeenCalledWith(
      expect.stringContaining("Chrome Safe Storage")
    );
    expect(key).toBeDefined();
  });

  it("should cache the key after first retrieval", () => {
    _setCommandResponse("security find-generic-password", "mock-password\n");

    getChromeEncryptionKey();
    getChromeEncryptionKey();

    expect(execSync).toHaveBeenCalledTimes(1);
  });

  it("should return null when keychain access denied", () => {
    _setCommandResponse("security find-generic-password",
      new Error("SecKeychainSearchCopyNext: The specified item could not be found")
    );

    const key = getChromeEncryptionKey();
    expect(key).toBeNull();
  });
});
```

#### 2.3 Cookie Decryption

```typescript
describe("decryptChromeValue", () => {
  it("should handle v10 encrypted cookies", () => {
    const mockEncrypted = Buffer.concat([
      Buffer.from("v10"),
      Buffer.alloc(16, 0), // IV
      Buffer.alloc(32, 1), // encrypted data
    ]);

    const result = decryptChromeValue(mockEncrypted, mockKey);
    expect(result).toBeDefined();
  });

  it("should return unencrypted value as-is", () => {
    const plainValue = Buffer.from("plain-cookie-value");
    const result = decryptChromeValue(plainValue, mockKey);
    expect(result).toBe("plain-cookie-value");
  });
});
```

#### 2.4 Browser Cookie Retrieval

```typescript
describe("getChromiumCookie", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    _resetMocks();
  });

  it("should copy database, query, and cleanup", async () => {
    _setMockFile(`${HOME}/Library/Application Support/Google/Chrome/Default/Cookies`, "db");
    _setCommandResponse("sqlite3", "encrypted_value");
    _setCommandResponse("security find-generic-password", "password");

    const result = await getChromiumCookie("chrome", ".example.com", "session");

    expect(copyFile).toHaveBeenCalled();
    expect(unlink).toHaveBeenCalled(); // Cleanup
  });

  it("should return error when database not found", async () => {
    const result = await getChromiumCookie("chrome", ".example.com", "session");
    expect(result.error).toContain("not found");
  });

  it("should handle database locked error", async () => {
    _setMockFile(`${HOME}/Library/Application Support/Google/Chrome/Default/Cookies`, "db");
    _setCommandResponse("sqlite3", new Error("database is locked"));

    const result = await getChromiumCookie("chrome", ".example.com", "session");
    expect(result.error).toContain("locked");
  });
});
```

### Phase 3: Provider Tests

#### 3.1 Claude Provider (`src/lib/providers/claude.test.ts`)

```typescript
import { describe, it, expect, vi, beforeEach } from "vitest";
import { claudeProvider } from "./claude";

vi.mock("fs");
vi.mock("fs/promises");
vi.mock("child_process");
vi.mock("../cookies");

describe("Claude Provider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("fetchRealtimeUsage", () => {
    it("should aggregate tokens from JSONL files", async () => {
      const jsonlContent = [
        '{"type":"assistant","costUSD":0.01,"durationMs":1000}',
        '{"type":"assistant","costUSD":0.02,"durationMs":2000}',
      ].join("\n");

      _setMockDir(`${HOME}/.claude/projects`);
      _setMockFile(`${HOME}/.claude/projects/test/session.jsonl`, jsonlContent);

      const usage = await fetchRealtimeUsage();

      expect(usage.todayTokens).toBeGreaterThan(0);
      expect(usage.todayCost).toBe(0.03);
    });

    it("should handle malformed JSONL lines gracefully", async () => {
      const jsonlContent = [
        '{"type":"assistant","costUSD":0.01}',
        'not-valid-json',
        '{"type":"assistant","costUSD":0.02}',
      ].join("\n");

      _setMockFile(`${HOME}/.claude/projects/test/session.jsonl`, jsonlContent);

      const usage = await fetchRealtimeUsage();
      expect(usage.todayCost).toBe(0.03); // Should skip invalid line
    });
  });

  describe("fetchOAuthUsage", () => {
    it("should fetch usage with valid OAuth token", async () => {
      _setCommandResponse("security find-generic-password",
        JSON.stringify({ access_token: "valid-token" })
      );

      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          five_hour: { remaining: 100, max: 200 },
          seven_day: { remaining: 1000, max: 2000 },
        }),
      }));

      const usage = await fetchOAuthUsage();

      expect(usage.sessionUsed).toBe(100);
      expect(usage.sessionLimit).toBe(200);
    });

    it("should handle expired token", async () => {
      _setCommandResponse("security find-generic-password",
        JSON.stringify({ access_token: "expired-token" })
      );

      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
        ok: false,
        status: 401,
      }));

      const usage = await fetchOAuthUsage();
      expect(usage.tokenExpired).toBe(true);
    });
  });

  describe("fetchUsage (integration)", () => {
    it("should combine OAuth and local usage data", async () => {
      // Setup OAuth mock
      _setCommandResponse("security find-generic-password",
        JSON.stringify({ access_token: "token" })
      );
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          five_hour: { remaining: 50, max: 100 },
          seven_day: { remaining: 500, max: 1000 },
        }),
      }));

      // Setup local stats mock
      _setMockFile(`${HOME}/.claude/stats-cache.json`, JSON.stringify({
        modelUsage: { "claude-3-opus": { inputTokens: 1000, outputTokens: 500 } }
      }));

      const result = await claudeProvider.fetchUsage();

      expect(result.success).toBe(true);
      expect(result.usage?.session).toBeDefined();
      expect(result.usage?.weekly).toBeDefined();
    });

    it("should return connectionError when not authenticated", async () => {
      // No OAuth token, no cookies
      _setCommandResponse("security find-generic-password",
        new Error("not found")
      );
      vi.mocked(getClaudeSessionFromAnyBrowser).mockResolvedValue({ value: null });

      const result = await claudeProvider.fetchUsage();

      expect(result.success).toBe(false);
      expect(result.connectionError?.message).toContain("not installed");
    });
  });
});
```

#### 3.2 OpenAI Provider (`src/lib/providers/openai.test.ts`)

```typescript
describe("OpenAI Provider", () => {
  describe("findRecentCodexFiles", () => {
    it("should find JSONL files from last 24 hours", async () => {
      const recentTime = new Date();
      const oldTime = new Date(Date.now() - 48 * 60 * 60 * 1000);

      vi.mocked(readdir).mockResolvedValue(["recent.jsonl", "old.jsonl"]);
      vi.mocked(stat)
        .mockResolvedValueOnce({ mtime: recentTime })
        .mockResolvedValueOnce({ mtime: oldTime });

      const files = await findRecentCodexFiles();

      expect(files).toHaveLength(1);
      expect(files[0]).toContain("recent.jsonl");
    });
  });

  describe("fetchCodexUsage", () => {
    it("should parse rate limits from JSONL", async () => {
      const jsonl = '{"type":"response","rate_limits":{"requests":{"limit":100,"remaining":50}}}';
      _setMockFile("/path/to/session.jsonl", jsonl);

      const usage = await fetchCodexUsage(["/path/to/session.jsonl"]);

      expect(usage.requestsLimit).toBe(100);
      expect(usage.requestsRemaining).toBe(50);
    });
  });

  describe("fetchChatGPTUsage", () => {
    it("should fetch usage with valid session cookie", async () => {
      vi.mocked(getChatGPTSession).mockResolvedValue({ value: "session-token" });

      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          accounts: {
            default: {
              rate_limits: [
                { type: "gpt-4", remaining: 10, max: 40 },
              ],
            },
          },
        }),
      }));

      const usage = await fetchChatGPTUsage();

      expect(usage.models).toContainEqual(
        expect.objectContaining({ model: "gpt-4", remaining: 10 })
      );
    });
  });
});
```

#### 3.3 Cursor Provider (`src/lib/providers/cursor.test.ts`)

```typescript
describe("Cursor Provider", () => {
  describe("getCursorAccessToken", () => {
    it("should retrieve token from keychain", () => {
      _setCommandResponse("security find-generic-password", "cursor-token-123");

      const token = getCursorAccessToken();

      expect(token).toBe("cursor-token-123");
    });
  });

  describe("fetchCursorUsage", () => {
    it("should prioritize manual token over cookies", async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        cursorSessionToken: "manual-token",
      });

      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          billing: { cycle_start: "2024-01-01", cycle_end: "2024-02-01" },
          stripe_profile: { plan: "pro" },
        }),
      }));

      const usage = await fetchCursorUsage();

      expect(fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          headers: expect.objectContaining({
            Cookie: expect.stringContaining("manual-token"),
          }),
        })
      );
    });
  });
});
```

#### 3.4 Gemini Provider (`src/lib/providers/gemini.test.ts`)

```typescript
describe("Gemini Provider", () => {
  describe("isTokenExpired", () => {
    it("should return false when token is valid", () => {
      const futureExpiry = Date.now() + 3600 * 1000; // 1 hour from now
      expect(isTokenExpired(futureExpiry)).toBe(false);
    });

    it("should return true within 5 minute buffer", () => {
      const soonExpiry = Date.now() + 4 * 60 * 1000; // 4 minutes from now
      expect(isTokenExpired(soonExpiry)).toBe(true);
    });
  });

  describe("refreshAccessToken", () => {
    it("should refresh and save new token", async () => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve({
          access_token: "new-token",
          expires_in: 3600,
        }),
      }));

      const newToken = await refreshAccessToken("refresh-token", "client-id", "client-secret");

      expect(newToken).toBe("new-token");
      expect(writeFile).toHaveBeenCalledWith(
        expect.stringContaining("oauth_creds.json"),
        expect.stringContaining("new-token")
      );
    });
  });

  describe("calculateCost", () => {
    it.each([
      ["gemini-1.5-pro", 1000, 500, 0.00175],
      ["gemini-1.5-flash", 1000, 500, 0.0001125],
      ["gemini-2.0-flash", 1000, 500, 0.0004],
    ])("should calculate cost for %s", (model, input, output, expected) => {
      const cost = calculateCost(model, input, output);
      expect(cost).toBeCloseTo(expected, 5);
    });
  });
});
```

### Phase 4: Notifications Tests

**File:** `src/lib/notifications.test.ts`

```typescript
import { describe, it, expect, vi, beforeEach } from "vitest";
import { showToast } from "@raycast/api";
import {
  checkAndNotify,
  checkMetricAndNotify,
  getProviderStatusIcon,
  getUsageColor,
  formatUsageBar
} from "./notifications";

vi.mock("@raycast/api");
vi.mock("./storage");
vi.mock("./providers");

describe("Notifications", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("checkMetricAndNotify", () => {
    it("should show toast when warning threshold crossed", async () => {
      vi.mocked(hasNotified).mockResolvedValue(false);

      await checkMetricAndNotify("claude", "session", 85, { warning: 80, critical: 95 });

      expect(showToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: expect.stringContaining("Warning"),
        })
      );
      expect(markNotified).toHaveBeenCalledWith("claude", "warning");
    });

    it("should not notify twice for same threshold", async () => {
      vi.mocked(hasNotified).mockResolvedValue(true);

      await checkMetricAndNotify("claude", "session", 85, { warning: 80, critical: 95 });

      expect(showToast).not.toHaveBeenCalled();
    });

    it("should escalate from warning to critical", async () => {
      vi.mocked(hasNotified)
        .mockResolvedValueOnce(true)  // warning already sent
        .mockResolvedValueOnce(false); // critical not sent

      await checkMetricAndNotify("claude", "session", 98, { warning: 80, critical: 95 });

      expect(showToast).toHaveBeenCalledWith(
        expect.objectContaining({
          title: expect.stringContaining("Critical"),
        })
      );
    });
  });

  describe("getProviderStatusIcon", () => {
    it.each([
      [{ session: { percentage: 50 } }, "normal", Icon.CheckCircle],
      [{ session: { percentage: 85 } }, "warning", Icon.Warning],
      [{ session: { percentage: 98 } }, "critical", Icon.XMarkCircle],
    ])("should return correct icon for %p", (usage, status, expectedIcon) => {
      const icon = getProviderStatusIcon(usage, { warning: 80, critical: 95 });
      expect(icon).toBe(expectedIcon);
    });
  });

  describe("formatUsageBar", () => {
    it.each([
      [0, 10, "░░░░░░░░░░"],
      [50, 10, "█████░░░░░"],
      [100, 10, "██████████"],
      [75, 8, "██████░░"],
    ])("should format %d%% with width %d", (percentage, width, expected) => {
      expect(formatUsageBar(percentage, width)).toBe(expected);
    });
  });
});
```

### Phase 5: Storage Tests (Expand)

**File:** `src/lib/storage.test.ts` (additions)

```typescript
describe("Cache Operations", () => {
  describe("getCachedUsage", () => {
    it("should return null when cache miss", async () => {
      const result = await getCachedUsage("claude");
      expect(result).toBeNull();
    });

    it("should return fresh data when within TTL", async () => {
      const cached = {
        data: { session: { percentage: 50 } },
        fetchedAt: new Date().toISOString(),
      };
      await LocalStorage.setItem("model_meter_cache_claude", JSON.stringify(cached));

      const result = await getCachedUsage("claude");
      expect(result?.data.session.percentage).toBe(50);
    });

    it("should return stale data when allowStale=true", async () => {
      const oldDate = new Date(Date.now() - 10 * 60 * 1000); // 10 min ago
      const cached = {
        data: { session: { percentage: 50 } },
        fetchedAt: oldDate.toISOString(),
      };
      await LocalStorage.setItem("model_meter_cache_claude", JSON.stringify(cached));

      const result = await getCachedUsage("claude", true);
      expect(result?.data).toBeDefined();
      expect(result?.isStale).toBe(true);
    });

    it("should restore Date objects from cache", async () => {
      const resetDate = new Date("2024-06-01T00:00:00Z");
      const cached = {
        data: { session: { resetsAt: resetDate.toISOString() } },
        fetchedAt: new Date().toISOString(),
      };
      await LocalStorage.setItem("model_meter_cache_claude", JSON.stringify(cached));

      const result = await getCachedUsage("claude");
      expect(result?.data.session.resetsAt).toBeInstanceOf(Date);
    });
  });

  describe("getCacheTTL", () => {
    it("should use preference value", () => {
      vi.mocked(getPreferenceValues).mockReturnValue({ refreshInterval: "10" });
      expect(getCacheTTL()).toBe(10 * 60 * 1000);
    });

    it("should default to 5 minutes", () => {
      vi.mocked(getPreferenceValues).mockReturnValue({});
      expect(getCacheTTL()).toBe(5 * 60 * 1000);
    });
  });
});
```

### Phase 6: Provider Index Tests

**File:** `src/lib/providers/index.test.ts`

```typescript
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  getProvider,
  getProviderIds,
  getThresholds,
  getAccountsFromPreferences,
  fetchAllUsage,
  getConfiguredProviderIds,
} from "./index";

describe("Provider Index", () => {
  describe("getProvider", () => {
    it.each(["claude", "openai", "cursor", "gemini"])("should return provider for %s", (id) => {
      const provider = getProvider(id);
      expect(provider).toBeDefined();
      expect(provider.id).toBe(id);
    });

    it("should return undefined for unknown provider", () => {
      expect(getProvider("unknown")).toBeUndefined();
    });
  });

  describe("getThresholds", () => {
    it("should use preference values", () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        warningThreshold: "75",
        criticalThreshold: "90",
      });

      const thresholds = getThresholds();

      expect(thresholds.warning).toBe(75);
      expect(thresholds.critical).toBe(90);
    });

    it("should use defaults when preferences invalid", () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        warningThreshold: "invalid",
      });

      const thresholds = getThresholds();

      expect(thresholds.warning).toBe(80);
      expect(thresholds.critical).toBe(95);
    });
  });

  describe("fetchAllUsage", () => {
    it("should fetch from all configured providers in parallel", async () => {
      const mockClaudeResult = { success: true, usage: { session: { percentage: 50 } } };
      const mockOpenAIResult = { success: true, usage: { session: { percentage: 30 } } };

      vi.mocked(claudeProvider.fetchUsage).mockResolvedValue(mockClaudeResult);
      vi.mocked(openaiProvider.fetchUsage).mockResolvedValue(mockOpenAIResult);

      const results = await fetchAllUsage();

      expect(results.claude).toEqual(mockClaudeResult);
      expect(results.openai).toEqual(mockOpenAIResult);
    });

    it("should handle partial failures gracefully", async () => {
      vi.mocked(claudeProvider.fetchUsage).mockResolvedValue({ success: true, usage: {} });
      vi.mocked(openaiProvider.fetchUsage).mockRejectedValue(new Error("Network error"));

      const results = await fetchAllUsage();

      expect(results.claude.success).toBe(true);
      expect(results.openai.success).toBe(false);
    });
  });
});
```

## Acceptance Criteria

### Functional Requirements

- [ ] All existing 34 tests continue to pass
- [ ] Cookie extraction module has 80%+ line coverage
- [ ] All provider modules have 80%+ line coverage
- [ ] Storage module reaches 90%+ line coverage
- [ ] Notifications module has 80%+ line coverage
- [ ] Provider index module has 80%+ line coverage

### Security Requirements

- [ ] SQL injection prevention has 100% coverage with edge cases
- [ ] Cookie decryption error paths are tested
- [ ] Keychain access denial is tested for all providers
- [ ] Temp file cleanup is verified in all code paths
- [ ] OAuth token handling errors are tested

### Quality Gates

- [ ] No test relies on real filesystem or network
- [ ] All async operations properly awaited
- [ ] Mock state reset between tests (no cross-test pollution)
- [ ] Tests run in <30 seconds total
- [ ] Coverage thresholds enforced in CI

## Test File Structure

```
src/
├── __mocks__/
│   ├── @raycast/
│   │   └── api.ts              # ✅ Exists
│   ├── fs.ts                   # NEW
│   ├── fs/
│   │   └── promises.ts         # NEW
│   ├── child_process.ts        # NEW
│   └── readline.ts             # NEW
├── lib/
│   ├── cookies/
│   │   └── index.test.ts       # ✅ Exists - EXPAND
│   ├── providers/
│   │   ├── types.test.ts       # ✅ Exists - Complete
│   │   ├── index.test.ts       # NEW
│   │   ├── claude.test.ts      # NEW
│   │   ├── openai.test.ts      # NEW
│   │   ├── cursor.test.ts      # NEW
│   │   └── gemini.test.ts      # NEW
│   ├── notifications.test.ts   # NEW
│   └── storage.test.ts         # ✅ Exists - EXPAND
```

## Implementation Order

1. **Phase 1**: Create mock infrastructure (fs, child_process, readline) ✅
2. **Phase 2**: Expand cookie tests (functional tests for all browsers)
3. **Phase 3**: Add provider tests (claude → openai → cursor → gemini)
4. **Phase 4**: Add notification tests ✅
5. **Phase 5**: Expand storage tests ✅
6. **Phase 6**: Add provider index tests ✅
7. **Phase 7**: Add coverage thresholds to vitest.config.ts ✅

## Test Fixtures Needed

```
src/__fixtures__/
├── jsonl/
│   ├── claude-session.jsonl      # Sample Claude Code session
│   ├── codex-session.jsonl       # Sample OpenAI Codex session
│   └── malformed.jsonl           # For error handling tests
├── api-responses/
│   ├── claude-oauth-usage.json
│   ├── openai-chatgpt-check.json
│   ├── cursor-usage-summary.json
│   └── gemini-quota.json
└── cookies/
    └── README.md                 # Note: No real cookies, use mocks
```

## Coverage Configuration Update

```typescript
// vitest.config.ts
coverage: {
  provider: "v8",
  reporter: ["text", "html", "lcov"],
  include: ["src/lib/**/*.ts"],
  exclude: ["src/**/*.test.ts", "src/__mocks__/**", "src/__fixtures__/**"],
  thresholds: {
    lines: 80,
    functions: 80,
    branches: 70,
    statements: 80,
  },
},
```

## Success Metrics

| Metric | Current | Target |
|--------|---------|--------|
| Total Tests | 34 | 150+ |
| Line Coverage | 5.19% | 80%+ |
| Function Coverage | 11.34% | 80%+ |
| Branch Coverage | 3.98% | 70%+ |
| Test Runtime | 318ms | <30s |

## References

### Internal Files
- `src/__mocks__/@raycast/api.ts` - Existing Raycast API mock pattern
- `src/lib/cookies/index.test.ts` - Existing security test patterns
- `src/lib/storage.test.ts` - Existing storage test patterns
- `vitest.config.ts` - Current test configuration

### External Documentation
- [Vitest Mocking Guide](https://vitest.dev/guide/mocking)
- [Vitest Coverage Configuration](https://vitest.dev/guide/coverage)
- [Raycast API Reference](https://developers.raycast.com/api-reference)
