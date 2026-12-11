# Running a Beehive node

A node keeps a copy of the public export and serves it. Buzzy, or any other reader, can use that copy. The node does not collect accounts, visitor logs, or telemetry.

The first data a node carries is the JSON export this repository already writes to `out/`. Signing is not part of this yet. The check is the SHA-256 list in `bundle-manifest.json`.

## What the program does

`node/beehive-node.mjs` has two commands.

- `sync` reads `BEEHIVE_PEER_URL`, downloads `bundle-manifest.json` and every file it names, and checks each SHA-256. Redirects are refused. A file over 32 MB, or a snapshot over 400 MB, is refused. If the check passes, the new snapshot replaces the live one by an atomic symlink swap. If the check fails, the live snapshot stays.
- `serve` reads the live snapshot. `GET /health` returns the snapshot hash (the SHA-256 of the manifest bytes) and the manifest `syncedAt`. Other paths serve the export. A missing path is plain text, not JSON, and is not cached. A found file is cached for one hour.

The peer URL must be `https`, with no username or password. Tests on this machine may set `BEEHIVE_ALLOW_INSECURE=1` for `http://127.0.0.1` only.

## Docker

From the repository root, with a peer you have chosen:

```
export BEEHIVE_PEER_URL=https://peer.example/out/
docker compose -f node/compose.yaml up --build
```

The compose file syncs from `BEEHIVE_PEER_URL`, then serves on port 8080. The snapshot stays in the `beehive-data` volume.

Or run the two steps yourself:

```
docker build -f node/Dockerfile -t beehive-node .
docker run --rm -e BEEHIVE_PEER_URL -v beehive-data:/var/lib/beehive beehive-node node node/beehive-node.mjs sync
docker run --rm -p 8080:8080 -v beehive-data:/var/lib/beehive beehive-node
```

`GET /health` looks like:

```
{"ok":true,"snapshot":"<sha256>","syncedAt":"<time>"}
```

No personal data is stored. The process does not log requests.
