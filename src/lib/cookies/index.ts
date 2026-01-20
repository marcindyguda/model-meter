/**
 * Browser cookie reading for AI provider session data
 *
 * Reads session cookies from Chrome, Safari, or Arc to fetch
 * usage data from provider APIs.
 *
 * Safari: Uses binary-cookies (pure JS)
 * Chrome/Arc: Uses security command + manual decryption
 */

import { homedir } from "os";
import { join } from "path";
import { existsSync, readFileSync } from "fs";
import { execSync } from "child_process";
import { createDecipheriv, pbkdf2Sync, randomUUID } from "crypto";

/**
 * Escape SQL special characters to prevent injection attacks
 */
function escapeSqlString(str: string): string {
  return str
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "''")
    .replace(/%/g, "\\%")
    .replace(/_/g, "\\_")
    .replace(/\0/g, "");
}

// Type definitions for binary-cookies
interface BinaryCookie {
  domain: string;
  key: string;
  value: string;
  path: string;
  expires: Date;
  flags: number;
}

export type BrowserType = "chrome" | "safari" | "arc" | "dia";

export interface CookieResult {
  value?: string;
  browser?: BrowserType;
  error?: string;
}

export interface CookieQuery {
  domain: string;
  name: string;
}

// Chromium-based browser cookie database paths
const CHROME_COOKIE_PATHS: Record<"chrome" | "arc", string> = {
  chrome: join(homedir(), "Library/Application Support/Google/Chrome/Default/Cookies"),
  arc: join(homedir(), "Library/Application Support/Arc/User Data/Default/Cookies"),
};

// Dia browser base path (supports multiple profiles)
const DIA_USER_DATA_PATH = join(homedir(), "Library/Application Support/Dia/User Data");

/**
 * Get all Dia profile cookie paths (Default + Profile 1, Profile 2, etc.)
 */
function getDiaProfilePaths(): string[] {
  const paths: string[] = [];

  // Check Default profile
  const defaultPath = join(DIA_USER_DATA_PATH, "Default/Cookies");
  if (existsSync(defaultPath)) {
    paths.push(defaultPath);
  }

  // Check numbered profiles (Profile 1, Profile 2, etc.)
  for (let i = 1; i <= 10; i++) {
    const profilePath = join(DIA_USER_DATA_PATH, `Profile ${i}/Cookies`);
    if (existsSync(profilePath)) {
      paths.push(profilePath);
    }
  }

  return paths;
}

// Cache for encryption keys to avoid repeated Keychain lookups
const encryptionKeyCache: Map<string, Buffer> = new Map();

/**
 * Get Chrome's Safe Storage encryption key from macOS Keychain
 */
function getChromeEncryptionKey(browser: "chrome" | "arc" | "dia"): Buffer | null {
  const cacheKey = browser;
  if (encryptionKeyCache.has(cacheKey)) {
    return encryptionKeyCache.get(cacheKey)!;
  }

  try {
    const serviceNames: Record<string, string> = {
      chrome: "Chrome Safe Storage",
      arc: "Arc Safe Storage",
      dia: "Dia Safe Storage",
    };
    const serviceName = serviceNames[browser];
    const output = execSync(`security find-generic-password -s "${serviceName}" -w 2>/dev/null`, {
      encoding: "utf-8",
    }).trim();

    if (!output) return null;

    // Derive the actual encryption key using PBKDF2
    const salt = "saltysalt";
    const iterations = 1003;
    const keyLength = 16;
    const key = pbkdf2Sync(output, salt, iterations, keyLength, "sha1");
    encryptionKeyCache.set(cacheKey, key);
    return key;
  } catch {
    return null;
  }
}

/**
 * Decrypt a Chrome cookie value
 */
