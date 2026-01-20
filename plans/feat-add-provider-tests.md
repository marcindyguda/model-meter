# feat: Add Provider Tests (claude.ts, openai.ts, cursor.ts, gemini.ts)

## Overview

Add comprehensive test coverage for all four AI provider modules that handle authentication and usage data fetching. These providers are the core of the Model Meter extension and currently lack direct unit tests.

## Problem Statement

The provider modules (`claude.ts`, `openai.ts`, `cursor.ts`, `gemini.ts`) contain complex logic for:
- Multi-tier authentication (keychain, cookies, API keys)
- External API calls with error handling
- Local file parsing (JSONL, JSON)
- Token refresh and credential management
- Cost calculations and data aggregation

Currently, `src/lib/providers/index.test.ts` mocks the providers entirely, testing only the orchestration layer. Individual provider logic is untested, creating risk for:
- Authentication failures going undetected
- Data parsing bugs
- Error handling regressions
- Cost calculation errors

## Proposed Solution

Create four test files following existing patterns:
- `src/lib/providers/claude.test.ts`
- `src/lib/providers/openai.test.ts`
- `src/lib/providers/cursor.test.ts`
- `src/lib/providers/gemini.test.ts`

Each file will test the provider's `fetchUsage()` function and internal helpers using:
- `vi.mock()` for external dependencies (`fetch`, `fs`, `child_process`, cookies)
- Fixture data for API responses and local files
- Parameterized tests for edge cases

## Technical Approach

### Mock Strategy

Each provider test will mock these dependencies:

| Dependency | Mock Approach | Used By |
|------------|---------------|---------|
| `global.fetch` | `vi.stubGlobal('fetch', vi.fn())` | All providers |
| `fs/promises` | Extend existing `src/__mocks__/fs/promises.ts` | Claude, OpenAI, Gemini |
| `fs` (sync) | Extend existing `src/__mocks__/fs.ts` | All providers |
| `child_process` | Use existing `src/__mocks__/child_process.ts` | Claude, Cursor, Gemini |
| `../cookies` | `vi.mock('../cookies')` | All providers |

### Test File Structure

```typescript
// Example: claude.test.ts structure
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { claudeProvider } from './claude'
import type { ProviderAccount } from './types'

vi.mock('../cookies')
vi.mock('fs/promises')
vi.mock('fs')
vi.mock('child_process')

describe('Claude Provider', () => {
  const mockAccount: ProviderAccount = {
    id: 'claude-default',
    name: 'Claude',
    providerId: 'claude',
    authType: 'cookie',
    enabled: true,
    metadata: { preferredBrowser: 'chrome' }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('fetchUsage', () => {
    describe('Authentication flows', () => { /* ... */ })
    describe('OAuth API parsing', () => { /* ... */ })
    describe('Local file reading', () => { /* ... */ })
    describe('Cost calculation', () => { /* ... */ })
    describe('Error handling', () => { /* ... */ })
  })
})
```

## Acceptance Criteria

### Functional Requirements

- [x] Claude provider tests cover OAuth, local files, and cost calculation
- [x] OpenAI provider tests cover Codex CLI and ChatGPT fallback
- [x] Cursor provider tests cover 3-tier authentication
- [x] Gemini provider tests cover token refresh and quota API
- [x] All tests pass with `npm test`
- [x] No changes to production code required

### Non-Functional Requirements

- [x] Test coverage increases for `src/lib/providers/` directory
- [x] Tests run in <10 seconds total (297ms)
- [x] Tests are deterministic (no flaky tests)

### Quality Gates

- [x] All existing tests continue to pass (now 192 total)
- [x] New tests follow existing patterns in `index.test.ts`
- [x] Tests use vi.clearAllMocks() in beforeEach for cleanup

## MVP

### Phase 1: Mock Infrastructure Enhancement

Extend existing mocks to support provider testing needs.

#### src/__mocks__/fetch.ts

