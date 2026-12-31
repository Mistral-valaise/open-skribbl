# Hosting Kritzel

Kritzel is one container that listens on one port and keeps nothing on disk. Everything below is optional except a reverse proxy with TLS when you serve it beyond your own machine.

## Run it

Build the image from a checkout:

```bash
docker build -t kritzel .
```

```bash
docker run -d --name kritzel -p 3000:3000 kritzel
```

Open <http://localhost:3000>. Or use the compose file in the repository root:

```bash
docker compose up -d
```

Or skip the build and run a published image; [Published images](#published-images) says which tag to choose:

```bash
docker run -d --name kritzel -p 3000:3000 ghcr.io/mistral-valaise/open-skribbl:latest
```

The container runs as a non-root user and writes nothing, so `--read-only` and `--cap-drop ALL` work.

## Optional rollout controls

Rollout control is disabled unless `ADMIN_PORT` is set. Its listener defaults to loopback (`ADMIN_HOST=127.0.0.1`). When enabled, set `ADMIN_TOKEN` from a secret manager to a random URL-safe token of at least 32 characters. Clients must use an `Authorization: Bearer` header; never publish the control port to the internet or log the token.

For the Helm Argo CD drain gate, provision a Secret in the release namespace **before** enabling the gate or upgrading an existing deployment. It must contain the key `admin-token` with the same token format. Set `drainGate.existingSecret` to its name (not its contents) and retain `networkPolicy.enabled=true`. Both the game and PreSync Job reference the Secret. The hook sends authorization even to older images, which ignore the header; the upgraded game enforces it. The default chart keeps the gate disabled and requires no Secret. Keep the token unchanged across a drain-gated rollout; rotate in a separate coordinated maintenance window. No change is required for installations that never enable rollout control.

## Published images

Images are published to `ghcr.io/mistral-valaise/open-skribbl` for `linux/amd64` and `linux/arm64`. An image is built once per commit of `main`; every other tag is a second name for one of those builds, given after it passed its checks ([spec 017](specs/017-release-and-supply-chain.md)).

| Tag            | What it is                                                                                       | Use it for                                    |
| -------------- | ------------------------------------------------------------------------------------------------ | --------------------------------------------- |
| `latest`       | The last release. Tested, scanned and signed.                                                    | Running Kritzel                               |
| `X.Y.Z`        | One release, for example `1.0.0`. Never moves.                                                   | Pinning a version, rolling back               |
| `X.Y`          | The newest patch release of a minor version.                                                     | Following fixes without new features          |
| `edge`         | The last commit of `main` that passed the same tests and scan. Not a release.                    | Trying what comes next                        |
| `sha-<commit>` | The build of one commit of `main`. Never moves. It is pushed before its tests and scan have run. | Deployments that pin a commit, with its check |

Only an image that passed is signed. `latest`, a version and `edge` are set after signing; a `sha-<commit>` tag on its own says nothing about the checks, so verify its signature before relying on it.

A tag can be moved by whoever controls the registry; a digest cannot. To pin exactly what you verified, run the image by digest: `ghcr.io/mistral-valaise/open-skribbl@sha256:…`. Each [release](https://github.com/Mistral-valaise/open-skribbl/releases) states its digest.

### Verifying the signature

Images are signed with [cosign](https://docs.sigstore.dev/cosign/system_config/installation/) without a key: the signature names the workflow that made it and is recorded in a public log. With cosign 3 or newer:

```bash
IMAGE=ghcr.io/mistral-valaise/open-skribbl
DIGEST=$(docker buildx imagetools inspect "$IMAGE:latest" --format '{{.Manifest.Digest}}')

cosign verify "$IMAGE@$DIGEST" \
  --certificate-oidc-issuer https://token.actions.githubusercontent.com \
  --certificate-identity-regexp '^https://github\.com/Mistral-valaise/open-skribbl/\.github/workflows/release\.yml@refs/(heads/main|tags/v[0-9]+\.[0-9]+\.[0-9]+)$'
```

Written out for one image, the command is `cosign verify ghcr.io/mistral-valaise/open-skribbl@sha256:<digest>` with the same two options. It succeeds only if this repository's release workflow signed that digest, on `main` or on a version tag. A release is signed from both, so to accept releases only, end the expression with `@refs/tags/v[0-9]+\.[0-9]+\.[0-9]+$`.

The image also carries a software bill of materials and a build provenance record:

```bash
docker buildx imagetools inspect "$IMAGE@$DIGEST" --format '{{ json (index .SBOM "linux/amd64").SPDX }}'
gh attestation verify "oci://$IMAGE@$DIGEST" --repo Mistral-valaise/open-skribbl
```

The bill of materials lists what is in the image: the operating system packages and Node.js. The npm packages are compiled into the server bundle and the web app; they are the production dependencies in `pnpm-lock.yaml` at the commit of the image.

### Rolling back

A release never changes, so going back is running the version you had. Running games end, as with any restart.

```bash
docker rm -f kritzel
docker run -d --name kritzel -p 3000:3000 ghcr.io/mistral-valaise/open-skribbl:1.0.0
```

With Compose or a platform, set the image to the version or the digest instead of `latest` and deploy again. Rooms are not stored, so there is no data to migrate in either direction.

## Configuration

All variables are optional.

| Variable                    | Default                       | Meaning                                                                                                                                                      |
| --------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `PORT`                      | `3000`                        | Listening port                                                                                                                                               |
| `HOST`                      | `0.0.0.0`                     | Listening address                                                                                                                                            |
| `MAX_ROOMS`                 | `500`                         | Maximum number of live rooms                                                                                                                                 |
| `TRUST_PROXY`               | `false`                       | Behind a reverse proxy: the proxy's address or network (for example `172.18.0.0/16`), so only its forwarded addresses are believed; `true` believes anyone's |
| `ALLOWED_ORIGINS`           | unset (same-origin)           | Comma-separated `http://` or `https://` origins allowed to open `/ws`; when set, upgrades without an `Origin` header are also rejected unless overridden     |
| `ALLOW_ABSENT_ORIGIN`       | `true` (`false` if allowlist) | Whether `/ws` accepts upgrades without an `Origin` header (non-browser tools); set to `false` to require a browser `Origin` on every connection              |
| `MAX_WS_CONNECTIONS`        | `2000`                        | Maximum concurrent WebSocket connections across the process                                                                                                  |
| `MAX_WS_CONNECTIONS_PER_IP` | `32`                          | Maximum concurrent WebSocket connections per client IP                                                                                                       |
| `PRE_JOIN_TIMEOUT_MS`       | `10000`                       | Milliseconds a newly opened `/ws` socket has to send `join` before being closed                                                                              |
| `HEARTBEAT_INTERVAL_MS`     | `30000`                       | Milliseconds between server-initiated WebSocket `ping` frames used to reap half-open connections                                                             |
| `MAX_BUFFERED_BYTES`        | `1048576`                     | Outbound socket buffer ceiling (bytes) before a slow client is evicted                                                                                       |
| `LOG_LEVEL`                 | `info`                        | `debug`, `info`, `warn` or `error`                                                                                                                           |
| `TELEMETRY_ENABLED`         | `false`                       | Set to `true` to export metrics, traces and logs over OTLP/HTTP; see [Observability](#observability)                                                         |
| `RUM_ENABLED`               | `false`                       | Set to `true` to offer players the browser measurement switch and accept its reports; needs `TELEMETRY_ENABLED=true`                                         |

An invalid value stops the container at start-up with a message that names the variable.

## Security hardening

For public deployments ([spec 014](specs/014-security-and-resilience.md)):

- **Pin `ALLOWED_ORIGINS`:** Set `ALLOWED_ORIGINS=https://kritzel.example.com` so only browsers loaded from your exact origin can upgrade `/ws`. Setting `ALLOWED_ORIGINS` automatically rejects upgrades with no `Origin` header as well (set `ALLOW_ABSENT_ORIGIN=true` only if you run non-browser clients such as the synthetic traffic generator against the same endpoint).
- **Restrict `TRUST_PROXY` to your proxy CIDR:** Prefer `TRUST_PROXY=172.18.0.0/16` (or the exact proxy IP) over `TRUST_PROXY=true`. Untrusted peers cannot forge `X-Forwarded-For`, `X-Forwarded-Host` or `X-Forwarded-Proto` when a proxy list is configured.
- **Connection and memory budgets:** The server caps concurrent WebSockets (`MAX_WS_CONNECTIONS`, `MAX_WS_CONNECTIONS_PER_IP`), enforces a pre-join handshake timeout (`PRE_JOIN_TIMEOUT_MS`), reaps half-open sockets via `ping`/`pong` (`HEARTBEAT_INTERVAL_MS`), evicts slow consumers past `MAX_BUFFERED_BYTES`, rate-limits room creation/lookup and all WebSocket message classes, and bounds per-room gallery memory (`500,000` points and `60` full-drawing turns) and ban lists (`256` entries). Raise `MAX_WS_CONNECTIONS_PER_IP` only if many players share one corporate NAT or when running `pnpm loadtest` from one host.

## Reverse proxy

The proxy terminates TLS and forwards everything, including the WebSocket at `/ws`, to the container. Set `TRUST_PROXY=true` on Kritzel.

### Caddy

```
kritzel.example.com {
	reverse_proxy kritzel:3000
}
```

Caddy obtains the certificate and upgrades WebSockets on its own. CI plays a game through Caddy in front of the image on every change (with Caddy's own local certificate).

### nginx

```nginx
server {
    listen 443 ssl;
    http2 on;
    server_name kritzel.example.com;

    ssl_certificate     /etc/letsencrypt/live/kritzel.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/kritzel.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 1h;
    }
}
```

### Traefik (compose labels)

```yaml
services:
  kritzel:
    image: ghcr.io/mistral-valaise/open-skribbl:latest
    environment:
      TRUST_PROXY: 'true'
    labels:
      - traefik.enable=true
      - traefik.http.routers.kritzel.rule=Host(`kritzel.example.com`)
      - traefik.http.routers.kritzel.entrypoints=websecure
      - traefik.http.routers.kritzel.tls.certresolver=letsencrypt
      - traefik.http.services.kritzel.loadbalancer.server.port=3000
```

## Platforms

Kritzel needs a platform that runs a long-lived container and keeps WebSocket connections open. Run exactly **one instance**: rooms live in the memory of one process ([ADR 0001](adr/0001-single-process-in-memory-state.md)), so a second instance would not see the first one's rooms.

| Platform    | What to set                                                                                                                                                                                |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Fly.io**  | `fly launch` from the repository detects the Dockerfile. Internal port 3000, `TRUST_PROXY=true`, and in `fly.toml`: `auto_stop_machines = false`, `min_machines_running = 1`, one machine. |
| **Railway** | New project from the repository; it builds the Dockerfile. Add the variables `PORT=3000` and `TRUST_PROXY=true`, one replica.                                                              |
| **Render**  | New Web Service from the repository, runtime Docker, health check path `/healthz`, `TRUST_PROXY=true`, one instance. Free instances sleep when idle, which ends running games.             |

These three guides follow each platform's documented Docker workflow; they have not been run end to end as part of this repository's tests.

## Operations

- **Health:** `GET /healthz` answers `200 {"status":"ok"}`. The image has a matching `HEALTHCHECK`.
- **Logs:** one JSON object per line on stdout. They contain room codes and counts, never nicknames, chat text or words.
- **Updates:** pull the new image, or rebuild it, and restart. Running games end; players see "The server is restarting". To go back, see [Rolling back](#rolling-back).
- **Stopping:** on `SIGTERM` the server tells every participant and exits within seconds.
- **Privacy:** the app makes no request to any other host, sets no cookies, and stores nothing on the server beyond the life of a room.

## Observability

Telemetry is optional and off by default. Without it the server loads no telemetry code and opens no outbound connection. To export metrics, traces and logs to an OpenTelemetry collector over OTLP/HTTP, set:

```
TELEMETRY_ENABLED=true
OTEL_EXPORTER_OTLP_ENDPOINT=http://collector.example.internal:4318
```

The standard `OTEL_*` variables are honoured; gRPC export is not supported. This is the one case in which the server contacts another host, and only the one you name. Exported telemetry carries counts, durations and fixed label values, never nicknames, chat text, words, drawings or room codes. The health check does not depend on it, and a collector that is down never stops a game.

From a checkout, an optional Compose overlay starts the game with a collector, Prometheus, Loki, Tempo and Grafana, with dashboards and alert rules in place:

```bash
pnpm obs:up
```

Grafana is published on `127.0.0.1:3001` only, with a login. [OBSERVABILITY.md](OBSERVABILITY.md) describes every variable, metric, span and dashboard and the proposed service level objectives; [RUNBOOK.md](RUNBOOK.md) says what to do when an alert fires.

## Kubernetes and OpenShift

`docker run` is the way Kritzel is meant to be hosted. For a cluster there are two Helm charts: `deploy/helm/kritzel` (also published to `oci://ghcr.io/mistral-valaise/charts/kritzel`) installs the game alone, and `deploy/helm/kritzel-observability` installs the observability stack using official upstream charts. It runs exactly one replica of the game and needs nothing beyond a namespace. See [DEPLOYMENT-OPENSHIFT.md](DEPLOYMENT-OPENSHIFT.md).

## Capacity

Measured with `pnpm loadtest` against the image limited to 1 CPU and 512 MB (`docker run --cpus 1 --memory 512m`): 30 rooms with 8 players each, every room in a running game for 60 s, drawers sending about ten drawing messages per second and guessers chatting.

| Result                   | Value                                                                   |
| ------------------------ | ----------------------------------------------------------------------- |
| Drawing messages relayed | 126,140 of 126,140                                                      |
| Relay latency            | median 1 ms, 95th percentile 2 ms, 99th percentile 3 ms, maximum 128 ms |
| Dropped connections      | 0                                                                       |
| Memory after the run     | 41 MiB                                                                  |

The client and the server ran on the same machine, so the latency excludes real network delay. A human drawer sends up to about 30 messages per second, three times the simulated rate.
