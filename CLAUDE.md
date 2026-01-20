# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Build & Test Commands

```bash
npm run dev          # Start Raycast development server
npm run build        # Build for production
npm test             # Run all tests
npm run test:watch   # Run tests in watch mode
npm run test:coverage # Run tests with coverage
npm run lint         # Lint code
npm run fix-lint     # Auto-fix lint issues
```

## Architecture

Model Meter is a Raycast menu bar extension that tracks AI usage across multiple providers.

### Core Components

**Entry Point** (`src/index.tsx`)
- Single menu bar command that displays usage metrics
- Manages refresh intervals and cached state
- Renders provider sections with usage data

**Provider System** (`src/lib/providers/`)
- Each provider (Claude, OpenAI, Cursor, Gemini) has its own module
- All implement the `Provider` interface with `fetchUsage(account) => UsageData`
- `index.ts` is the registry that orchestrates fetching across all providers
- Providers use multi-tier authentication (OAuth tokens → browser cookies → local files)

**Cookie Reading** (`src/lib/cookies/`)
- Reads session cookies from Chrome, Safari, Arc, and Dia browsers
- Chrome/Arc: Uses `security` command + AES decryption for encrypted cookies
- Safari: Uses `binary-cookies` package for Safari's binary format

**Storage** (`src/lib/storage.ts`)
- Caches usage data to reduce API calls
- Handles first-run detection and initialization

**Notifications** (`src/lib/notifications.ts`)
- Sends alerts when usage exceeds warning/critical thresholds

### Type System

Core types in `src/lib/providers/types.ts`:
- `ProviderId`: `"claude" | "openai" | "cursor" | "gemini"`
- `UsageData`: Normalized usage response from any provider
- `UsageMetric`: Percentage-based usage with optional limits and reset times
- `Provider`: Interface all providers implement

### Authentication Patterns

Each provider has different auth strategies:
- **Claude**: Keychain OAuth → browser cookies → local files (`~/.claude/`)
- **OpenAI**: Codex CLI JSONL files → ChatGPT cookies
- **Cursor**: Manual token → browser cookies → keychain
- **Gemini**: OAuth credentials → token refresh → AI Studio cookies

### Testing

Tests use Vitest with mocks in `src/__mocks__/`:
- Mock `fetch` with `vi.stubGlobal('fetch', vi.fn())`
- Mock file system operations via `src/__mocks__/fs.ts` and `src/__mocks__/fs/promises.ts`
- Mock `child_process.execSync` for keychain/security commands
- Mock cookies module with `vi.mock('../cookies')`