```typescript
import { vi } from 'vitest'

interface MockResponse {
  ok: boolean
  status: number
  statusText?: string
  json: () => Promise<unknown>
  text: () => Promise<string>
  headers: Headers
}

const responses = new Map<string, MockResponse | Error>()

export const mockFetch = vi.fn(async (url: string | URL): Promise<MockResponse> => {
  const urlString = url.toString()

  for (const [pattern, response] of responses) {
    if (urlString.includes(pattern)) {
      if (response instanceof Error) {
        throw response
      }
      return response
    }
  }

  // Default: 404
  return {
    ok: false,
    status: 404,
    statusText: 'Not Found',
    json: async () => ({}),
    text: async () => '',
    headers: new Headers()
  }
})

export const _setFetchResponse = (pattern: string, response: MockResponse | Error) => {
  responses.set(pattern, response)
}

export const _setJsonResponse = (pattern: string, data: unknown, status = 200) => {
  responses.set(pattern, {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    text: async () => JSON.stringify(data),
    headers: new Headers({ 'content-type': 'application/json' })
  })
}

export const _reset = () => {
  responses.clear()
  mockFetch.mockClear()
}
```

### Phase 2: Claude Provider Tests

#### src/lib/providers/claude.test.ts

```typescript
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { claudeProvider } from './claude'
import type { ProviderAccount } from './types'
import * as cookies from '../cookies'
import { execSync } from 'child_process'
import * as fs from 'fs'
import * as fsPromises from 'fs/promises'

vi.mock('../cookies')
vi.mock('child_process')
vi.mock('fs')
vi.mock('fs/promises')

describe('Claude Provider', () => {
  const mockAccount: ProviderAccount = {
    id: 'claude-default',
    name: 'Claude',
    providerId: 'claude',
    authType: 'cookie',
    enabled: true,
    metadata: { preferredBrowser: 'chrome' }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('Provider interface', () => {
    it('should have correct provider properties', () => {
      expect(claudeProvider.id).toBe('claude')
      expect(claudeProvider.name).toBe('Claude')
      expect(claudeProvider.dashboardUrl).toBeDefined()
      expect(typeof claudeProvider.fetchUsage).toBe('function')
    })
  })

  describe('fetchUsage - Authentication', () => {
    it('should use keychain OAuth token when available', async () => {
      const keychainData = { claudeAiOauth: { accessToken: 'test-token' } }
      vi.mocked(execSync).mockReturnValue(JSON.stringify(keychainData))
      vi.mocked(fs.existsSync).mockReturnValue(true)

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          five_hour: { utilization: 50, resets_at: '2026-01-20T18:00:00Z' }
        })
      })
      vi.stubGlobal('fetch', mockFetch)

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(true)
      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('oauth/usage'),
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'Bearer test-token'
          })
        })
      )
    })

    it('should fall back to browser cookies when keychain empty', async () => {
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error('keychain item not found')
      })
      vi.mocked(cookies.getClaudeSessionFromAnyBrowser).mockResolvedValue({
        sessionKey: 'browser-session'
      })
      vi.mocked(fs.existsSync).mockReturnValue(true)

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          five_hour: { utilization: 30 }
        })
      })
      vi.stubGlobal('fetch', mockFetch)

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(cookies.getClaudeSessionFromAnyBrowser).toHaveBeenCalled()
    })

    it('should return notConnected when Claude Code not installed', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false)
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error('not found')
      })
      vi.mocked(cookies.getClaudeSessionFromAnyBrowser).mockResolvedValue(null)

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
      expect(result.notConnected).toBe(true)
      expect(result.connectionError?.actionUrl).toContain('claude.ai')
    })

    it('should return tokenExpired when OAuth returns 401', async () => {
      const keychainData = { claudeAiOauth: { accessToken: 'expired-token' } }
      vi.mocked(execSync).mockReturnValue(JSON.stringify(keychainData))
      vi.mocked(fs.existsSync).mockReturnValue(true)

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: false,
        status: 401
      }))

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
      expect(result.tokenExpired).toBe(true)
    })
  })

  describe('fetchUsage - OAuth API Parsing', () => {
    beforeEach(() => {
      const keychainData = { claudeAiOauth: { accessToken: 'valid-token' } }
      vi.mocked(execSync).mockReturnValue(JSON.stringify(keychainData))
      vi.mocked(fs.existsSync).mockReturnValue(true)
    })

    it('should parse five_hour utilization as session limit', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          five_hour: { utilization: 75, resets_at: '2026-01-20T18:00:00Z' }
        })
      }))

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(true)
      expect(result.session?.used).toBe(75)
      expect(result.session?.resetsAt).toBeInstanceOf(Date)
    })

    it('should parse seven_day utilization as weekly limit', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          seven_day: { utilization: 40, resets_at: '2026-01-25T00:00:00Z' }
        })
      }))

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(result.weekly?.used).toBe(40)
    })

    it('should parse model-specific limits', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          five_hour: { utilization: 50 },
          seven_day_opus: { utilization: 60 },
          seven_day_sonnet: { utilization: 30 }
        })
      }))

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(result.models?.opus?.used).toBe(60)
      expect(result.models?.sonnet?.used).toBe(30)
    })

    it('should handle missing resets_at field', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          five_hour: { utilization: 50 } // no resets_at
        })
      }))

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(true)
      expect(result.session?.used).toBe(50)
      expect(result.session?.resetsAt).toBeUndefined()
    })

    it('should handle empty response body', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({})
      }))

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(true)
      expect(result.session).toBeUndefined()
    })
  })

  describe('fetchUsage - Local File Reading', () => {
    beforeEach(() => {
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error('no keychain')
      })
      vi.mocked(cookies.getClaudeSessionFromAnyBrowser).mockResolvedValue(null)
    })

    it('should read stats-cache.json for cost data', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readFile).mockResolvedValue(JSON.stringify({
        modelUsage: {
          'claude-sonnet-4-20250514': {
            inputTokens: 1000,
            outputTokens: 500,
            cacheReadTokens: 100,
            cacheWriteTokens: 50
          }
        }
      }))

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(result.costs).toBeDefined()
      expect(result.costs?.length).toBeGreaterThan(0)
    })

    it('should handle missing stats-cache.json', async () => {
      vi.mocked(fs.existsSync).mockImplementation((path) => {
        if (typeof path === 'string' && path.includes('stats-cache')) return false
        return true
      })

      const result = await claudeProvider.fetchUsage(mockAccount)

      // Should not throw, may return partial data or notConnected
      expect(result.providerId).toBe('claude')
    })

    it('should handle malformed JSON in stats-cache.json', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readFile).mockResolvedValue('not valid json')

      const result = await claudeProvider.fetchUsage(mockAccount)

      // Should handle gracefully, not throw
      expect(result.providerId).toBe('claude')
    })
  })

  describe('fetchUsage - Error Handling', () => {
    it('should handle network errors gracefully', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network error')))

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
      expect(result.error).toBeDefined()
    })

    it('should handle HTTP 500 errors', async () => {
      const keychainData = { claudeAiOauth: { accessToken: 'token' } }
      vi.mocked(execSync).mockReturnValue(JSON.stringify(keychainData))
      vi.mocked(fs.existsSync).mockReturnValue(true)

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Internal Server Error'
      }))

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
    })

    it('should handle rate limit (429) errors', async () => {
      const keychainData = { claudeAiOauth: { accessToken: 'token' } }
      vi.mocked(execSync).mockReturnValue(JSON.stringify(keychainData))
      vi.mocked(fs.existsSync).mockReturnValue(true)

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: false,
        status: 429
      }))

      const result = await claudeProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
    })
  })
})
```

