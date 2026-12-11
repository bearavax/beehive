# Design: static pages, language in the path, signed bundles

Language lives in the path: `/en`, `/mi`, and `/bi`. `/` redirects from the `beehive-reo` cookie, then the first `Accept-Language` tag, then `/bi`. An old `?reo=` link redirects to that path.

## Why the pages stay dynamic

A production build with a static language layout was measured on Next.js 15.5.29. The home document (`/en`) contained 245 inline scripts and no nonce. It also contained 9 parser-inserted `<script src="/_next/static/...">` tags and no inline event handlers. The same count, 245, was on `/mi` and `/bi`. Shorter pages had 7 inline scripts.

Hashing those inline scripts is possible. The home page's `script-src` hash list alone is 13,264 characters, and each page's flight data hashes differ. That is not a policy Next emits.

Two further facts keep the nonce:

- `strict-dynamic` ignores `'self'`. The 9 chunk tags are parser-inserted and have no nonce, so a hash policy that keeps `strict-dynamic` would block them. The page would not hydrate.
- Next's experimental `sri` hashes external JavaScript files only. It does not hash the inline `self.__next_f.push` bootstrap. The documented SRI policy, `script-src 'self'`, blocks those inline scripts. SRI is webpack-only and does not cover this case.

A `<meta>` policy was not added. A second Content-Security-Policy is enforced together with the nonce policy. The language layout stays `force-dynamic`. `npm run build` fails if `.next/server/app/en.html`, `mi.html`, or `bi.html` exists.

The root layout reads `x-beehive-lang` from the middleware so `<html lang>` is `mi` on `/mi` and `en` on `/en` and `/bi`. It does not set a nonce attribute on `<html>`.

Paths the middleware matcher skips (`/_next/static`, images, and real asset extensions) get a separate `script-src 'self'` policy from `next.config`. That policy is not attached to HTML. Prefetch requests still pass through middleware. Skipping them on Next.js 15.5.29 returned 500.

## What this build writes

`npm run build` writes the public read API to `out/` by calling the same route handlers the dynamic deployment serves:

- `out/api/v1/index.json` is `GET /api/v1`
- collection files are the default page (`limit` 50, `offset` 0), and `offset/<n>.json` is the next page
- `items/<id>.json` is one record, including a decision's numeric Mātai report id when it has one
- `items/<id>/votes.json` is `GET /api/v1/decisions/<id>/votes`

`out/bundle-manifest.json` lists each file with a SHA-256 hex digest. `signed` is false. There is no minisign or cosign signature, and no private key in this repo. `npm run api:check` fails if a file differs from a fresh handler call, if a hash does not match, or if any object key is `access` or `payment`.

The route handlers stay in place. `output: "export"` is not set, because that mode drops route handlers and would publish the unhashed HTML above. `vercel.json` still builds the dynamic app.

Council text stays untrusted input. A community plug-in still runs outside this process and only hands back JSON that cites a real decision id.

## Serving a mirror

`out/` is a directory of JSON files. A mirror can serve it with no application server. JSON responses need a JSON content type. The public API already sends `Access-Control-Allow-Origin: *` and `X-Content-Type-Options: nosniff`. Collection files can be cached for an hour. Item files use the same rule. Do not send a cookie, and do not redirect an unknown language onto these paths.

Caddy:

