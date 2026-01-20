/**
 * Mock for Node.js fs/promises module
 * Used in tests to simulate async filesystem operations
 */

import { vi } from "vitest";

// In-memory storage for mock filesystem
const mockFiles = new Map<string, string | Buffer>();
const mockDirs = new Set<string>();

export const readFile = vi.fn(async (path: string, options?: { encoding?: string } | string) => {
  if (!mockFiles.has(path)) {
    const error = new Error(`ENOENT: no such file or directory, open '${path}'`) as NodeJS.ErrnoException;
    error.code = "ENOENT";
    throw error;
  }
  const content = mockFiles.get(path);
  const encoding = typeof options === "string" ? options : options?.encoding;
  if (encoding === "utf-8" || encoding === "utf8") {
    return content?.toString() || "";
  }
  return content;
});

export const writeFile = vi.fn(async (path: string, content: string | Buffer) => {
  mockFiles.set(path, content);
});

export const readdir = vi.fn(async (path: string, options?: { withFileTypes?: boolean }) => {
  if (!mockDirs.has(path)) {
    // Return empty array if dir doesn't exist (some code expects this)
    return [];
  }

  // Return entries that are direct children of this path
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

  if (options?.withFileTypes) {
    return entries.map((name) => ({
      name,
      isFile: () => mockFiles.has(`${path}/${name}`),
      isDirectory: () => mockDirs.has(`${path}/${name}`),
    }));
  }

  return entries;
});

export const stat = vi.fn(async (path: string) => {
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

export const copyFile = vi.fn(async (src: string, dest: string) => {
  if (!mockFiles.has(src)) {
    const error = new Error(`ENOENT: no such file or directory, copyfile '${src}'`) as NodeJS.ErrnoException;
    error.code = "ENOENT";
    throw error;
  }
  const content = mockFiles.get(src);
  if (content !== undefined) {
    mockFiles.set(dest, content);
  }
});

export const unlink = vi.fn(async (path: string) => {
  mockFiles.delete(path);
});

export const mkdir = vi.fn(async (path: string, options?: { recursive?: boolean }) => {
  mockDirs.add(path);
  if (options?.recursive) {
    // Add parent directories too
    const parts = path.split("/");
    for (let i = 1; i <= parts.length; i++) {
      mockDirs.add(parts.slice(0, i).join("/"));
    }
  }
});

export const rm = vi.fn(async (path: string) => {
  mockFiles.delete(path);
  mockDirs.delete(path);
});

// Test helpers - not part of fs/promises API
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