function decryptChromeValue(encryptedValue: Buffer, key: Buffer): string | null {
  try {
    // Chrome cookies start with "v10" or "v11" prefix
    const prefix = encryptedValue.slice(0, 3).toString("utf-8");
    if (prefix !== "v10" && prefix !== "v11") {
      // Not encrypted, return as-is
      return encryptedValue.toString("utf-8");
    }

    // Skip the version prefix (3 bytes)
    const encryptedData = encryptedValue.slice(3);

    // Chrome uses AES-128-CBC with an IV of 16 spaces
    const iv = Buffer.alloc(16, " ");
    const decipher = createDecipheriv("aes-128-cbc", key, iv);

    // Node.js crypto handles PKCS7 padding automatically in final()
    let decrypted = decipher.update(encryptedData);
    decrypted = Buffer.concat([decrypted, decipher.final()]);

    // Chrome v10/v11 cookies have a 32-byte header before the actual value
    // The header contains non-printable characters (metadata/nonce)
    if (decrypted.length > 32) {
      // Check if the first 32 bytes contain mostly non-printable characters
      const header = decrypted.slice(0, 32);
      let nonPrintable = 0;
      for (let i = 0; i < header.length; i++) {
        const byte = header[i];
        if (byte < 32 || byte > 126) {
          nonPrintable++;
        }
      }
      if (nonPrintable > 10) {
        // Skip the 32-byte header
        return decrypted.slice(32).toString("utf-8");
      }
    }

    return decrypted.toString("utf-8");
  } catch {
    return null;
  }
}

/**
 * Read a cookie from Chrome/Arc SQLite database
 */
async function getChromiumCookie(browser: "chrome" | "arc", query: CookieQuery): Promise<CookieResult> {
  try {
    const cookiePath = CHROME_COOKIE_PATHS[browser];
    const browserName = browser === "chrome" ? "Chrome" : "Arc";

    if (!existsSync(cookiePath)) {
      return { error: `${browserName} cookies database not found` };
    }

    // Get encryption key from Keychain
    const encryptionKey = getChromeEncryptionKey(browser);
    if (!encryptionKey) {
      return { error: `Could not get ${browserName} encryption key from Keychain` };
    }

    // Copy the database since Chrome locks it
    const tempPath = `/tmp/model-meter-cookies-${randomUUID()}.db`;
    try {
      execSync(`cp "${cookiePath}" "${tempPath}"`, { encoding: "utf-8" });

      // Query for the specific cookie - use hex() to avoid binary corruption
      const safeDomain = escapeSqlString(query.domain);
      const safeName = escapeSqlString(query.name);
      const sqlQuery = `SELECT hex(encrypted_value) FROM cookies WHERE host_key LIKE '%${safeDomain}%' ESCAPE '\\' AND name = '${safeName}' LIMIT 1;`;
      const hexResult = execSync(`sqlite3 "${tempPath}" "${sqlQuery}"`, {
        encoding: "utf-8",
        maxBuffer: 10 * 1024 * 1024,
      }).trim();

      // Clean up temp file
      execSync(`rm -f "${tempPath}"`, { encoding: "utf-8" });

      if (!hexResult) {
        return { error: `Cookie '${query.name}' not found for ${query.domain} in ${browserName}` };
      }

      // Convert hex to buffer
      const result = Buffer.from(hexResult, "hex");

      // Decrypt the value
      const decrypted = decryptChromeValue(result, encryptionKey);
      if (!decrypted) {
        return { error: `Failed to decrypt ${browserName} cookie` };
      }

      return { value: decrypted, browser };
    } finally {
      // Ensure cleanup
      try {
        execSync(`rm -f "${tempPath}"`, { encoding: "utf-8" });
      } catch {
        // Ignore cleanup errors
      }
    }
  } catch (error) {
    const browserName = browser === "chrome" ? "Chrome" : "Arc";
    return {
      error: `${browserName} cookie read failed: ${error instanceof Error ? error.message : "Unknown error"}`,
    };
  }
}

/**
 * Read a cookie from Dia browser (checks all profiles)
 */
