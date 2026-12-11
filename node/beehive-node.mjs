/**
 * A community node: fetch a Beehive export from one peer, verify it, and serve it.
 * No telemetry. No accounts. Request lines are not logged.
 */
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { verifyExport } from "../scripts/verify-export.mjs";

const FILE_CAP = 32 * 1024 * 1024;
const TOTAL_CAP = 400 * 1024 * 1024;

export function dataDir() {
  return path.resolve(process.env.BEEHIVE_DATA ?? path.join("node", "data"));
}

export function peerUrl() {
  const raw = process.env.BEEHIVE_PEER_URL?.trim();
  if (!raw) throw new Error("BEEHIVE_PEER_URL is required");
  const url = new URL(raw);
  assertPeer(url);
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url;
}

function assertPeer(url) {
  if (url.username || url.password) throw new Error("peer URL must not carry userinfo");
  const allowHttp = process.env.BEEHIVE_ALLOW_INSECURE === "1" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
  if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:")) {
    throw new Error("peer URL must be https");
  }
}

export async function syncFromPeer(options = {}) {
  const peer = options.peer ?? peerUrl();
  assertPeer(peer);
  const root = options.dataDir ?? dataDir();
  const manifestUrl = new URL("bundle-manifest.json", peer);
  const manifestBytes = await getBytes(manifestUrl, FILE_CAP);
  let manifest;
  try {
    manifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    throw new Error("peer manifest is not JSON");
  }
  if (!manifest || !Array.isArray(manifest.files)) throw new Error("peer manifest has no files array");

  const snapshot = createHash("sha256").update(manifestBytes).digest("hex");
  const staging = path.join(root, "staging", snapshot);
  await rm(staging, { recursive: true, force: true });
  await mkdir(staging, { recursive: true });
  await writeFile(path.join(staging, "bundle-manifest.json"), manifestBytes);

  let total = manifestBytes.byteLength;
  for (const file of manifest.files) {
    if (!file || typeof file.path !== "string" || file.path.includes("..") || path.isAbsolute(file.path)) {
      throw new Error("peer manifest has an unsafe path");
    }
    const bytes = await getBytes(new URL(file.path, peer), FILE_CAP);
    total += bytes.byteLength;
    if (total > TOTAL_CAP) throw new Error("peer snapshot is over the size cap");
    const target = path.join(staging, file.path);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
  }

  const verified = await verifyExport(staging);
  if (!verified.ok) {
    await rm(staging, { recursive: true, force: true });
    throw new Error(`peer snapshot failed verification: ${verified.errors.join("; ")}`);
  }

  const snapshots = path.join(root, "snapshots");
  await mkdir(snapshots, { recursive: true });
  const published = path.join(snapshots, snapshot);
  await rm(published, { recursive: true, force: true });
  await rename(staging, published);
  await swapCurrent(root, snapshot);
  return { snapshot, syncedAt: verified.syncedAt };
}

async function swapCurrent(root, snapshot) {
  const link = path.join(root, "current");
  const next = path.join(root, `current.${process.pid}.${Date.now()}`);
  await symlink(path.join("snapshots", snapshot), next);
  await rename(next, link);
}

export function resolveSnapshotPath(pathname) {
  const clean = pathname.split("?")[0] ?? "/";
  if (clean === "/health") return null;
  const rewritten = rewriteApi(clean);
  if (!rewritten || rewritten.includes("..")) return null;
  return rewritten.replace(/^\/+/, "");
}

function rewriteApi(pathname) {
  if (pathname === "/bundle-manifest.json") return pathname;
  if (pathname === "/api/v1") return "/api/v1/index.json";
  const routes = [
    [/^\/api\/v1\/decisions\/([^/]+)\/votes$/, "/api/v1/decisions/items/$1/votes.json"],
    [/^\/api\/v1\/decisions\/([^/]+)$/, "/api/v1/decisions/items/$1.json"],
    [/^\/api\/v1\/members\/([^/]+)\/votes$/, "/api/v1/members/items/$1/votes.json"],
    [/^\/api\/v1\/members\/([^/]+)$/, "/api/v1/members/items/$1.json"],
    [/^\/api\/v1\/issues\/([^/]+)$/, "/api/v1/issues/items/$1.json"],
    [/^\/api\/v1\/committees\/([^/]+)$/, "/api/v1/committees/items/$1.json"],
    [/^\/api\/v1\/meetings\/([^/]+)$/, "/api/v1/meetings/items/$1.json"],
    [/^\/api\/v1\/([^/.]+)$/, "/api/v1/$1.json"],
  ];
  for (const [pattern, target] of routes) {
    if (pattern.test(pathname)) return pathname.replace(pattern, target);
  }
  if (pathname.startsWith("/api/v1/") && pathname.endsWith(".json")) return pathname;
  return null;
}

export function createNodeServer(root) {
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/health") {
      health(root)
        .then((body) => send(res, body.ok ? 200 : 503, "application/json; charset=utf-8", JSON.stringify(body)))
        .catch(() => send(res, 503, "text/plain; charset=utf-8", "not ready"));
      return;
    }
    const rel = resolveSnapshotPath(url.pathname);
    if (!rel) {
      send(res, 404, "text/plain; charset=utf-8", "not found");
      return;
    }
    const full = path.resolve(path.join(root, "current", rel));
    const current = path.resolve(path.join(root, "current"));
    if (full !== current && !full.startsWith(`${current}${path.sep}`)) {
      send(res, 404, "text/plain; charset=utf-8", "not found");
      return;
    }
    const stream = createReadStream(full);
    stream.on("error", () => {
      if (!res.headersSent) send(res, 404, "text/plain; charset=utf-8", "not found");
    });
    stream.on("open", () => {
      res.writeHead(200, {
        "content-type": full.endsWith(".json") ? "application/json; charset=utf-8" : "application/octet-stream",
        "cache-control": "public, max-age=3600",
        "x-content-type-options": "nosniff",
        "access-control-allow-origin": "*",
      });
    });
    stream.pipe(res);
  });
}

async function health(root) {
  try {
    const result = await verifyExport(path.join(root, "current"));
    if (!result.ok) return { ok: false, snapshot: null, syncedAt: null };
    return { ok: true, snapshot: result.snapshot, syncedAt: result.syncedAt };
  } catch {
    return { ok: false, snapshot: null, syncedAt: null };
  }
}

function send(res, status, type, body) {
  const headers = { "content-type": type, "x-content-type-options": "nosniff" };
  if (status === 200) headers["cache-control"] = "public, max-age=3600";
  res.writeHead(status, headers);
  res.end(body);
}

async function getBytes(url, cap) {
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  if (!response.ok || !response.body) throw new Error(`peer ${response.status} for ${url.pathname}`);
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > cap) {
      await reader.cancel();
      throw new Error(`peer file over cap ${url.pathname}`);
    }
    chunks.push(value);
  }
  const bytes = Buffer.allocUnsafe(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

async function main() {
  const command = process.argv[2] ?? "serve";
  if (command === "sync") {
    const result = await syncFromPeer();
    console.log(`synced ${result.snapshot}`);
    return;
  }
  if (command === "serve") {
    if (process.env.BEEHIVE_PEER_URL) {
      const result = await syncFromPeer();
      console.log(`synced ${result.snapshot}`);
    }
    const port = Number(process.env.BEEHIVE_PORT ?? "8080");
    const server = createNodeServer(dataDir());
    server.listen(port, "0.0.0.0");
    return;
  }
  console.error("Usage: node node/beehive-node.mjs <sync|serve>");
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
