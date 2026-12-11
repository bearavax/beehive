import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { verifyExport } from "./verify-export.mjs";

function sha(text) {
  return createHash("sha256").update(text).digest("hex");
}

function writeExport(dir, files) {
  const listed = [];
  for (const [rel, body] of Object.entries(files)) {
    const full = path.join(dir, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, body);
    listed.push({ url: `/${rel}`, path: rel, sha256: sha(body) });
  }
  const manifest = {
    kind: "beehive-static-bundle",
    api: "beehive.v1",
    syncedAt: "2026-12-11T00:00:00.000Z",
    signed: false,
    note: "Hashes only.",
    files: listed,
  };
  writeFileSync(path.join(dir, "bundle-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
}

test("verify-export accepts a matching tree and rejects a tampered file", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "beehive-export-"));
  writeExport(dir, { "api/v1/index.json": '{"api":"beehive.v1"}\n' });
  const good = await verifyExport(dir);
  assert.equal(good.ok, true, good.errors.join("\n"));
  assert.equal(good.syncedAt, "2026-12-11T00:00:00.000Z");
  assert.equal(good.snapshot?.length, 64);

  writeFileSync(path.join(dir, "api/v1/index.json"), '{"api":"beehive.v1","tampered":true}\n');
  const tampered = await verifyExport(dir);
  assert.equal(tampered.ok, false);
  assert.ok(tampered.errors.some((error) => error.startsWith("mismatch ")));
});

test("verify-export rejects a missing file and an extra file", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "beehive-export-"));
  writeExport(dir, { "api/v1/index.json": "{}\n", "api/v1/decisions.json": "{}\n" });
  writeFileSync(path.join(dir, "api/v1/extra.json"), "{}\n");
  const extra = await verifyExport(dir);
  assert.equal(extra.ok, false);
  assert.ok(extra.errors.some((error) => error === "extra api/v1/extra.json"));

  const { rmSync } = await import("node:fs");
  rmSync(path.join(dir, "api/v1/decisions.json"));
  const missing = await verifyExport(dir);
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((error) => error === "missing api/v1/decisions.json"));
});