async function getDiaCookie(query: CookieQuery): Promise<CookieResult> {
  const profilePaths = getDiaProfilePaths();

  if (profilePaths.length === 0) {
    return { error: "Dia cookies database not found" };
  }

  // Get encryption key from Keychain
  const encryptionKey = getChromeEncryptionKey("dia");
  if (!encryptionKey) {
    return { error: "Could not get Dia encryption key from Keychain" };
  }

  // Check each profile
  for (const cookiePath of profilePaths) {
    const tempPath = `/tmp/model-meter-dia-cookies-${randomUUID()}.db`;
    try {
      execSync(`cp "${cookiePath}" "${tempPath}"`, { encoding: "utf-8" });

      // Query for the specific cookie - use hex() to avoid binary corruption
      const safeDomain = escapeSqlString(query.domain);
      const safeName = escapeSqlString(query.name);
      const sqlQuery = `SELECT hex(encrypted_value) FROM cookies WHERE host_key LIKE '%${safeDomain}%' ESCAPE '\\' AND name = '${safeName}' LIMIT 1;`;
      const hexResult = execSync(`sqlite3 "${tempPath}" "${sqlQuery}"`, {
        encoding: "utf-8",
        maxBuffer: 10 * 1024 * 1024,
      }).trim();

      // Clean up temp file
      execSync(`rm -f "${tempPath}"`, { encoding: "utf-8" });

      if (hexResult) {
        // Convert hex to buffer
        const result = Buffer.from(hexResult, "hex");
        // Decrypt the value
        const decrypted = decryptChromeValue(result, encryptionKey);
        if (decrypted) {
          return { value: decrypted, browser: "dia" };
        }
      }
    } catch {
      // Continue to next profile
    } finally {
      try {
        execSync(`rm -f "${tempPath}"`, { encoding: "utf-8" });
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  return { error: `Cookie '${query.name}' not found for ${query.domain} in Dia` };
}

/**
 * Read a cookie from Safari
 */
async function getSafariCookie(query: CookieQuery): Promise<CookieResult> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const binaryCookies = require("binary-cookies");

    const cookiePath = join(homedir(), "Library/Cookies/Cookies.binarycookies");

    if (!existsSync(cookiePath)) {
      return { error: "Safari cookies file not found" };
    }

    const buffer = readFileSync(cookiePath);
    const cookies: BinaryCookie[] = binaryCookies.parse(buffer);

    const cookie = cookies.find((c) => c.domain?.includes(query.domain) && c.key === query.name);

    if (cookie?.value) {
      return { value: cookie.value, browser: "safari" };
    }

    return { error: `Cookie '${query.name}' not found for ${query.domain} in Safari` };
  } catch (error) {
    return {
      error: `Safari cookie read failed: ${error instanceof Error ? error.message : "Unknown error"}`,
    };
  }
}

/**
 * Read multiple cookies from Chrome/Arc SQLite database
 */
async function getChromiumCookies(
  browser: "chrome" | "arc",
  queries: CookieQuery[],
): Promise<Map<string, CookieResult>> {
  const results = new Map<string, CookieResult>();
  const browserName = browser === "chrome" ? "Chrome" : "Arc";

  try {
    const cookiePath = CHROME_COOKIE_PATHS[browser];

    if (!existsSync(cookiePath)) {
      for (const q of queries) {
        results.set(`${q.domain}:${q.name}`, { error: `${browserName} cookies database not found` });
      }
      return results;
    }

    const encryptionKey = getChromeEncryptionKey(browser);
    if (!encryptionKey) {
      for (const q of queries) {
        results.set(`${q.domain}:${q.name}`, { error: `Could not get ${browserName} encryption key` });
      }
      return results;
    }

    const tempPath = `/tmp/model-meter-cookies-${randomUUID()}.db`;
    try {
      execSync(`cp "${cookiePath}" "${tempPath}"`, { encoding: "utf-8" });

      for (const query of queries) {
        const key = `${query.domain}:${query.name}`;
        try {
          const safeDomain = escapeSqlString(query.domain);
          const safeName = escapeSqlString(query.name);
          const sqlQuery = `SELECT hex(encrypted_value) FROM cookies WHERE host_key LIKE '%${safeDomain}%' ESCAPE '\\' AND name = '${safeName}' LIMIT 1;`;
          const hexResult = execSync(`sqlite3 "${tempPath}" "${sqlQuery}"`, {
            encoding: "utf-8",
            maxBuffer: 10 * 1024 * 1024,
          }).trim();

          if (!hexResult) {
            results.set(key, { error: `Cookie not found` });
            continue;
          }

          const result = Buffer.from(hexResult, "hex");
          const decrypted = decryptChromeValue(result, encryptionKey);
          if (!decrypted) {
            results.set(key, { error: `Failed to decrypt cookie` });
            continue;
          }

          results.set(key, { value: decrypted, browser });
        } catch {
          results.set(key, { error: `Failed to query cookie` });
        }
      }

      execSync(`rm -f "${tempPath}"`, { encoding: "utf-8" });
    } finally {
      try {
        execSync(`rm -f "${tempPath}"`, { encoding: "utf-8" });
      } catch {
        // Ignore
      }
    }
  } catch (error) {
    for (const q of queries) {
      results.set(`${q.domain}:${q.name}`, {
        error: `${browserName} error: ${error instanceof Error ? error.message : "Unknown"}`,
      });
    }
  }

  return results;
}

/**
 * Read multiple cookies from Dia browser (checks all profiles)
 */
async function getDiaCookies(queries: CookieQuery[]): Promise<Map<string, CookieResult>> {
  const results = new Map<string, CookieResult>();
  const profilePaths = getDiaProfilePaths();

  if (profilePaths.length === 0) {
    for (const q of queries) {
      results.set(`${q.domain}:${q.name}`, { error: "Dia cookies database not found" });
    }
    return results;
  }

  const encryptionKey = getChromeEncryptionKey("dia");
  if (!encryptionKey) {
    for (const q of queries) {
      results.set(`${q.domain}:${q.name}`, { error: "Could not get Dia encryption key" });
    }
    return results;
  }

  const remainingQueries = [...queries];

  // Check each profile
  for (const cookiePath of profilePaths) {
    if (remainingQueries.length === 0) break;

    const tempPath = `/tmp/model-meter-dia-cookies-${randomUUID()}.db`;
    try {
      execSync(`cp "${cookiePath}" "${tempPath}"`, { encoding: "utf-8" });

      for (let i = remainingQueries.length - 1; i >= 0; i--) {
        const query = remainingQueries[i];
        const key = `${query.domain}:${query.name}`;

        try {
          const safeDomain = escapeSqlString(query.domain);
          const safeName = escapeSqlString(query.name);
          const sqlQuery = `SELECT hex(encrypted_value) FROM cookies WHERE host_key LIKE '%${safeDomain}%' ESCAPE '\\' AND name = '${safeName}' LIMIT 1;`;
          const hexResult = execSync(`sqlite3 "${tempPath}" "${sqlQuery}"`, {
            encoding: "utf-8",
            maxBuffer: 10 * 1024 * 1024,
          }).trim();

          if (hexResult) {
            const result = Buffer.from(hexResult, "hex");
            const decrypted = decryptChromeValue(result, encryptionKey);
            if (decrypted) {
              results.set(key, { value: decrypted, browser: "dia" });
              remainingQueries.splice(i, 1);
            }
          }
        } catch {
          // Continue to next query
        }
      }

      execSync(`rm -f "${tempPath}"`, { encoding: "utf-8" });
    } catch {
      // Continue to next profile
    } finally {
      try {
        execSync(`rm -f "${tempPath}"`, { encoding: "utf-8" });
      } catch {
        // Ignore
      }
    }
  }

  // Mark remaining queries as not found
  for (const query of remainingQueries) {
    const key = `${query.domain}:${query.name}`;
    if (!results.has(key)) {
      results.set(key, { error: "Cookie not found" });
    }
  }

  return results;
}

/**
 * Read multiple cookies from Safari
 */
async function getSafariCookies(queries: CookieQuery[]): Promise<Map<string, CookieResult>> {
  const results = new Map<string, CookieResult>();

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const binaryCookies = require("binary-cookies");
    const cookiePath = join(homedir(), "Library/Cookies/Cookies.binarycookies");

    if (!existsSync(cookiePath)) {
      for (const q of queries) {
        results.set(`${q.domain}:${q.name}`, { error: "Safari cookies file not found" });
      }
      return results;
    }

    const buffer = readFileSync(cookiePath);
    const cookies: BinaryCookie[] = binaryCookies.parse(buffer);

    for (const query of queries) {
      const key = `${query.domain}:${query.name}`;
      const cookie = cookies.find((c) => c.domain?.includes(query.domain) && c.key === query.name);

      if (cookie?.value) {
        results.set(key, { value: cookie.value, browser: "safari" });
      } else {
        results.set(key, { error: `Cookie not found` });
      }
    }
  } catch (error) {
    for (const q of queries) {
      results.set(`${q.domain}:${q.name}`, {
        error: `Safari error: ${error instanceof Error ? error.message : "Unknown"}`,
      });
    }
  }

  return results;
}

