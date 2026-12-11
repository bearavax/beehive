/**
 * Check a static export directory against bundle-manifest.json.
 * Fails on a hash mismatch, a missing file, or a file the manifest does not list.
 * This is not a signature check.
 */
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const MANIFEST = "bundle-manifest.json";

export async function verifyExport(root) {
  const errors = [];
  const manifestPath = path.join(root, MANIFEST);
  let raw;
  try {
    raw = await readFile(manifestPath);
  } catch {
    return { ok: false, errors: [`missing ${MANIFEST}`], snapshot: null, syncedAt: null };
  }
  let manifest;
  try {
    manifest = JSON.parse(raw.toString("utf8"));
  } catch {
    return { ok: false, errors: ["manifest is not JSON"], snapshot: null, syncedAt: null };
  }
  if (!manifest || !Array.isArray(manifest.files)) {
    return { ok: false, errors: ["manifest has no files array"], snapshot: null, syncedAt: null };
  }

  const expected = new Set();
  for (const file of manifest.files) {
    if (!file || typeof file.path !== "string" || typeof file.sha256 !== "string") {
      errors.push("manifest entry is missing path or sha256");
      continue;
    }
    if (!isSafeRelative(file.path)) {
      errors.push(`unsafe path ${file.path}`);
      continue;
    }
    if (expected.has(file.path)) errors.push(`duplicate ${file.path}`);
    expected.add(file.path);
    const full = path.join(root, file.path);
    let bytes;
    try {
      bytes = await readFile(full);
    } catch {
      errors.push(`missing ${file.path}`);
      continue;
    }
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (hash !== file.sha256) errors.push(`mismatch ${file.path}`);
  }

  for (const rel of await walkFiles(root)) {
    if (rel === MANIFEST) continue;
    if (!expected.has(rel)) errors.push(`extra ${rel}`);
  }

  return {
    ok: errors.length === 0,
    errors,
    snapshot: createHash("sha256").update(raw).digest("hex"),
    syncedAt: typeof manifest.syncedAt === "string" ? manifest.syncedAt : null,
  };
}

function isSafeRelative(value) {
  if (!value || path.isAbsolute(value) || value.includes("\0")) return false;
  const parts = value.split(/[\\/]/);
  return parts.every((part) => part !== ".." && part !== "." && part.length > 0);
}

async function walkFiles(root) {
  const found = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        found.push(path.relative(root, full).split(path.sep).join("/"));
        continue;
      }
      if (entry.isDirectory()) {
        await walk(full);
        continue;
      }
      if (entry.isFile()) found.push(path.relative(root, full).split(path.sep).join("/"));
    }
  }
  await walk(root);
  return found;
}

async function main() {
  const root = path.resolve(process.argv[2] ?? "out");
  const result = await verifyExport(root);
  if (!result.ok) {
    for (const error of result.errors) console.error(error);
    process.exit(1);
  }
  console.log(`export verified (${result.snapshot})`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