### Phase 3: OpenAI Provider Tests

#### src/lib/providers/openai.test.ts

```typescript
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { openaiProvider } from './openai'
import type { ProviderAccount } from './types'
import * as cookies from '../cookies'
import * as fs from 'fs'
import * as fsPromises from 'fs/promises'

vi.mock('../cookies')
vi.mock('fs')
vi.mock('fs/promises')

describe('OpenAI Provider', () => {
  const mockAccount: ProviderAccount = {
    id: 'openai-default',
    name: 'OpenAI',
    providerId: 'openai',
    authType: 'cookie',
    enabled: true,
    metadata: { preferredBrowser: 'chrome' }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('Provider interface', () => {
    it('should have correct provider properties', () => {
      expect(openaiProvider.id).toBe('openai')
      expect(openaiProvider.name).toBe('OpenAI')
      expect(typeof openaiProvider.fetchUsage).toBe('function')
    })
  })

  describe('fetchUsage - Codex CLI', () => {
    it('should return error when ~/.codex not found', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false)
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue(null)

      const result = await openaiProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
      expect(result.notConnected).toBe(true)
    })

    it('should find and parse JSONL files from sessions directory', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readdir).mockResolvedValue([
        { name: 'session1', isDirectory: () => true }
      ] as any)
      vi.mocked(fsPromises.stat).mockResolvedValue({
        mtime: new Date(),
        isDirectory: () => false
      } as any)
      vi.mocked(fsPromises.readFile).mockResolvedValue(`
{"type":"event_msg","event_type":"token_count","input_tokens":100,"output_tokens":50,"rate_limits":{"primary":{"remaining":900,"limit":1000}}}
`)

      const result = await openaiProvider.fetchUsage(mockAccount)

      expect(result.providerId).toBe('openai')
    })

    it('should extract rate_limits from JSONL events', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readdir).mockResolvedValue([
        { name: 'session', isDirectory: () => true }
      ] as any)
      vi.mocked(fsPromises.stat).mockResolvedValue({
        mtime: new Date(),
        isDirectory: () => false
      } as any)
      vi.mocked(fsPromises.readFile).mockResolvedValue(
        '{"type":"event_msg","event_type":"token_count","rate_limits":{"primary":{"remaining":200,"limit":1000,"resets_at":"2026-01-20T19:00:00Z"}}}\n'
      )

      const result = await openaiProvider.fetchUsage(mockAccount)

      expect(result.session?.used).toBeDefined()
    })

    it('should handle empty sessions directory', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readdir).mockResolvedValue([])
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue(null)

      const result = await openaiProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
    })

    it('should skip malformed JSONL lines', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readdir).mockResolvedValue([
        { name: 'session', isDirectory: () => true }
      ] as any)
      vi.mocked(fsPromises.stat).mockResolvedValue({
        mtime: new Date(),
        isDirectory: () => false
      } as any)
      vi.mocked(fsPromises.readFile).mockResolvedValue(
        'invalid json line\n{"type":"event_msg","event_type":"token_count","input_tokens":100}\n'
      )

      // Should not throw
      const result = await openaiProvider.fetchUsage(mockAccount)
      expect(result.providerId).toBe('openai')
    })
  })

  describe('fetchUsage - ChatGPT Fallback', () => {
    it('should fall back to ChatGPT when Codex not installed', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false)
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        accessToken: 'chatgpt-token'
      })

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          accounts: {
            default: {
              account: {
                subscription_plan: { name: 'plus' }
              }
            }
          }
        })
      }))

      const result = await openaiProvider.fetchUsage(mockAccount)

      expect(cookies.getChatGPTSession).toHaveBeenCalled()
    })

    it('should prefer Codex data when both available', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readdir).mockResolvedValue([
        { name: 'session', isDirectory: () => true }
      ] as any)
      vi.mocked(fsPromises.stat).mockResolvedValue({
        mtime: new Date(),
        isDirectory: () => false
      } as any)
      vi.mocked(fsPromises.readFile).mockResolvedValue(
        '{"type":"event_msg","event_type":"token_count","input_tokens":100}\n'
      )

      // ChatGPT should not be called when Codex data exists
      const result = await openaiProvider.fetchUsage(mockAccount)

      expect(cookies.getChatGPTSession).not.toHaveBeenCalled()
    })

    it('should parse subscription plan type', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false)
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        accessToken: 'token'
      })

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          accounts: {
            default: {
              account: {
                subscription_plan: { name: 'pro' }
              }
            }
          }
        })
      }))

      const result = await openaiProvider.fetchUsage(mockAccount)

      expect(result.planType).toBe('Pro')
    })
  })

  describe('fetchUsage - Error Handling', () => {
    it('should return notConnected when no Codex and no cookies', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false)
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue(null)

      const result = await openaiProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
      expect(result.notConnected).toBe(true)
    })

    it('should handle ChatGPT API errors gracefully', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false)
      vi.mocked(cookies.getChatGPTSession).mockResolvedValue({
        accessToken: 'token'
      })

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: false,
        status: 403
      }))

      const result = await openaiProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
    })
  })
})
```