/**
 * Generic function to read a cookie from any browser
 */
export async function getCookie(query: CookieQuery, preferredBrowser?: BrowserType): Promise<CookieResult> {
  const browsers: Array<{ type: BrowserType; fn: () => Promise<CookieResult> }> = [
    { type: "chrome", fn: () => getChromiumCookie("chrome", query) },
    { type: "safari", fn: () => getSafariCookie(query) },
    { type: "arc", fn: () => getChromiumCookie("arc", query) },
    { type: "dia", fn: () => getDiaCookie(query) },
  ];

  // Reorder based on preference
  if (preferredBrowser) {
    const preferred = browsers.find((b) => b.type === preferredBrowser);
    if (preferred) {
      browsers.splice(browsers.indexOf(preferred), 1);
      browsers.unshift(preferred);
    }
  }

  const errors: string[] = [];

  for (const browser of browsers) {
    const result = await browser.fn();
    if (result.value) {
      return result;
    }
    if (result.error) {
      errors.push(`${browser.type}: ${result.error}`);
    }
  }

  return {
    error: `Could not read cookie from any browser. ${errors.join("; ")}`,
  };
}

/**
 * Read multiple cookies efficiently (single DB copy per browser)
 */
export async function getCookies(
  queries: CookieQuery[],
  preferredBrowser?: BrowserType,
): Promise<Map<string, CookieResult>> {
  const results = new Map<string, CookieResult>();

  // Try browsers in order of preference
  const browserOrder: BrowserType[] = preferredBrowser
    ? [preferredBrowser, ...["chrome", "safari", "arc", "dia"].filter((b) => b !== preferredBrowser)]
    : ["chrome", "safari", "arc", "dia"];

  const remainingQueries = [...queries];

  for (const browser of browserOrder as BrowserType[]) {
    if (remainingQueries.length === 0) break;

    let browserResults: Map<string, CookieResult>;
    if (browser === "safari") {
      browserResults = await getSafariCookies(remainingQueries);
    } else if (browser === "dia") {
      browserResults = await getDiaCookies(remainingQueries);
    } else {
      browserResults = await getChromiumCookies(browser, remainingQueries);
    }

    // Process results and remove successful queries from remaining
    for (const [key, result] of browserResults) {
      if (result.value && !results.has(key)) {
        results.set(key, result);
        const [domain, name] = key.split(":");
        const idx = remainingQueries.findIndex((q) => q.domain === domain && q.name === name);
        if (idx !== -1) {
          remainingQueries.splice(idx, 1);
        }
      }
    }
  }

  // Add errors for any remaining queries
  for (const q of remainingQueries) {
    const key = `${q.domain}:${q.name}`;
    if (!results.has(key)) {
      results.set(key, { error: `Cookie not found in any browser` });
    }
  }

  return results;
}

