import { mkdir, mkdtemp, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { scanDirectory, formatBytes } from "../src/scanner.js";

test("scanDirectory returns recursive child sizes sorted from largest to smallest", async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, "small"));
  await mkdir(join(root, "large", "nested"), { recursive: true });
  await writeFile(join(root, "small", "a.txt"), "12345");
  await writeFile(join(root, "large", "nested", "b.bin"), "1234567890");
  await writeFile(join(root, "root.txt"), "123");

  const result = await scanDirectory(root);

  assert.equal(result.totalBytes, 18);
  assert.deepEqual(
    result.children.map((child) => [child.name, child.type, child.sizeBytes]),
    [
      ["large", "directory", 10],
      ["small", "directory", 5],
      ["root.txt", "file", 3]
    ]
  );
});

test("scanDirectory reports symlink entries without following them", async (t) => {
  const root = await makeTempDir(t);
  await mkdir(join(root, "real"));
  await writeFile(join(root, "real", "data.txt"), "1234");

  try {
    await symlink(join(root, "real"), join(root, "shortcut"), "dir");
  } catch (error) {
    if (error.code === "EPERM") {
      t.skip("Windows symlink creation requires elevated privileges or developer mode");
      return;
    }
    throw error;
  }

  const result = await scanDirectory(root);
  const shortcut = result.children.find((child) => child.name === "shortcut");

  assert.equal(shortcut.type, "link");
  assert.equal(shortcut.sizeBytes, 0);
  assert.match(shortcut.warning, /not followed/i);
});

test("formatBytes uses readable binary units", () => {
  assert.equal(formatBytes(0), "0 B");
  assert.equal(formatBytes(1536), "1.5 KB");
  assert.equal(formatBytes(1024 * 1024), "1 MB");
});

async function makeTempDir(t) {
  const root = await mkdtemp(join(tmpdir(), "disk-clean-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}