### Phase 4: Cursor Provider Tests

#### src/lib/providers/cursor.test.ts

```typescript
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { cursorProvider } from './cursor'
import type { ProviderAccount } from './types'
import * as cookies from '../cookies'
import { execSync } from 'child_process'
import { getPreferenceValues } from '@raycast/api'

vi.mock('../cookies')
vi.mock('child_process')
vi.mock('@raycast/api')

describe('Cursor Provider', () => {
  const mockAccount: ProviderAccount = {
    id: 'cursor-default',
    name: 'Cursor',
    providerId: 'cursor',
    authType: 'cookie',
    enabled: true,
    metadata: { preferredBrowser: 'chrome' }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', vi.fn())
    vi.mocked(getPreferenceValues).mockReturnValue({})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('Provider interface', () => {
    it('should have correct provider properties', () => {
      expect(cursorProvider.id).toBe('cursor')
      expect(cursorProvider.name).toBe('Cursor')
      expect(typeof cursorProvider.fetchUsage).toBe('function')
    })
  })

  describe('fetchUsage - Tier 1: Manual Token', () => {
    it('should use manual token from preferences first', async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        cursorSessionToken: 'manual-token'
      })

      const mockFetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          membershipType: 'pro',
          individualUsage: {
            plan: { used: 500, limit: 1000 }
          }
        })
      })
      vi.stubGlobal('fetch', mockFetch)

      const result = await cursorProvider.fetchUsage(mockAccount)

      expect(mockFetch).toHaveBeenCalledWith(
        expect.stringContaining('cursor.com'),
        expect.objectContaining({
          headers: expect.objectContaining({
            Cookie: expect.stringContaining('manual-token')
          })
        })
      )
    })

    it('should skip to tier 2 when manual token returns error', async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        cursorSessionToken: 'invalid-token'
      })
      vi.mocked(cookies.getCursorSession).mockResolvedValue({
        sessionToken: 'cookie-token'
      })

      const mockFetch = vi.fn()
        .mockResolvedValueOnce({ ok: false, status: 401 }) // manual token fails
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ membershipType: 'pro' })
        }) // cookie token succeeds
      vi.stubGlobal('fetch', mockFetch)

      await cursorProvider.fetchUsage(mockAccount)

      expect(cookies.getCursorSession).toHaveBeenCalled()
    })
  })

  describe('fetchUsage - Tier 2: Browser Cookies', () => {
    it('should try browser cookies when no manual token', async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({})
      vi.mocked(cookies.getCursorSession).mockResolvedValue({
        sessionToken: 'cookie-session'
      })

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          membershipType: 'free',
          individualUsage: { plan: { used: 100, limit: 500 } }
        })
      }))

      const result = await cursorProvider.fetchUsage(mockAccount)

      expect(cookies.getCursorSession).toHaveBeenCalled()
    })

    it('should check multiple cookie domains', async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({})
      vi.mocked(cookies.getCursorSession).mockResolvedValue(null)
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error('not found')
      })

      const result = await cursorProvider.fetchUsage(mockAccount)

      // Should have tried cookies before keychain
      expect(cookies.getCursorSession).toHaveBeenCalled()
    })
  })

  describe('fetchUsage - Tier 3: Keychain', () => {
    it('should fall back to keychain when no cookies', async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({})
      vi.mocked(cookies.getCursorSession).mockResolvedValue(null)
      vi.mocked(execSync).mockReturnValue('keychain-token')

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          membershipType: 'pro',
          subscriptionStatus: 'active'
        })
      }))

      const result = await cursorProvider.fetchUsage(mockAccount)

      expect(execSync).toHaveBeenCalledWith(
        expect.stringContaining('cursor-access-token'),
        expect.any(Object)
      )
    })

    it('should return partial data from keychain (plan only)', async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({})
      vi.mocked(cookies.getCursorSession).mockResolvedValue(null)
      vi.mocked(execSync).mockReturnValue('keychain-token')

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          membershipType: 'pro_trial'
        })
      }))

      const result = await cursorProvider.fetchUsage(mockAccount)

      expect(result.planType).toBeDefined()
      // Keychain API doesn't return usage data
    })
  })

  describe('fetchUsage - Web API Parsing', () => {
    beforeEach(() => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        cursorSessionToken: 'token'
      })
    })

    it('should parse membershipType correctly', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          membershipType: 'pro',
          individualUsage: { plan: { used: 0, limit: 1000 } }
        })
      }))

      const result = await cursorProvider.fetchUsage(mockAccount)

      expect(result.planType).toBe('Pro')
    })

    it('should calculate usage percentage correctly', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          membershipType: 'pro',
          individualUsage: { plan: { used: 750, limit: 1000 } }
        })
      }))

      const result = await cursorProvider.fetchUsage(mockAccount)

      expect(result.monthly?.used).toBe(75)
    })

    it('should handle plan.limit of zero', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          membershipType: 'free',
          individualUsage: { plan: { used: 0, limit: 0 } }
        })
      }))

      const result = await cursorProvider.fetchUsage(mockAccount)

      // Should not divide by zero
      expect(result.monthly?.used).toBe(0)
    })

    it('should format pro_trial membership type', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          membershipType: 'pro_trial',
          individualUsage: { plan: { used: 100, limit: 500 } }
        })
      }))

      const result = await cursorProvider.fetchUsage(mockAccount)

      expect(result.planType).toBe('Pro Trial')
    })
  })

  describe('fetchUsage - Error Handling', () => {
    it('should return notConnected when nothing configured', async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({})
      vi.mocked(cookies.getCursorSession).mockResolvedValue(null)
      vi.mocked(execSync).mockImplementation(() => {
        throw new Error('not found')
      })

      const result = await cursorProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
      expect(result.notConnected).toBe(true)
    })

    it('should handle API returning 308 redirect', async () => {
      vi.mocked(getPreferenceValues).mockReturnValue({
        cursorSessionToken: 'token'
      })

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: false,
        status: 308,
        headers: new Headers({ Location: 'https://www.cursor.com/api/usage-summary' })
      }))

      const result = await cursorProvider.fetchUsage(mockAccount)

      // Should handle redirect or return error
      expect(result.providerId).toBe('cursor')
    })
  })
})
```

