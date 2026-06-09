import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { createIncrementalScanJob } from "../src/incremental-scanner.js";

test("incremental scan exposes scanned directory children before the full tree is complete", async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, "large", "nested"), { recursive: true });
  await mkdir(join(root, "small"));
  await writeFile(join(root, "large", "nested", "big.bin"), "1234567890");
  await writeFile(join(root, "small", "tiny.txt"), "12");
  await writeFile(join(root, "root.txt"), "1");

  const job = await createIncrementalScanJob(root, { autoStart: false });
  await job.processNextDirectory();

  const earlySnapshot = job.snapshot(root);
  assert.equal(earlySnapshot.status, "running");
  assert.equal(earlySnapshot.current.scanned, true);
  assert.equal(earlySnapshot.current.children.length, 3);
  assert.deepEqual(
    earlySnapshot.current.children.map((child) => [child.name, child.type]),
    [
      ["root.txt", "file"],
      ["large", "directory"],
      ["small", "directory"]
    ]
  );

  await job.drain();

  const finalSnapshot = job.snapshot(root);
  assert.equal(finalSnapshot.status, "completed");
  assert.equal(finalSnapshot.totalBytes, 13);
  assert.deepEqual(
    finalSnapshot.current.children.map((child) => [child.name, child.sizeBytes]),
    [
      ["large", 10],
      ["small", 2],
      ["root.txt", 1]
    ]
  );
});

test("incremental scan can pause and resume processing", async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, "folder"));
  await writeFile(join(root, "folder", "file.txt"), "1234");

  const job = await createIncrementalScanJob(root, { autoStart: false });
  job.pause();

  assert.equal(await job.processNextDirectory(), false);
  assert.equal(job.snapshot(root).status, "paused");

  job.resume();
  assert.equal(await job.processNextDirectory(), true);
  await job.drain();

  const snapshot = job.snapshot(root);
  assert.equal(snapshot.status, "completed");
  assert.equal(snapshot.totalBytes, 4);
});

async function makeTempDir(t) {
  const root = await mkdtemp(join(tmpdir(), "disk-clean-incremental-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