```
:8080 {
	root * /var/www/beehive/out
	encode gzip
	header {
		X-Content-Type-Options nosniff
		Access-Control-Allow-Origin *
		Access-Control-Allow-Methods "GET, HEAD, OPTIONS"
	}
	# Cache and JSON type only when the file was found. A 404 stays plain text.
	@api200 {
		path /api/v1 /api/v1/*
		status 200
	}
	header @api200 Content-Type "application/json; charset=utf-8"
	header @api200 Cache-Control "public, max-age=3600"
	header @api200 X-Content-Type-Options nosniff
	header @api200 Access-Control-Allow-Origin *
	header @api200 Access-Control-Allow-Methods "GET, HEAD, OPTIONS"
	handle_errors {
		@missing expression {http.error.status_code} == 404
		handle @missing {
			header Content-Type "text/plain; charset=utf-8"
			respond "not found" 404
		}
	}
	@index path /api/v1
	rewrite @index /api/v1/index.json
	@decisionVotes path_regexp dv ^/api/v1/decisions/([^/]+)/votes$
	rewrite @decisionVotes /api/v1/decisions/items/{re.dv.1}/votes.json
	@decision path_regexp d ^/api/v1/decisions/([^/]+)$
	rewrite @decision /api/v1/decisions/items/{re.d.1}.json
	@memberVotes path_regexp mv ^/api/v1/members/([^/]+)/votes$
	rewrite @memberVotes /api/v1/members/items/{re.mv.1}/votes.json
	@member path_regexp m ^/api/v1/members/([^/]+)$
	rewrite @member /api/v1/members/items/{re.m.1}.json
	@collection path_regexp c ^/api/v1/(decisions|members|issues|committees|meetings)$
	rewrite @collection /api/v1/{re.c.1}.json
	@one path_regexp one ^/api/v1/(issues|committees|meetings)/([^/]+)$
	rewrite @one /api/v1/{re.one.1}/items/{re.one.2}.json
	file_server
}
```

nginx, in `deploy/mirror/nginx.conf`. CI starts this file. `break` keeps the rewrite inside the location. `last` searched the location again and turned `index.json` into `index.json.json`, which returned 500 for `/api/v1`, `/api/v1/decisions`, and `decisions.json`. A location that sets its own `add_header` does not inherit the server headers, so nosniff and CORS are repeated inside `location /api/v1`. The collection pattern is `^/api/v1/([^/.]+)$` so a path that already ends in `.json` is not rewritten.

`$beehive_cache` is `public, max-age=3600` only when the status is 200, and empty otherwise, so a 404 is not cached. `default_type` is `text/plain`, so a missing path is not an empty JSON body.

```
map $status $beehive_cache {
	200 "public, max-age=3600";
	default "";
}

server {
	listen 127.0.0.1:18088;
	root /var/www/beehive/out;
	add_header X-Content-Type-Options nosniff always;
	add_header Access-Control-Allow-Origin * always;
	add_header Access-Control-Allow-Methods "GET, HEAD, OPTIONS" always;

	location /api/v1 {
		default_type text/plain;
		add_header X-Content-Type-Options nosniff always;
		add_header Access-Control-Allow-Origin * always;
		add_header Access-Control-Allow-Methods "GET, HEAD, OPTIONS" always;
		add_header Cache-Control $beehive_cache always;

		rewrite ^/api/v1$ /api/v1/index.json break;
		rewrite ^/api/v1/decisions/([^/]+)/votes$ /api/v1/decisions/items/$1/votes.json break;
		rewrite ^/api/v1/decisions/([^/]+)$ /api/v1/decisions/items/$1.json break;
		rewrite ^/api/v1/members/([^/]+)/votes$ /api/v1/members/items/$1/votes.json break;
		rewrite ^/api/v1/members/([^/]+)$ /api/v1/members/items/$1.json break;
		rewrite ^/api/v1/issues/([^/]+)$ /api/v1/issues/items/$1.json break;
		rewrite ^/api/v1/committees/([^/]+)$ /api/v1/committees/items/$1.json break;
		rewrite ^/api/v1/meetings/([^/]+)$ /api/v1/meetings/items/$1.json break;
		rewrite ^/api/v1/([^/.]+)$ /api/v1/$1.json break;
	}
}
```

Offset pages stay at `offset/<n>.json` and do not need a rewrite.

## Still not built

1. A strict hash CSP for the pages, which waits on a Next.js bootstrap that can run under `strict-dynamic` without a per-request nonce.
2. A signature over the manifest. Bear holds that key. Do not invent one.
3. Bundle version and hashes on each page. The sync time is already on the home page and the methodology page.
4. `SOURCE_DATE_EPOCH`. The Next build is not claimed to be reproducible yet. CI uses Node 22.
