# Feature: Clean Slate Installation & Onboarding Flow

## Simplified Plan (Post-Review)

**Reviewed by:** DHH Rails Reviewer, Kieran TypeScript Reviewer, Code Simplicity Reviewer
**Verdict:** Original plan over-engineered. This is the minimal implementation.

### Core Principle

> "Delete 80% of the plan. Ship the 20% that matters. Iterate." — DHH Review

---

## Problem Statement

When users install Model Meter, they see an empty menu with no guidance. Providers fail silently with generic "Not Connected" messages. Users can't tell if they need to:
- Install a CLI tool
- Log into a browser
- Grant Full Disk Access
- Allow Keychain access

## Solution

**Two files modified. Zero new files created.**

1. Add `connectionError` field to `UsageData` with actionable messages
2. Add first-run detection (2 functions in existing file)
3. Fix security issues in cookie extraction

---

## Implementation

### Phase 1: Security Fixes

**File: `src/lib/cookies/index.ts`**

Fix SQL injection vulnerability:

```typescript
// Add this helper function
function escapeSqlString(str: string): string {
  return str
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "''")
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_')
    .replace(/\0/g, '');
}

// BEFORE (vulnerable):
const sqlQuery = `SELECT hex(encrypted_value) FROM cookies WHERE host_key LIKE '%${query.domain}%' AND name = '${query.name}' LIMIT 1;`;

// AFTER (safe):
const safeDomain = escapeSqlString(query.domain);
const safeName = escapeSqlString(query.name);
const sqlQuery = `SELECT hex(encrypted_value) FROM cookies WHERE host_key LIKE '%${safeDomain}%' ESCAPE '\\' AND name = '${safeName}' LIMIT 1;`;
```

Fix temp file collision:

```typescript
// BEFORE:
const tempPath = `/tmp/model-meter-cookies-${Date.now()}.db`;

// AFTER:
import { randomUUID } from "crypto";
const tempPath = `/tmp/model-meter-cookies-${randomUUID()}.db`;
```

### Phase 2: Add Connection Error Type

**File: `src/lib/providers/types.ts`**

Add a simple error object to the existing `UsageData` interface:

```typescript
export interface ConnectionError {
  message: string;        // Human-readable: "Full Disk Access required for Safari"
  actionLabel?: string;   // "Open Privacy Settings"
  actionUrl?: string;     // "x-apple.systempreferences:..."
}

export interface UsageData {
  // ... existing fields ...
  connectionError?: ConnectionError;
}
```

**Why not discriminated unions?**
- The UI just needs a message and optional action
- String errors are sufficient for logging
- We can add type narrowing later if actually needed

### Phase 3: First-Run Detection

**File: `src/lib/storage.ts`** (add to existing file)

```typescript
const FIRST_RUN_KEY = "model_meter_initialized";

export async function isFirstRun(): Promise<boolean> {
  return !(await LocalStorage.getItem(FIRST_RUN_KEY));
}

export async function markInitialized(): Promise<void> {
  await LocalStorage.setItem(FIRST_RUN_KEY, "done");
}
```

### Phase 4: Update Main Menu

**File: `src/index.tsx`**

Add first-run welcome screen:

```typescript
import { isFirstRun, markInitialized } from "./lib/storage";

export default function Command() {
  const [firstRun, setFirstRun] = useState<boolean | null>(null);

  useEffect(() => {
    isFirstRun().then(setFirstRun);
  }, []);

  // Show welcome on first run
  if (firstRun) {
    return (
      <MenuBarExtra icon={menuBarIcon} title={menuBarTitle}>
        <MenuBarExtra.Section>
          <MenuBarExtra.Item
            title="Welcome to Model Meter!"
            subtitle="Track your AI usage"
          />
          <MenuBarExtra.Item
            title="Get Started"
            onAction={async () => {
              await markInitialized();
              setFirstRun(false);
            }}
          />
        </MenuBarExtra.Section>
        <MenuBarExtra.Section>
          <MenuBarExtra.Item
            title="Settings"
            icon={Icon.Gear}
            shortcut={{ modifiers: ["cmd"], key: "," }}
            onAction={openExtensionPreferences}
          />
        </MenuBarExtra.Section>
      </MenuBarExtra>
    );
  }

  // ... rest of existing implementation
}
```

### Phase 5: Better Error Messages in Providers

