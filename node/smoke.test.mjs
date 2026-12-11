import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createNodeServer, resolveSnapshotPath, syncFromPeer } from "./beehive-node.mjs";

function sha(text) {
  return createHash("sha256").update(text).digest("hex");
}

function snapshot(files) {
  const listed = Object.entries(files).map(([rel, body]) => ({ url: `/${rel}`, path: rel, sha256: sha(body) }));
  const manifest = {
    kind: "beehive-static-bundle",
    api: "beehive.v1",
    syncedAt: "2026-12-11T12:00:00.000Z",
    signed: false,
    note: "Hashes only.",
    files: listed,
  };
  return { manifest: `${JSON.stringify(manifest, null, 2)}\n`, files };
}

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve(typeof address === "object" && address ? address.port : 0);
    });
  });
}

test("a node syncs a verified snapshot, serves it, and keeps the old one when the peer is tampered", async () => {
  assert.equal(resolveSnapshotPath("/api/v1"), "api/v1/index.json");
  assert.equal(resolveSnapshotPath("/api/v1/decisions/1734"), "api/v1/decisions/items/1734.json");
  assert.equal(resolveSnapshotPath("/../secret"), null);

  const peerRoot = mkdtempSync(path.join(tmpdir(), "beehive-peer-"));
  const body = '{"api":"beehive.v1"}\n';
  const good = snapshot({ "api/v1/index.json": body });
  mkdirSync(path.join(peerRoot, "api/v1"), { recursive: true });
  writeFileSync(path.join(peerRoot, "bundle-manifest.json"), good.manifest);
  writeFileSync(path.join(peerRoot, "api/v1/index.json"), body);

  const peer = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const rel = url.pathname.replace(/^\/+/, "");
    const full = path.join(peerRoot, rel);
    if (!full.startsWith(peerRoot)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    try {
      const bytes = readFileSync(full);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(bytes);
    } catch {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("not found");
    }
  });
  const peerPort = await listen(peer);
  const data = mkdtempSync(path.join(tmpdir(), "beehive-node-"));
  const peerBase = new URL(`http://127.0.0.1:${peerPort}/`);
  process.env.BEEHIVE_ALLOW_INSECURE = "1";

  try {
    const synced = await syncFromPeer({ peer: peerBase, dataDir: data });
    assert.equal(synced.syncedAt, "2026-12-11T12:00:00.000Z");
    assert.equal(synced.snapshot.length, 64);

    const node = createNodeServer(data);
    const port = await listen(node);
    try {
      const health = await fetch(`http://127.0.0.1:${port}/health`);
      const status = await health.json();
      assert.equal(health.status, 200);
      assert.equal(status.ok, true);
      assert.equal(status.snapshot, synced.snapshot);
      assert.equal(status.syncedAt, "2026-12-11T12:00:00.000Z");
      const page = await fetch(`http://127.0.0.1:${port}/api/v1`);
      assert.equal(await page.text(), body);
      assert.match(page.headers.get("cache-control") ?? "", /max-age=3600/);
      const missing = await fetch(`http://127.0.0.1:${port}/api/v1/missing`);
      assert.equal(missing.status, 404);
      assert.equal((missing.headers.get("content-type") ?? "").includes("application/json"), false);
      assert.equal(missing.headers.get("cache-control"), null);

      writeFileSync(path.join(peerRoot, "api/v1/index.json"), '{"tampered":true}\n');
      await assert.rejects(() => syncFromPeer({ peer: peerBase, dataDir: data }), /failed verification/);
      const after = await fetch(`http://127.0.0.1:${port}/health`);
      const still = await after.json();
      assert.equal(still.snapshot, synced.snapshot);
      assert.equal(await (await fetch(`http://127.0.0.1:${port}/api/v1`)).text(), body);
    } finally {
      node.close();
    }
  } finally {
    peer.close();
  }
});