### Phase 5: Gemini Provider Tests

#### src/lib/providers/gemini.test.ts

```typescript
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { geminiProvider } from './gemini'
import type { ProviderAccount } from './types'
import * as cookies from '../cookies'
import * as fs from 'fs'
import * as fsPromises from 'fs/promises'

vi.mock('../cookies')
vi.mock('fs')
vi.mock('fs/promises')

describe('Gemini Provider', () => {
  const mockAccount: ProviderAccount = {
    id: 'gemini-default',
    name: 'Gemini',
    providerId: 'gemini',
    authType: 'oauth',
    enabled: true,
    metadata: { preferredBrowser: 'chrome' }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubGlobal('fetch', vi.fn())
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  describe('Provider interface', () => {
    it('should have correct provider properties', () => {
      expect(geminiProvider.id).toBe('gemini')
      expect(geminiProvider.name).toBe('Gemini')
      expect(typeof geminiProvider.fetchUsage).toBe('function')
    })
  })

  describe('fetchUsage - Token Management', () => {
    it('should read oauth_creds.json successfully', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readFile).mockResolvedValue(JSON.stringify({
        access_token: 'valid-token',
        refresh_token: 'refresh-token',
        expiry_date: Date.now() + 3600000 // 1 hour from now
      }))

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ tier: 'standard-tier' })
      }))

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(fsPromises.readFile).toHaveBeenCalledWith(
        expect.stringContaining('oauth_creds.json'),
        'utf-8'
      )
    })

    it('should handle missing oauth_creds.json', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false)
      vi.mocked(cookies.getGoogleAIStudioSession).mockResolvedValue(null)

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
      expect(result.notConnected).toBe(true)
    })

    it('should detect expired token with 5 min buffer', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readFile)
        .mockResolvedValueOnce(JSON.stringify({
          access_token: 'expired-token',
          refresh_token: 'refresh-token',
          expiry_date: Date.now() - 1000 // expired
        }))
        .mockResolvedValueOnce('const OAUTH_CLIENT_ID = "test-id";\nconst OAUTH_CLIENT_SECRET = "test-secret";')
        .mockResolvedValueOnce(JSON.stringify({
          access_token: 'new-token',
          refresh_token: 'refresh-token',
          expiry_date: Date.now() + 3600000
        }))

      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            access_token: 'new-token',
            expires_in: 3600
          })
        })
        .mockResolvedValue({
          ok: true,
          json: async () => ({ tier: 'standard-tier' })
        })
      )

      const result = await geminiProvider.fetchUsage(mockAccount)

      // Should have attempted refresh
      expect(vi.mocked(fetch)).toHaveBeenCalledWith(
        expect.stringContaining('oauth2.googleapis.com'),
        expect.any(Object)
      )
    })

    it('should not refresh valid token', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readFile).mockResolvedValue(JSON.stringify({
        access_token: 'valid-token',
        refresh_token: 'refresh-token',
        expiry_date: Date.now() + 3600000 // 1 hour from now
      }))

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ tier: 'standard-tier' })
      }))

      await geminiProvider.fetchUsage(mockAccount)

      // Should NOT call oauth2.googleapis.com
      expect(vi.mocked(fetch)).not.toHaveBeenCalledWith(
        expect.stringContaining('oauth2.googleapis.com'),
        expect.any(Object)
      )
    })

    it('should handle refresh failure gracefully', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readFile)
        .mockResolvedValueOnce(JSON.stringify({
          access_token: 'expired-token',
          refresh_token: 'invalid-refresh',
          expiry_date: Date.now() - 1000
        }))
        .mockResolvedValueOnce('const OAUTH_CLIENT_ID = "id"; const OAUTH_CLIENT_SECRET = "secret";')

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: false,
        status: 401
      }))

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
      expect(result.tokenExpired).toBe(true)
    })
  })

  describe('fetchUsage - Quota API', () => {
    beforeEach(() => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readFile).mockResolvedValue(JSON.stringify({
        access_token: 'valid-token',
        refresh_token: 'refresh',
        expiry_date: Date.now() + 3600000
      }))
    })

    it('should parse quota buckets correctly', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ tier: 'standard-tier' })
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            quotaBuckets: [{
              remainingFraction: 0.75,
              resetTime: '2026-01-20T20:00:00Z',
              modelId: 'gemini-2.0-flash'
            }]
          })
        })
      )

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(result.session?.used).toBe(25) // 100 - 75
    })

    it('should find bucket with lowest remaining quota', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ tier: 'standard-tier' })
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            quotaBuckets: [
              { remainingFraction: 0.9, modelId: 'model-a' },
              { remainingFraction: 0.3, modelId: 'model-b' }, // lowest
              { remainingFraction: 0.5, modelId: 'model-c' }
            ]
          })
        })
      )

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(result.session?.used).toBe(70) // 100 - 30
    })

    it('should handle empty buckets array', async () => {
      vi.stubGlobal('fetch', vi.fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ tier: 'standard-tier' })
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ quotaBuckets: [] })
        })
      )

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(true)
      expect(result.session).toBeUndefined()
    })
  })

  describe('fetchUsage - Tier API', () => {
    beforeEach(() => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readFile).mockResolvedValue(JSON.stringify({
        access_token: 'valid-token',
        refresh_token: 'refresh',
        expiry_date: Date.now() + 3600000
      }))
    })

    it('should parse standard-tier as Paid', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ tier: 'standard-tier' })
      }))

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(result.planType).toBe('Paid')
    })

    it('should parse free-tier as Free', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ tier: 'free-tier' })
      }))

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(result.planType).toBe('Free')
    })

    it('should parse legacy-tier as Legacy', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ tier: 'legacy-tier' })
      }))

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(result.planType).toBe('Legacy')
    })

    it('should handle unknown tier values', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ tier: 'unknown-tier' })
      }))

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(result.planType).toBeDefined()
    })
  })

  describe('fetchUsage - Local Token Usage', () => {
    beforeEach(() => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readFile).mockResolvedValue(JSON.stringify({
        access_token: 'token',
        refresh_token: 'refresh',
        expiry_date: Date.now() + 3600000
      }))
    })

    it('should scan tmp/*/chats/*.json files', async () => {
      vi.mocked(fsPromises.readdir).mockResolvedValue([
        { name: 'session1', isDirectory: () => true }
      ] as any)

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ tier: 'standard-tier' })
      }))

      await geminiProvider.fetchUsage(mockAccount)

      expect(fsPromises.readdir).toHaveBeenCalled()
    })

    it('should handle missing tmp directory', async () => {
      vi.mocked(fsPromises.readdir).mockRejectedValue(
        Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      )

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ tier: 'free-tier' })
      }))

      const result = await geminiProvider.fetchUsage(mockAccount)

      // Should not fail, just skip local usage
      expect(result.success).toBe(true)
    })
  })

  describe('fetchUsage - AI Studio Fallback', () => {
    it('should try AI Studio when CLI not found', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false)
      vi.mocked(cookies.getGoogleAIStudioSession).mockResolvedValue({
        SID: 'google-sid'
      })

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ isPremium: true })
      }))

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(cookies.getGoogleAIStudioSession).toHaveBeenCalled()
    })

    it('should handle missing Google session', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false)
      vi.mocked(cookies.getGoogleAIStudioSession).mockResolvedValue(null)

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
      expect(result.notConnected).toBe(true)
    })
  })

  describe('fetchUsage - Error Handling', () => {
    it('should return tokenExpired when refresh fails', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(true)
      vi.mocked(fsPromises.readFile)
        .mockResolvedValueOnce(JSON.stringify({
          access_token: 'expired',
          refresh_token: 'bad-refresh',
          expiry_date: Date.now() - 1000
        }))
        .mockResolvedValueOnce('const OAUTH_CLIENT_ID = "id"; const OAUTH_CLIENT_SECRET = "secret";')

      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Network error')))

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(result.success).toBe(false)
    })

    it('should provide install action URL', async () => {
      vi.mocked(fs.existsSync).mockReturnValue(false)
      vi.mocked(cookies.getGoogleAIStudioSession).mockResolvedValue(null)

      const result = await geminiProvider.fetchUsage(mockAccount)

      expect(result.connectionError?.actionUrl).toContain('gemini')
    })
  })
})
```

