# Deployment

This page is about running your app on your own server, with `next start`, a standalone build, or a container. Vercel and other managed platforms [are not tested](limitations.md#not-tested).

An app without a `route.go` needs nothing special. With Go routes, `next build` also compiles a Go program. Next.js starts it by itself, so you still run one command.

## Build

The build machine needs Node.js and [a supported Go version](#go-versions-and-security-fixes).

```bash
npm ci
npm run build
```

- With another package manager, also install exactly what is in the lockfile: `pnpm install --frozen-lockfile`, `bun install --frozen-lockfile`, `yarn install --immutable`, or `yarn install --frozen-lockfile` with Yarn 1.
- **Build on the system that you deploy to.** The Go program only runs on the system and the processor type of the build machine. A build from a Mac does not run on a Linux server.
- Next.js does not download Go modules. `withNextBridge` runs `go mod download` in each `next build`, so you do not have to. Run it yourself only to keep the modules in a cache.
- The first build also compiles the small program that reads your routes, and downloads its modules. For a build without a network, run this earlier: `go -C node_modules/next-go-bridge/go-scanner mod download`.
- Install the packages before you run any `go` command. The Go SDK is in `node_modules`, and `go.mod` points to it.
- Next.js compiles without cgo. Choose Go modules that work without it.
- If your CI checks the types without a build, run `npx next typegen` before `npx tsc --noEmit`.

## Run

```bash
npm run start
```

The server does not need Go. Copy the whole app with `node_modules` and `.next`, and keep the permissions of the files. If the Go program is not allowed to run, every Go route answers with status 500.

Environment variables and `.env` files reach your Go handlers, through `os.Getenv`, as they reach `process.env`.

### The address of the app

In a Server Component or Server Action, `api` sends HTTP requests [to your own app](calling-routes.md#on-the-server), at `http://127.0.0.1:$PORT`. This works if the app listens on `127.0.0.1`, or on all addresses.

If it listens only on another address, for example because `HOSTNAME` is set to one, these calls fail with `NETWORK_ERROR`. Do one of these:

- Set `HOSTNAME=0.0.0.0` for a standalone server, or leave out `-H` for `next start`.
- Set `NEXT_BRIDGE_URL` to the address, such as `http://10.0.0.5:3000`. Leave out the `basePath`.

The server reads `NEXT_BRIDGE_URL` when it runs, so you do not have to build again. The cookies of your visitors are sent to this address. Use only an address of your own app.

## Standalone

With `output: "standalone"` in your Next.js config, `next build` collects what the server needs in `.next/standalone`, with the Go program. Two folders are missing, and you copy them yourself:

```bash
cp -R .next/static .next/standalone/.next/static
cp -R public .next/standalone/public # if your app has this folder
HOSTNAME=0.0.0.0 PORT=3000 node .next/standalone/server.js
```

- You can move the folder to another machine of the same kind. It needs Node.js, but no Go and no `npm install`.
- In a monorepo, `server.js` is in a subfolder, with the path of your app. Copy the two folders next to it.
- **Next.js also copies your `.env` files into this folder.** Do not publish it, or an image with it, if they contain secrets.

The tests of this guide run its Go examples from such a build, in another folder and without Go.

## Docker

> [!NOTE]
> The tests build this image on Linux (amd64) for a new Next.js app, and call its routes [through nginx and Caddy](#behind-a-reverse-proxy). Test it with your own app before you depend on it.

It needs `output: "standalone"`:

<!-- source: docker/Dockerfile -->
```dockerfile
FROM node:22-bookworm AS build
COPY --from=golang:1.27.5-bookworm /usr/local/go /usr/local/go
ENV PATH="/usr/local/go/bin:$PATH"
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
# The Go modules of the app and of next-bridge stay in the cache until these files change.
COPY go.mod go.sum ./
RUN go mod download && go -C node_modules/next-go-bridge/go-scanner mod download
COPY . .
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
# Docker sets HOSTNAME to the ID of the container. The app would then not listen on 127.0.0.1.
ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/public ./public
USER node
EXPOSE 3000
CMD ["node", "server.js"]
```

Add a `.dockerignore`, so that files of your computer do not get into the image:

<!-- source: docker/.dockerignore -->
```text
node_modules
.next
.next-bridge
.git
.env*
```

- With another package manager, install it in the image first, unless the image has it. Then replace `package-lock.json` with its lockfile, and the two `npm` commands. With Yarn 2 or later, copy `.yarnrc.yml` too, and with pnpm `pnpm-workspace.yaml`, if your app has it.
- Build the image for the processor type of the server, for example with `docker build --platform linux/amd64`.
- Without a `public` folder, remove its line.
- Pass secrets when you start the container, and not in the image.

### Alpine Linux

For an image with Alpine Linux, replace these three lines of the `Dockerfile`. Both stages must use Alpine Linux, because Next.js installs other files for it. The tests also build and call this image.

<!-- source: docker/alpine.diff -->
```diff
-FROM node:22-bookworm AS build
-COPY --from=golang:1.27.5-bookworm /usr/local/go /usr/local/go
+FROM node:22-alpine AS build
+COPY --from=golang:1.27.5-alpine /usr/local/go /usr/local/go

-FROM node:22-bookworm-slim
+FROM node:22-alpine
```

## Behind a reverse proxy

The tests call an app through nginx and through Caddy with these configurations. They cover JSON, streams, uploads, and downloads.

### Caddy

[Caddy](https://caddyserver.com) 2.11 gets a certificate for your domain by itself, and needs no settings for next-bridge. The tests use HTTPS here, also with HTTP/2 in Chromium, and with a login whose cookie is `Secure`:

<!-- source: docker/Caddyfile -->
```caddyfile
example.com {
	# The address of the app. Here, "app" is the name of its container.
	reverse_proxy app:3000
}
```

If Caddy runs on the same machine as the app, and not in a container, use `127.0.0.1:3000`. Caddy has no limit for uploads, so the [limits of the route](files.md#size-limits) apply.

### nginx

This is for nginx 1.30, without HTTPS:

<!-- source: docker/nginx.conf -->
```nginx
server {
  listen 80;
  # The largest upload. Without this line, it is 1 MB.
  client_max_body_size 10m;

  location / {
    # The address of the app. Here, "app" is the name of its container.
    proxy_pass http://app:3000;
    # nginx before 1.29.7 uses HTTP/1.0 without this line.
    proxy_http_version 1.1;
    # With the port. $host would leave it out.
    proxy_set_header Host $http_host;
  }
}
```

If nginx runs on the same machine as the app, and not in a container, use `http://127.0.0.1:3000`.

### Other proxies

No other proxy is tested, but these points apply to every one:

- **Use HTTP/1.1 or later to reach Next.js.** With HTTP/1.0, a broken download [looks complete](files.md#when-a-download-fails).
- **Do not buffer streams.** next-bridge sends `X-Accel-Buffering: no` and `Cache-Control: no-cache, no-transform`. nginx and Caddy need no setting for it. If chunks still arrive all at once, turn off buffering and compression for the route.
- **Allow time for the first chunk.** The [signs of life](streaming.md#timeouts-and-proxies) of a stream start after it, every 15 seconds. The timeout of the proxy must be longer than that. In nginx, it is `proxy_read_timeout`, 60 seconds by default.
- **Pass the `Host` header on, with its port.** Browsers that do not send `Sec-Fetch-Site` are checked by comparing `Origin` with `Host`. With another `Host`, their `POST` requests fail with `CROSS_ORIGIN_REQUEST`.
- **Allow your largest upload.** Many proxies have a limit of their own, besides the [limits of the route](files.md#size-limits). Such a proxy refuses a larger upload itself, so the call fails with `INVALID_RESPONSE` or `NETWORK_ERROR` instead of `PAYLOAD_TOO_LARGE`.

When `next start` is asked to stop, it waits for open streams, and [their handlers are not told](limitations.md#streaming).

## Go versions and security fixes

The Go team fixes security problems only in the two newest major versions. On 2026-12-23, [these](https://go.dev/doc/devel/release) were:

| Go | Newest patch |
|---|---|
| 1.27 | 1.27.5 |
| 1.26 | 1.26.12 |

next-bridge needs Go 1.26 or later. Next.js alone accepts older versions, which no longer get fixes.

**The compiled program contains the standard library of the Go version that built it.** That includes the code for HTTP, JSON, and encryption. So after a new patch:

1. Install the patch on the build machine, or change the version in your `Dockerfile`.
2. Build and deploy again. Updating Go on the server changes nothing.

`next build` stops if Go is older than 1.26. It prints a warning if a security patch is missing, but it only knows the patches from the time when your version of next-bridge was released.

### Check for known vulnerabilities

[govulncheck](https://go.dev/doc/security/vuln/) is the tool of the Go team for this. `govulncheck ./...` fails in an app with a folder such as `[id]`. Check the compiled program instead, after `next build`:

```bash
go run golang.org/x/vuln/cmd/govulncheck@latest -mode=binary .next/server/go-routes-*
```

This covers your code, its modules, and the standard library, exactly as you deploy them. The exit code is not 0 if it finds something, so you can use it in CI. Run it on a schedule too, because new problems are found in old code.

- To fix a problem in the standard library, build with a newer Go.
- To fix a problem in a module, run `go get module@version`, and build again.

govulncheck does not know the npm packages of your app. Use the audit command of your package manager for those, such as `npm audit`.
