import { lstat, readdir } from "node:fs/promises";
import { basename, resolve } from "node:path";

const DIRECTORY_CONCURRENCY = 24;

export async function scanDirectory(targetPath) {
  const absolutePath = resolve(targetPath);
  const root = await scanEntry(absolutePath, true);

  if (root.type !== "directory") {
    throw new Error("Path must be a directory");
  }

  return {
    path: root.path,
    name: root.name,
    type: root.type,
    totalBytes: root.sizeBytes,
    sizeText: formatBytes(root.sizeBytes),
    children: sortEntries(root.children).map(withSizeText),
    errors: root.errors
  };
}

export function formatBytes(bytes) {
  if (!bytes) {
    return "0 B";
  }

  const units = ["B", "KB", "MB", "GB", "TB", "PB"];
  let size = bytes;
  let unitIndex = 0;

  while (size >= 1024 && unitIndex < units.length - 1) {
    size /= 1024;
    unitIndex += 1;
  }

  const rounded = size >= 10 || Number.isInteger(size) ? Math.round(size) : Math.round(size * 10) / 10;
  return `${rounded} ${units[unitIndex]}`;
}

async function scanEntry(entryPath, includeChildren = false) {
  let stats;

  try {
    stats = await lstat(entryPath);
  } catch (error) {
    return errorEntry(entryPath, error);
  }

  if (stats.isSymbolicLink()) {
    return {
      path: entryPath,
      name: displayName(entryPath),
      type: "link",
      sizeBytes: 0,
      warning: "Link target was not followed"
    };
  }

  if (stats.isDirectory()) {
    return scanDirectoryEntry(entryPath, includeChildren);
  }

  if (stats.isFile()) {
    return {
      path: entryPath,
      name: displayName(entryPath),
      type: "file",
      sizeBytes: stats.size
    };
  }

  return {
    path: entryPath,
    name: displayName(entryPath),
    type: "other",
    sizeBytes: 0,
    warning: "Unsupported filesystem entry"
  };
}

async function scanDirectoryEntry(entryPath, includeChildren) {
  let dirents;

  try {
    dirents = await readdir(entryPath, { withFileTypes: true });
  } catch (error) {
    return errorEntry(entryPath, error, "directory");
  }

  const childPaths = dirents.map((dirent) => resolve(entryPath, dirent.name));
  const children = await mapWithConcurrency(childPaths, DIRECTORY_CONCURRENCY, (childPath) => scanEntry(childPath, true));
  const errors = children.reduce((count, child) => count + (child.errors ?? 0), 0);
  const sizeBytes = children.reduce((total, child) => total + child.sizeBytes, 0);

  return {
    path: entryPath,
    name: displayName(entryPath),
    type: "directory",
    sizeBytes,
    children: includeChildren ? sortEntries(children) : [],
    errors
  };
}

function withSizeText(entry) {
  return {
    ...entry,
    sizeText: formatBytes(entry.sizeBytes),
    children: undefined
  };
}

function sortEntries(entries) {
  return [...entries].sort((left, right) => {
    if (right.sizeBytes !== left.sizeBytes) {
      return right.sizeBytes - left.sizeBytes;
    }

    return left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
  });
}

function errorEntry(entryPath, error, type = "unknown") {
  return {
    path: entryPath,
    name: displayName(entryPath),
    type,
    sizeBytes: 0,
    inaccessible: true,
    error: error.code || error.message,
    warning: "Cannot access this entry",
    errors: 1
  };
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let nextIndex = 0;

  async function worker() {
    while (nextIndex < items.length) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await mapper(items[currentIndex]);
    }
  }

  const workerCount = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workerCount }, worker));
  return results;
}

function displayName(entryPath) {
  return basename(entryPath) || entryPath;
}