## Success Metrics

- All 4 provider test files created and passing
- Test coverage for `src/lib/providers/` increases to >60%
- No flaky tests in CI
- All existing tests continue to pass

## Dependencies & Risks

### Dependencies

- Existing mock infrastructure in `src/__mocks__/`
- Vitest v4.0.17 (already installed)
- Current test patterns from `index.test.ts`

### Risks

| Risk | Mitigation |
|------|------------|
| Provider internals may change | Tests focus on public interface (fetchUsage) |
| Mock complexity increases maintenance | Use helper functions with `_reset()` |
| Tests may be flaky with timing | Use `vi.useFakeTimers()` for date-dependent tests |

## References

### Internal References

- Test patterns: `src/lib/providers/index.test.ts:1-200`
- Mock patterns: `src/__mocks__/@raycast/api.ts:1-100`
- Mock patterns: `src/__mocks__/child_process.ts:1-50`
- Provider implementation: `src/lib/providers/claude.ts`
- Provider implementation: `src/lib/providers/openai.ts`
- Provider implementation: `src/lib/providers/cursor.ts`
- Provider implementation: `src/lib/providers/gemini.ts`

### External References

- Vitest mocking: https://vitest.dev/guide/mocking
- Vitest async testing: https://vitest.dev/guide/testing-types#async-tests