// ============ Provider-specific convenience functions ============

/**
 * Claude.ai session cookie
 * Tries multiple possible cookie names that Claude might use
 */
export async function getClaudeSessionFromAnyBrowser(
  preferredBrowser?: BrowserType,
): Promise<CookieResult & { sessionKey?: string }> {
  // Try multiple possible cookie names for Claude
  const cookieNames = ["sessionKey", "__Secure-next-auth.session-token", "lastActiveOrg", "__cf_bm"];

  for (const name of cookieNames) {
    const result = await getCookie({ domain: "claude.ai", name }, preferredBrowser);
    if (result.value) {
      return { sessionKey: result.value, browser: result.browser, value: result.value };
    }
  }

  // Also try .anthropic.com domain
  const anthropicResult = await getCookie({ domain: ".anthropic.com", name: "sessionKey" }, preferredBrowser);
  if (anthropicResult.value) {
    return { sessionKey: anthropicResult.value, browser: anthropicResult.browser, value: anthropicResult.value };
  }

  return { error: "Claude session cookie not found. Make sure you're logged in to claude.ai" };
}

/**
 * ChatGPT/OpenAI session cookies
 */
export async function getChatGPTSession(
  preferredBrowser?: BrowserType,
): Promise<{ accessToken?: string; sessionToken?: string; browser?: BrowserType; error?: string }> {
  // ChatGPT uses multiple cookies for auth
  const queries: CookieQuery[] = [
    { domain: "chatgpt.com", name: "__Secure-next-auth.session-token" },
    { domain: "chat.openai.com", name: "__Secure-next-auth.session-token" },
  ];

  const results = await getCookies(queries, preferredBrowser);

  // Try chatgpt.com first, then chat.openai.com
  for (const result of results.values()) {
    if (result.value) {
      return { sessionToken: result.value, browser: result.browser };
    }
  }

  return { error: "ChatGPT session cookie not found in any browser" };
}

