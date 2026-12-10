# Security policy

## Supported versions

Fixes are made for the latest release and published as a new release. Older releases are not patched: update to the latest one.

| Version                             | Supported                                    |
| ----------------------------------- | -------------------------------------------- |
| The latest release (`latest`)       | Yes                                          |
| Older releases                      | No                                           |
| `edge` and `sha-<commit>` from main | Fixed by the next commit; not for production |

## Reporting a vulnerability

Please do not open a public issue for a vulnerability, and do not describe it in a pull request.

Report it privately with GitHub's form: <https://github.com/Mistral-valaise/open-skribbl/security/advisories/new> (in the repository: **Security → Report a vulnerability**). Only the maintainers can read the report.

Helpful in a report:

- the version or image digest you looked at, and how the instance was configured;
- what an attacker can do, and what they need for it (a player in the room, network access, a crafted message);
- the steps or the messages that show it.

Kritzel is maintained by volunteers. You can expect a first answer within a week. If the report is confirmed, a fix is prepared in a private advisory, released, and the advisory is published with credit to you unless you prefer otherwise.

## What counts

Kritzel keeps no accounts and stores nothing beyond the life of a room, so the interesting questions are: can a participant read what `viewFor` hides from them (the word, custom word lists, session tokens), act as another participant or as the host, bypass origin or proxy boundaries, crash or stall the server for others, or get a browser to run script or contact another host.

Not vulnerabilities of this project: a missing TLS setup or external DDoS mitigation in front of your own instance (see [the hosting guide](docs/HOSTING.md)), and findings that need a compromised browser or operating system.

## Threat model and built-in hardening

Kritzel is designed to be exposed behind a TLS-terminating reverse proxy to unauthenticated internet participants ([spec 014](docs/specs/014-security-and-resilience.md)):

- **Cross-site WebSocket hijacking (CSWSH) and origin checks:** `/ws` validates the `Origin` header before switching protocols. By default it enforces same-origin matching against the effective `Host` header; operators may pin an explicit `ALLOWED_ORIGINS` allowlist (which also disables absent-`Origin` connections unless `ALLOW_ABSENT_ORIGIN=true`).
- **Reverse-proxy boundary:** `X-Forwarded-For`, `X-Forwarded-Host` and `X-Forwarded-Proto` are honoured only when `TRUST_PROXY` trusts the immediate peer address. Set `TRUST_PROXY` to your proxy's IP or CIDR (for example `172.18.0.0/16`) rather than `true` whenever possible so clients cannot forge forwarded headers.
- **Connection, handshake and backpressure limits:** Global (`MAX_WS_CONNECTIONS`, default `2000`) and per-IP (`MAX_WS_CONNECTIONS_PER_IP`, default `32`) upgrade caps prevent connection floods. Unjoined sockets are closed after `PRE_JOIN_TIMEOUT_MS` (`10 s`), half-open sockets are reaped by server-initiated `ping`/`pong` heartbeats (`HEARTBEAT_INTERVAL_MS`, `30 s`), and slow consumers whose outbound `bufferedAmount` exceeds `MAX_BUFFERED_BYTES` (`1 MiB`) are evicted immediately.
- **Per-message and HTTP rate limits:** Every WebSocket message class (`draw.op`, `chat.send`, `gallery.get`, `settings.update`, `like.set`, `reaction.send` and game control) and the room HTTP endpoints (`POST /api/rooms`, `GET /api/rooms/:code`, `POST /api/telemetry`) enforce rate limits with bounded TTL/LRU bucket eviction.
- **Unpredictable room codes and memory budgets:** Room codes are generated with `crypto.randomInt`. Each room caps retained gallery points (`500,000`), full-drawing gallery turns (`60`) and kicked client identifiers (`256`), compacting oldest turn drawings while keeping metadata and scores intact.
- **Privacy and headers:** HTTP responses set a same-origin `Content-Security-Policy` (including `frame-ancestors 'none'` and `form-action 'self'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and a restrictive `Permissions-Policy`. Logs carry room codes and counts only — never words, custom words, chat text, nicknames or session tokens.

## How releases are protected

Every released image was tested, scanned for known vulnerabilities and signed as exactly the digest that is published; the hosting guide shows how to [verify the signature](docs/HOSTING.md#verifying-the-signature). Dependencies, the code and the released image are checked again every week ([spec 017](docs/specs/017-release-and-supply-chain.md)).
