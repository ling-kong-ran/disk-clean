import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDiskCleanServer } from "../src/server.js";

test("GET /api/scan returns the requested directory sorted by size", async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, "big"));
  await writeFile(join(root, "big", "data.bin"), "123456");
  await writeFile(join(root, "tiny.txt"), "1");

  const { baseUrl, close } = await listenOnRandomPort(t);
  t.after(close);

  const response = await fetch(`${baseUrl}/api/scan?path=${encodeURIComponent(root)}`);
  const body = await response.json();

  assert.equal(response.status, 200);
  assert.equal(body.path, root);
  assert.deepEqual(
    body.children.map((child) => [child.name, child.sizeBytes]),
    [
      ["big", 6],
      ["tiny.txt", 1]
    ]
  );
});

test("GET /api/scan requires a path query parameter", async (t) => {
  const { baseUrl, close } = await listenOnRandomPort(t);
  t.after(close);

  const response = await fetch(`${baseUrl}/api/scan`);
  const body = await response.json();

  assert.equal(response.status, 400);
  assert.match(body.error, /path is required/i);
});

test("scan job API starts a recursive scan and returns dynamic status snapshots", async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, "folder"));
  await writeFile(join(root, "folder", "file.txt"), "1234");

  const { baseUrl, close } = await listenOnRandomPort(t);
  t.after(close);

  const startResponse = await fetch(`${baseUrl}/api/scan/start?path=${encodeURIComponent(root)}`, { method: "POST" });
  const started = await startResponse.json();

  assert.equal(startResponse.status, 200);
  assert.ok(started.jobId);

  const snapshot = await waitForCompletedJob(baseUrl, started.jobId, root);
  assert.equal(snapshot.status, "completed");
  assert.equal(snapshot.totalBytes, 4);
  assert.equal(snapshot.current.children[0].name, "folder");
});

test("scan job API can pause and resume a running job", async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, "folder"));
  await writeFile(join(root, "folder", "file.txt"), "1234");

  const { baseUrl, close } = await listenOnRandomPort(t);
  t.after(close);

  const startResponse = await fetch(`${baseUrl}/api/scan/start?path=${encodeURIComponent(root)}&delayMs=25`, { method: "POST" });
  const started = await startResponse.json();
  const pauseResponse = await fetch(`${baseUrl}/api/scan/pause?jobId=${started.jobId}`, { method: "POST" });
  const paused = await pauseResponse.json();

  assert.equal(pauseResponse.status, 200);
  assert.equal(paused.status, "paused");

  const resumeResponse = await fetch(`${baseUrl}/api/scan/resume?jobId=${started.jobId}`, { method: "POST" });
  const resumed = await resumeResponse.json();

  assert.equal(resumeResponse.status, 200);
  assert.match(resumed.status, /running|completed/);
});

async function listenOnRandomPort(t) {
  const server = createDiskCleanServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () => new Promise((resolve) => server.close(resolve))
  };
}

async function makeTempDir(t) {
  const root = await mkdtemp(join(tmpdir(), "disk-clean-api-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function waitForCompletedJob(baseUrl, jobId, viewPath) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const response = await fetch(`${baseUrl}/api/scan/status?jobId=${jobId}&path=${encodeURIComponent(viewPath)}`);
    const snapshot = await response.json();

    if (snapshot.status === "completed") {
      return snapshot;
    }

    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error("scan job did not complete");
}
