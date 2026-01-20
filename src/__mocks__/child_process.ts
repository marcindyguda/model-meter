/**
 * Mock for Node.js child_process module
 * Used in tests to simulate shell command execution
 */

import { vi } from "vitest";

// Map of command patterns to their responses (string or Error)
const commandResponses = new Map<string, string | Error>();

// Default responses for common commands
const defaultResponses = new Map<string, string>();

export const execSync = vi.fn((command: string, options?: { encoding?: string; maxBuffer?: number }) => {
  // Check for matching command pattern in order of specificity
  for (const [pattern, response] of commandResponses) {
    if (command.includes(pattern)) {
      if (response instanceof Error) {
        throw response;
      }
      return options?.encoding === "utf-8" || options?.encoding === "utf8"
        ? response
        : Buffer.from(response);
    }
  }

  // Check default responses
  for (const [pattern, response] of defaultResponses) {
    if (command.includes(pattern)) {
      return options?.encoding === "utf-8" || options?.encoding === "utf8"
        ? response
        : Buffer.from(response);
    }
  }

  // Return empty buffer/string if no match
  return options?.encoding === "utf-8" || options?.encoding === "utf8" ? "" : Buffer.from("");
});

export const exec = vi.fn(
  (
    command: string,
    options: { encoding?: string } | ((error: Error | null, stdout: string, stderr: string) => void),
    callback?: (error: Error | null, stdout: string, stderr: string) => void,
  ) => {
    // Handle both (cmd, callback) and (cmd, options, callback) signatures
    const cb = typeof options === "function" ? options : callback;

    // Check for matching command pattern
    for (const [pattern, response] of commandResponses) {
      if (command.includes(pattern)) {
        if (response instanceof Error) {
          process.nextTick(() => cb?.(response, "", response.message));
        } else {
          process.nextTick(() => cb?.(null, response, ""));
        }
        return;
      }
    }

    // Default: return empty output
    process.nextTick(() => cb?.(null, "", ""));
  },
);

export const spawn = vi.fn((command: string, args: string[]) => {
  const EventEmitter = require("events");
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = { write: vi.fn(), end: vi.fn() };
  child.kill = vi.fn();

  // Emit close event on next tick
  process.nextTick(() => {
    child.emit("close", 0);
  });

  return child;
});

// Test helpers - not part of child_process API
export const _setCommandResponse = (pattern: string, response: string | Error) => {
  commandResponses.set(pattern, response);
};

export const _setDefaultResponse = (pattern: string, response: string) => {
  defaultResponses.set(pattern, response);
};

export const _clearCommandResponse = (pattern: string) => {
  commandResponses.delete(pattern);
};

export const _reset = () => {
  commandResponses.clear();
  defaultResponses.clear();
  vi.clearAllMocks();
};

// Pre-set some common command patterns that might be useful
// Tests can override these with _setCommandResponse
_setDefaultResponse("rm -f", "");
_setDefaultResponse("cp ", "");
