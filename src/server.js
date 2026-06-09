import { createServer } from "node:http";
import { access, readFile, stat } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFile } from "node:child_process";
import { scanDirectory } from "./scanner.js";
import { createIncrementalScanJob } from "./incremental-scanner.js";

const PUBLIC_DIR = resolve(fileURLToPath(new URL("../public", import.meta.url)));
const PORT = Number(process.env.PORT || 4317);
const scanJobs = new Map();

export function createDiskCleanServer() {
  return createServer(async (request, response) => {
    try {
      const requestUrl = new URL(request.url, `http://${request.headers.host || "127.0.0.1"}`);

      if (requestUrl.pathname === "/api/scan") {
        await handleScan(requestUrl, response);
        return;
      }

      if (requestUrl.pathname === "/api/scan/start") {
        await handleScanStart(requestUrl, response);
        return;
      }

      if (requestUrl.pathname === "/api/scan/status") {
        await handleScanStatus(requestUrl, response);
        return;
      }

      if (requestUrl.pathname === "/api/scan/pause") {
        await handleScanPause(requestUrl, response);
        return;
      }

      if (requestUrl.pathname === "/api/scan/resume") {
        await handleScanResume(requestUrl, response);
        return;
      }

      if (requestUrl.pathname === "/api/drives") {
        await sendJson(response, 200, { drives: await getAvailableDrives() });
        return;
      }

      if (requestUrl.pathname === "/api/reveal") {
        await handleReveal(requestUrl, response);
        return;
      }

      await serveStatic(requestUrl.pathname, response);
    } catch (error) {
      await sendJson(response, 500, { error: error.message || "Unexpected server error" });
    }
  });
}

async function handleScan(requestUrl, response) {
  const targetPath = requestUrl.searchParams.get("path");

  if (!targetPath) {
    await sendJson(response, 400, { error: "path is required" });
    return;
  }

  try {
    await sendJson(response, 200, await scanDirectory(targetPath));
  } catch (error) {
    await sendJson(response, 400, { error: error.message || "Cannot scan path" });
  }
}

async function handleScanStart(requestUrl, response) {
  const targetPath = requestUrl.searchParams.get("path");

  if (!targetPath) {
    await sendJson(response, 400, { error: "path is required" });
    return;
  }

  try {
    const delayMs = boundedNumber(requestUrl.searchParams.get("delayMs"), 0, 1000);
    const job = await createIncrementalScanJob(targetPath, { delayMs });
    scanJobs.set(job.id, job);
    await sendJson(response, 200, job.snapshot(targetPath));
  } catch (error) {
    await sendJson(response, 400, { error: error.message || "Cannot start scan" });
  }
}

async function handleScanStatus(requestUrl, response) {
  const result = getJobFromRequest(requestUrl);
  if (result.error) {
    await sendJson(response, result.statusCode, { error: result.error });
    return;
  }

  try {
    const viewPath = requestUrl.searchParams.get("path") || result.job.rootPath;
    await sendJson(response, 200, result.job.snapshot(viewPath));
  } catch (error) {
    await sendJson(response, 404, { error: error.message || "Cannot read scan status" });
  }
}

async function handleScanPause(requestUrl, response) {
  const result = getJobFromRequest(requestUrl);
  if (result.error) {
    await sendJson(response, result.statusCode, { error: result.error });
    return;
  }

  result.job.pause();
  await sendJson(response, 200, result.job.snapshot(requestUrl.searchParams.get("path") || result.job.rootPath));
}

async function handleScanResume(requestUrl, response) {
  const result = getJobFromRequest(requestUrl);
  if (result.error) {
    await sendJson(response, result.statusCode, { error: result.error });
    return;
  }

  result.job.resume();
  await sendJson(response, 200, result.job.snapshot(requestUrl.searchParams.get("path") || result.job.rootPath));
}

async function handleReveal(requestUrl, response) {
  const targetPath = requestUrl.searchParams.get("path");

  if (!targetPath) {
    await sendJson(response, 400, { error: "path is required" });
    return;
  }

  if (process.platform !== "win32") {
    await sendJson(response, 400, { error: "Reveal is currently supported on Windows only" });
    return;
  }

  await revealInExplorer(targetPath);
  await sendJson(response, 200, { ok: true });
}

async function serveStatic(pathname, response) {
  const relativePath = pathname === "/" ? "index.html" : decodeURIComponent(pathname.slice(1));
  const filePath = resolve(PUBLIC_DIR, relativePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    await sendText(response, 403, "Forbidden", "text/plain");
    return;
  }

  try {
    const content = await readFile(filePath);
    await sendText(response, 200, content, mimeType(filePath));
  } catch {
    await sendText(response, 404, "Not found", "text/plain");
  }
}

async function getAvailableDrives() {
  if (process.platform !== "win32") {
    return [{ label: "/", path: "/" }];
  }

  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
  const checks = await Promise.all(
    letters.map(async (letter) => {
      const drivePath = `${letter}:\\`;
      try {
        await access(drivePath);
        return { label: drivePath, path: drivePath };
      } catch {
        return null;
      }
    })
  );

  return checks.filter(Boolean);
}

function getJobFromRequest(requestUrl) {
  const jobId = requestUrl.searchParams.get("jobId");

  if (!jobId) {
    return { statusCode: 400, error: "jobId is required" };
  }

  const job = scanJobs.get(jobId);
  if (!job) {
    return { statusCode: 404, error: "scan job not found" };
  }

  return { job };
}

function boundedNumber(value, min, max) {
  if (value === null) {
    return min;
  }

  const number = Number(value);
  if (!Number.isFinite(number)) {
    return min;
  }

  return Math.min(max, Math.max(min, number));
}

async function revealInExplorer(targetPath) {
  const resolvedPath = resolve(targetPath);
  const targetStats = await stat(resolvedPath);
  const args = targetStats.isDirectory() ? [resolvedPath] : ["/select,", resolvedPath];

  await new Promise((resolveProcess, reject) => {
    execFile("explorer.exe", args, (error) => {
      if (error) {
        reject(error);
        return;
      }

      resolveProcess();
    });
  });
}

async function sendJson(response, statusCode, payload) {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  response.end(JSON.stringify(payload));
}

async function sendText(response, statusCode, payload, contentType) {
  response.writeHead(statusCode, {
    "Content-Type": `${contentType}; charset=utf-8`,
    "Cache-Control": "no-store"
  });
  response.end(payload);
}

function mimeType(filePath) {
  switch (extname(filePath)) {
    case ".css":
      return "text/css";
    case ".js":
      return "text/javascript";
    case ".html":
      return "text/html";
    default:
      return "application/octet-stream";
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  createDiskCleanServer().listen(PORT, "127.0.0.1", () => {
    console.log(`Disk Clean is running at http://127.0.0.1:${PORT}`);
  });
}
