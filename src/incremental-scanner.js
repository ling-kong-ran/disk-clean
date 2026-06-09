import { lstat, readdir } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { formatBytes } from "./scanner.js";

let nextJobId = 1;

export async function createIncrementalScanJob(targetPath, options = {}) {
  const rootPath = resolve(targetPath);
  const stats = await lstat(rootPath);

  if (!stats.isDirectory()) {
    throw new Error("Path must be a directory");
  }

  const job = new IncrementalScanJob(rootPath, options);
  if (options.autoStart !== false) {
    job.start();
  }

  return job;
}

class IncrementalScanJob {
  constructor(rootPath, options = {}) {
    this.id = String(nextJobId++);
    this.rootPath = rootPath;
    this.autoStart = options.autoStart !== false;
    this.status = "running";
    this.queue = [rootPath];
    this.nodes = new Map();
    this.runningLoop = null;
    this.delayMs = options.delayMs ?? 0;
    this.stats = {
      files: 0,
      directories: 1,
      scannedDirectories: 0,
      errors: 0
    };

    this.nodes.set(rootPath, {
      path: rootPath,
      name: displayName(rootPath),
      type: "directory",
      sizeBytes: 0,
      children: [],
      parentPath: null,
      scanned: false,
      scanning: false,
      errors: 0
    });
  }

  start() {
    if (this.runningLoop || this.status === "completed") {
      return;
    }

    this.status = "running";
    this.runningLoop = this.runLoop().finally(() => {
      this.runningLoop = null;
    });
  }

  pause() {
    if (this.status === "completed") {
      return;
    }

    this.status = "paused";
  }

  resume() {
    if (this.status !== "paused") {
      return;
    }

    this.status = "running";
    if (this.autoStart) {
      this.start();
    }
  }

  async drain() {
    while (this.status !== "completed") {
      if (this.status === "paused") {
        this.resume();
      }

      const processed = await this.processNextDirectory();
      if (!processed) {
        break;
      }
    }
  }

  async processNextDirectory() {
    if (this.status !== "running") {
      return false;
    }

    const directoryPath = this.queue.shift();
    if (!directoryPath) {
      this.status = "completed";
      return false;
    }

    const directoryNode = this.nodes.get(directoryPath);
    if (!directoryNode || directoryNode.scanned || directoryNode.inaccessible) {
      return true;
    }

    directoryNode.scanning = true;

    try {
      const dirents = await readdir(directoryPath, { withFileTypes: true });
      for (const dirent of dirents) {
        await this.addChild(directoryNode, dirent.name);
      }
      directoryNode.scanned = true;
      this.stats.scannedDirectories += 1;
    } catch (error) {
      directoryNode.inaccessible = true;
      directoryNode.warning = "Cannot access this directory";
      directoryNode.error = error.code || error.message;
      directoryNode.scanned = true;
      directoryNode.errors += 1;
      this.stats.errors += 1;
      this.propagateError(directoryNode.parentPath);
    } finally {
      directoryNode.scanning = false;
    }

    if (!this.queue.length) {
      this.status = "completed";
    }

    return true;
  }

  snapshot(viewPath = this.rootPath) {
    const resolvedViewPath = resolve(viewPath);
    const current = this.nodes.get(resolvedViewPath);

    if (!current) {
      throw new Error("Path has not been discovered by this scan yet");
    }

    return {
      jobId: this.id,
      rootPath: this.rootPath,
      path: current.path,
      status: this.status,
      totalBytes: this.nodes.get(this.rootPath).sizeBytes,
      sizeText: formatBytes(this.nodes.get(this.rootPath).sizeBytes),
      pendingDirectories: this.queue.length,
      files: this.stats.files,
      directories: this.stats.directories,
      scannedDirectories: this.stats.scannedDirectories,
      errors: this.stats.errors,
      current: this.serializeNode(current, true)
    };
  }

  async runLoop() {
    while (this.status === "running") {
      const processed = await this.processNextDirectory();
      if (!processed || this.status !== "running") {
        break;
      }

      await wait(this.delayMs);
    }
  }

  async addChild(parentNode, childName) {
    const childPath = resolve(parentNode.path, childName);
    let stats;

    try {
      stats = await lstat(childPath);
    } catch (error) {
      this.addNode(parentNode, {
        path: childPath,
        name: childName,
        type: "unknown",
        sizeBytes: 0,
        scanned: true,
        inaccessible: true,
        warning: "Cannot access this entry",
        error: error.code || error.message,
        errors: 1
      });
      this.stats.errors += 1;
      this.propagateError(parentNode.path);
      return;
    }

    if (stats.isSymbolicLink()) {
      this.addNode(parentNode, {
        path: childPath,
        name: childName,
        type: "link",
        sizeBytes: 0,
        scanned: true,
        warning: "Link target was not followed",
        errors: 0
      });
      return;
    }

    if (stats.isDirectory()) {
      this.addNode(parentNode, {
        path: childPath,
        name: childName,
        type: "directory",
        sizeBytes: 0,
        children: [],
        scanned: false,
        scanning: false,
        errors: 0
      });
      this.queue.push(childPath);
      this.stats.directories += 1;
      return;
    }

    if (stats.isFile()) {
      this.addNode(parentNode, {
        path: childPath,
        name: childName,
        type: "file",
        sizeBytes: stats.size,
        scanned: true,
        errors: 0
      });
      this.stats.files += 1;
      this.propagateSize(parentNode.path, stats.size);
      return;
    }

    this.addNode(parentNode, {
      path: childPath,
      name: childName,
      type: "other",
      sizeBytes: 0,
      scanned: true,
      warning: "Unsupported filesystem entry",
      errors: 0
    });
  }

  addNode(parentNode, partialNode) {
    const node = {
      parentPath: parentNode.path,
      children: [],
      ...partialNode
    };

    this.nodes.set(node.path, node);
    parentNode.children.push(node.path);
    return node;
  }

  propagateSize(startPath, bytes) {
    let currentPath = startPath;

    while (currentPath) {
      const node = this.nodes.get(currentPath);
      if (!node) {
        break;
      }

      node.sizeBytes += bytes;
      currentPath = node.parentPath;
    }
  }

  propagateError(startPath) {
    let currentPath = startPath;

    while (currentPath) {
      const node = this.nodes.get(currentPath);
      if (!node) {
        break;
      }

      node.errors += 1;
      currentPath = node.parentPath;
    }
  }

  serializeNode(node, includeChildren = false) {
    const serialized = {
      path: node.path,
      name: node.name,
      type: node.type,
      sizeBytes: node.sizeBytes,
      sizeText: formatBytes(node.sizeBytes),
      scanned: Boolean(node.scanned),
      scanning: Boolean(node.scanning),
      inaccessible: Boolean(node.inaccessible),
      warning: node.warning,
      error: node.error,
      errors: node.errors || 0
    };

    if (includeChildren) {
      serialized.children = sortNodes(node.children.map((childPath) => this.nodes.get(childPath)).filter(Boolean)).map((child) =>
        this.serializeNode(child, false)
      );
    }

    return serialized;
  }
}

function sortNodes(nodes) {
  return [...nodes].sort((left, right) => {
    if (right.sizeBytes !== left.sizeBytes) {
      return right.sizeBytes - left.sizeBytes;
    }

    return left.name.localeCompare(right.name, undefined, { sensitivity: "base" });
  });
}

function displayName(entryPath) {
  return basename(entryPath) || entryPath;
}

function wait(delayMs) {
  return new Promise((resolveWait) => setTimeout(resolveWait, delayMs));
}
