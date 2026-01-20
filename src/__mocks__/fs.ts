/**
 * Mock for Node.js fs module
 * Used in tests to simulate filesystem operations
 */

import { vi } from "vitest";

// In-memory storage for mock filesystem
const mockFiles = new Map<string, string | Buffer>();
const mockDirs = new Set<string>();

export const existsSync = vi.fn((path: string) => {
  return mockFiles.has(path) || mockDirs.has(path);
});

export const readFileSync = vi.fn((path: string, options?: { encoding?: string }) => {
  if (!mockFiles.has(path)) {
    const error = new Error(`ENOENT: no such file or directory, open '${path}'`) as NodeJS.ErrnoException;
    error.code = "ENOENT";
    throw error;
  }
  const content = mockFiles.get(path);
  if (options?.encoding === "utf-8" || options?.encoding === "utf8") {
    return content?.toString() || "";
  }
  return content;
});

export const createReadStream = vi.fn((path: string) => {
  const content = mockFiles.get(path) || "";
  // Return a mock readable stream
  const { Readable } = require("stream");
  const lines = content.toString().split("\n");
  return Readable.from(lines);
});

export const statSync = vi.fn((path: string) => {
  if (!mockFiles.has(path) && !mockDirs.has(path)) {
    const error = new Error(`ENOENT: no such file or directory, stat '${path}'`) as NodeJS.ErrnoException;
    error.code = "ENOENT";
    throw error;
  }
  return {
    isFile: () => mockFiles.has(path),
    isDirectory: () => mockDirs.has(path),
    mtime: new Date(),
    size: mockFiles.get(path)?.length || 0,
  };
});

export const readdirSync = vi.fn((path: string) => {
  if (!mockDirs.has(path)) {
    const error = new Error(`ENOENT: no such file or directory, scandir '${path}'`) as NodeJS.ErrnoException;
    error.code = "ENOENT";
    throw error;
  }
  // Return files that start with this path
  const entries: string[] = [];
  for (const filePath of mockFiles.keys()) {
    if (filePath.startsWith(path + "/")) {
      const relativePath = filePath.slice(path.length + 1);
      const firstPart = relativePath.split("/")[0];
      if (!entries.includes(firstPart)) {
        entries.push(firstPart);
      }
    }
  }
  return entries;
});

// Test helpers - not part of fs API
export const _setMockFile = (path: string, content: string | Buffer) => {
  mockFiles.set(path, content);
};

export const _setMockDir = (path: string) => {
  mockDirs.add(path);
};

export const _getMockFile = (path: string) => {
  return mockFiles.get(path);
};

export const _reset = () => {
  mockFiles.clear();
  mockDirs.clear();
  vi.clearAllMocks();
};