**File: `src/lib/providers/claude.ts`** (and other providers)

Return actionable errors instead of generic failures:

```typescript
// When Safari FDA is needed:
return {
  providerId: "claude",
  success: false,
  connectionError: {
    message: "Full Disk Access required for Safari",
    actionLabel: "Open Privacy Settings",
    actionUrl: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles"
  }
};

// When keychain access denied:
return {
  providerId: "claude",
  success: false,
  connectionError: {
    message: "Keychain access denied",
    actionLabel: "Allow in Keychain Access",
  }
};

// When CLI not installed:
return {
  providerId: "claude",
  success: false,
  connectionError: {
    message: "Claude CLI not installed",
    actionLabel: "Install Claude Code",
    actionUrl: "https://claude.ai/download"
  }
};

// When not logged in:
return {
  providerId: "claude",
  success: false,
  connectionError: {
    message: "Not logged in to Claude",
    actionLabel: "Open Claude",
    actionUrl: "https://claude.ai"
  }
};
```

### Phase 6: Display Errors in Menu

**File: `src/index.tsx`**

Update the "Add Provider" submenu to show error details:

```typescript
<MenuBarExtra.Submenu title="Add Provider" icon={Icon.Plus}>
  {getProviderIds().map((id) => {
    const provider = getProviderById(id);
    const usage = usageData.accounts[id];
    const error = usage?.connectionError;

    return (
      <MenuBarExtra.Item
        key={id}
        title={provider.name}
        subtitle={error?.message || (usage?.success ? "Connected" : "Not connected")}
        icon={usage?.success ? Icon.CheckCircle : Icon.XMarkCircle}
        onAction={() => {
          if (error?.actionUrl) {
            open(error.actionUrl);
          } else {
            // Existing behavior
          }
        }}
      />
    );
  })}
</MenuBarExtra.Submenu>
```

---

## What We're NOT Building

| Feature | Why Not |
|---------|---------|
| `setup.tsx` command | Enhance main menu first. Add later if users request it. |
| Mutex class | Just call keychain sequentially. OS handles concurrent prompts. |
| `src/lib/utils/async.ts` | Inline the cancellation pattern where needed. |
| `src/lib/permissions.ts` | Check permissions inline in providers. |
| `src/lib/onboarding.ts` | Two functions can live in storage.ts. |
| Discriminated unions | Simple error object is sufficient. |
| Encryption key TTL | Menu bar app doesn't need this complexity. |
| `CookieError` type with 5 variants | String errors work fine. |

---

## Files Changed

| File | Change |
|------|--------|
| `src/lib/cookies/index.ts` | SQL injection fix, randomUUID for temp files |
| `src/lib/providers/types.ts` | Add `ConnectionError` interface |
| `src/lib/storage.ts` | Add `isFirstRun()`, `markInitialized()` |
| `src/index.tsx` | First-run welcome, better error display |
| `src/lib/providers/claude.ts` | Return actionable errors |
| `src/lib/providers/openai.ts` | Return actionable errors |
| `src/lib/providers/cursor.ts` | Return actionable errors |
| `src/lib/providers/gemini.ts` | Return actionable errors |

**Total: 8 files modified, 0 files created**

---

## Acceptance Criteria

- [ ] First-run users see "Welcome to Model Meter!" with "Get Started" action
- [ ] Each provider returns specific error messages (not generic "not connected")
- [ ] Error messages include actionable hints (URLs to settings, login pages)
- [ ] SQL injection vulnerability is fixed
- [ ] Temp file collision risk is fixed
- [ ] TypeScript compiles with no errors
- [ ] All existing provider connections continue to work

---

## Implementation Order

1. **Phase 1**: Security fixes in `cookies/index.ts`
2. **Phase 2**: Add `ConnectionError` to `types.ts`
3. **Phase 3**: Add first-run functions to `storage.ts`
4. **Phase 4**: Update `index.tsx` with welcome screen
5. **Phase 5**: Update each provider to return actionable errors
6. **Phase 6**: Update menu to display errors with actions

---

## Future Iterations (If Needed)

Only add these if users explicitly request them:

1. **Dedicated setup command** - If users want a full-screen view of provider status
2. **Discriminated unions** - If we need compile-time exhaustiveness checks
3. **Permission pre-flight** - If keychain prompts confuse users
4. **Retry mechanism** - If users want explicit "Retry" buttons per provider