/**
 * Cursor session cookie
 * Tries multiple possible cookie names used by Cursor
 */
export async function getCursorSession(
  preferredBrowser?: BrowserType,
): Promise<{ accessToken?: string; browser?: BrowserType; error?: string }> {
  // Cursor uses different cookie names - try all possibilities
  const cookieQueries: CookieQuery[] = [
    { domain: "cursor.com", name: "WorkosCursorSessionToken" },
    { domain: "cursor.sh", name: "WorkosCursorSessionToken" },
    { domain: "cursor.com", name: "__Secure-next-auth.session-token" },
    { domain: "cursor.sh", name: "__Secure-next-auth.session-token" },
    { domain: "cursor.com", name: "next-auth.session-token" },
    { domain: "cursor.sh", name: "next-auth.session-token" },
  ];

  for (const query of cookieQueries) {
    const result = await getCookie(query, preferredBrowser);
    if (result.value) {
      return { accessToken: result.value, browser: result.browser };
    }
  }

  return { error: "Cursor session cookie not found. Please log in at cursor.com/settings" };
}

/**
 * Google AI Studio session (uses Google auth)
 */
export async function getGoogleAIStudioSession(
  preferredBrowser?: BrowserType,
): Promise<{ sidToken?: string; browser?: BrowserType; error?: string }> {
  // Google uses SID and HSID cookies for authentication
  const queries: CookieQuery[] = [
    { domain: ".google.com", name: "SID" },
    { domain: ".google.com", name: "__Secure-1PSID" },
  ];

  const results = await getCookies(queries, preferredBrowser);

  // Check for SID first (main session)
  const sidResult = results.get(".google.com:SID");
  if (sidResult?.value) {
    return { sidToken: sidResult.value, browser: sidResult.browser };
  }

  // Try secure SID
  const secureSidResult = results.get(".google.com:__Secure-1PSID");
  if (secureSidResult?.value) {
    return { sidToken: secureSidResult.value, browser: secureSidResult.browser };
  }

  return { error: "Google session cookie not found in any browser" };
}

// Legacy export for backward compatibility
export { getClaudeSessionFromAnyBrowser as getClaudeSession };
