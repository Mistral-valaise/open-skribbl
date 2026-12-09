# 014 — Security and resilience

|           |             |
| --------- | ----------- |
| Status    | Implemented |
| Milestone | M8          |

## Intent

A self-hosted party game exposed on the public internet must withstand hostile browsers, scripted floods, slow or half-open sockets and runaway room state without losing isolation between rooms or leaking player secrets. Transport checks, connection limits, rate limits and memory budgets belong in the server and shared rules by default, with no external service required.

## Behaviour

- Every WebSocket upgrade to `/ws` is checked against the request's origin before switching protocols. Cross-site browser upgrades are refused with HTTP `403`, and operators can pin an explicit `ALLOWED_ORIGINS` allowlist.
- Proxy headers (`X-Forwarded-For`, `X-Forwarded-Host`, `X-Forwarded-Proto`) are honoured only when `TRUST_PROXY` trusts the connecting peer; forged headers from untrusted clients are ignored.
- Global and per-address WebSocket connection ceilings stop a single host or a flood of idle sockets from exhausting server resources. Sockets that never send `join` are closed after a short handshake timeout, unresponsive half-open sockets are reaped by a periodic `ping`/`pong` heartbeat, and slow consumers whose outbound write buffer grows past the backpressure limit are evicted instead of accumulating unbounded memory.
- Every WebSocket message class (drawing, chat, gallery queries, settings updates, likes, reactions and control commands) and the room lookup HTTP endpoint (`GET /api/rooms/:code`) are rate-limited. Per-address HTTP rate-limit tables evict idle entries by TTL and LRU instead of wiping all buckets at once.
- Room codes are generated with a cryptographically secure, unbiased integer generator (`crypto.randomInt`).
- Per-room memory budgets bound retained gallery drawings and kicked client identifiers in the pure game reducer so long or adversarial games cannot grow memory without limit, while preserving turn metadata, rankings and scores. Stroke point batching avoids quadratic copying while preserving reducer purity and immutability.
- Every HTTP response carries hardened security headers, and player secrets (words, custom words, chat messages, guesses, nicknames, room passwords, password hashes and session tokens) never appear in server logs, HTTP responses or unauthorised WebSocket views.
- Hosts can optionally protect a room with a password (`room.password.set`) or lock the room against new joins (`room.lock`) in either the lobby or an active game. Valid non-revoked reconnect tokens retain their seat across locks and passwords, while kicked clients can never bypass them. Password attempts are rate-limited per IP and room, and host migration preserves lock/password settings and safely resumes paused games if the host leaves.

## Rules

### Configuration

All variables are optional; invalid values stop start-up with a `ConfigError` naming the variable.

| Variable                    | Default                       | Range / values                                                              | Meaning                                                                                                                        |
| --------------------------- | ----------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `ALLOWED_ORIGINS`           | unset (same-origin)           | Comma-separated `http://` or `https://` origins without path/query/fragment | Explicit WebSocket `Origin` allowlist; when unset, `Origin` must match the effective request host                              |
| `ALLOW_ABSENT_ORIGIN`       | `true` (`false` if allowlist) | `true` or `false`                                                           | Whether `/ws` accepts upgrades without an `Origin` header (non-browser clients); defaults strict when `ALLOWED_ORIGINS` is set |
| `MAX_WS_CONNECTIONS`        | `2000`                        | `1` – `100000`                                                              | Global concurrent WebSocket connection limit                                                                                   |
| `MAX_WS_CONNECTIONS_PER_IP` | `32`                          | `1` – `10000`                                                               | Concurrent WebSocket connection limit per client IP                                                                            |
| `PRE_JOIN_TIMEOUT_MS`       | `10000`                       | `1000` – `120000`                                                           | Milliseconds a newly opened `/ws` socket has to send a valid `join` before being closed (`1008`)                               |
| `HEARTBEAT_INTERVAL_MS`     | `30000`                       | `1000` – `300000`                                                           | Milliseconds between server-initiated WebSocket `ping` frames; missing `pong` terminates the socket                            |
| `MAX_BUFFERED_BYTES`        | `1048576`                     | `4096` – `67108864`                                                         | Outbound `socket.bufferedAmount` ceiling before a slow client is terminated                                                    |

### Origin and proxy validation

- When `Origin` is absent: allowed only when `ALLOW_ABSENT_ORIGIN` resolves to `true`; otherwise rejected with HTTP `403`.
- When `Origin` is present: must parse as an `http:` or `https:` URL (values such as `null` or malformed strings are rejected with HTTP `403`).
  - If `ALLOWED_ORIGINS` is non-empty, the parsed `origin` must exactly match one of the configured origins.
  - Otherwise, the parsed `host` (normalising default ports) must match the effective request host (`request.host`), and if the effective protocol (`request.protocol`) is `https`, the origin scheme must also be `https:`.
- `request.host`, `request.protocol` and `request.ip` honour `X-Forwarded-Host`, `X-Forwarded-Proto` and `X-Forwarded-For` only when `TRUST_PROXY` trusts the immediate peer address; otherwise those headers are ignored.

### Connection limits, lifecycle and backpressure

- Excess WebSocket upgrades beyond `MAX_WS_CONNECTIONS` are rejected before upgrade with HTTP `503` (`{ "error": "server_full" }`).
- Excess WebSocket upgrades beyond `MAX_WS_CONNECTIONS_PER_IP` are rejected before upgrade with HTTP `429` (`{ "error": "too_many_connections" }`).
- Connection slots are released idempotently when the socket closes or if the upgrade fails.
- Each `/ws` socket arms a pre-join timer via the injected clock (`PRE_JOIN_TIMEOUT_MS`). On successful join, the timer is cancelled. If it fires before join, the socket closes with code `1008`.
- Each `/ws` socket arms a keepalive heartbeat via the injected clock (`HEARTBEAT_INTERVAL_MS`): on each tick, if no `pong` arrived since the last `ping`, the socket is terminated; otherwise `ping()` is sent and the next tick is scheduled. Both timers are cancelled on socket close, leaving zero orphaned timers.
- Before sending any frame, if `socket.bufferedAmount > MAX_BUFFERED_BYTES`, the socket is terminated immediately instead of queuing more data.

### Rate limits and bounded buckets

- WebSocket per-connection token buckets (`RATE_LIMITS` in `packages/shared`):
  - `draw.op`: burst `90`, refill `90/s`
  - `chat.send`: burst `5`, refill `1/s`
  - `gallery.get`: burst `10`, refill `2/s`
  - `settings.update`: burst `10`, refill `2/s`
  - `like.set`: burst `5`, refill `1/s`
  - `reaction.send`: burst `5`, refill `1/s`
  - Other control messages (`game.start`, `game.playAgain`, `game.pause`, `game.resume`, `game.returnToLobby`, `turn.skip`, `player.kick`, `player.role.set`, `host.transfer`, `room.lock`, `room.password.set`, `word.choose`): burst `10`, refill `2/s`
- HTTP per-IP rate limits (`HTTP_RATE_LIMITS` in `packages/shared`):
  - `POST /api/rooms`: `10` per minute
  - `GET /api/rooms/:code`: `30` per minute (returns `429` `{ "error": "rate_limited" }`)
  - `POST /api/telemetry`: `30` per minute (spec 015)
- Room password authentication rate limit: per `(client IP, room code)` token bucket of `5` attempts per minute (`HTTP_RATE_LIMITS.roomAuthPerMinute`), backed by `BoundedBucketMap` (TTL/LRU eviction); excess attempts return `rate_limited`.
- Per-IP HTTP bucket tables use bounded LRU + TTL eviction (`maxBuckets = 10_000`, `bucketTtlMs = 600_000`) and never clear all active buckets at once.

### Room access control (passwords and locks)

- **Room password (`room.password.set`)**:
  - Host-only, allowed in lobby or active game; maximum length `ROOM_PASSWORD_MAX_LENGTH` (`64`). Setting `null` or empty/whitespace clears the password.
  - Stored exclusively on the server `Room` instance as a per-room 16-byte random salt + 32-byte `crypto.scryptSync` derived key (`N=16384, r=8, p=1`), verified with `crypto.timingSafeEqual`. Plaintext passwords and hashes never enter `RoomState`, `viewFor`, URLs, client storage, HTTP responses, logs or telemetry; `RoomView` and `GET /api/rooms/:code` expose only `hasPassword: boolean`.
  - New joins without a password receive `password_required`; new joins with a wrong password receive `wrong_password`.
- **Room lock (`room.lock`)**:
  - Host-only, allowed in lobby or active game. `RoomView` and `GET /api/rooms/:code` expose `locked: boolean`.
  - Blocks all new player and spectator joins with `room_locked`.
- **Join precedence**:
  1. Valid non-revoked `sessionToken` belonging to an existing non-banned seat resumes the seat even when the room is locked or password-protected.
  2. Banned `clientId` (kicked) is always refused with `kicked` and cannot bypass lock or password.
  3. Locked room refuses new joins with `room_locked`.
  4. Password-protected room enforces the per-IP/room auth rate limit and requires a valid password (`password_required` / `wrong_password`).
- **Host-only command enforcement**:
  - Non-host participants sending `room.lock`, `room.password.set`, `turn.skip`, `game.pause`, `game.resume`, `game.returnToLobby`, `host.transfer`, or `player.kick` are rejected server-side with `not_allowed`.
- **Host migration**:
  - When the host leaves or expires, `locked` and the room password remain intact. If the game was paused, the pure reducer safely resumes the game so the room cannot remain stuck paused.

### Room codes

- Default room-code generation uses `crypto.randomInt(ROOM_CODE_ALPHABET.length)` for each character (cryptographically secure and modulo-unbiased), while remaining injectable for deterministic tests.

### Memory budgets and drawing efficiency

- `GALLERY_LIMITS` in `packages/shared`:
  - `maxPointsPerRoom`: `500_000` stroke points across completed gallery turns in one room
  - `maxStoredTurns`: `60` completed turns retaining full drawing items
  - `maxBannedClientIds`: `256` kicked client ids remembered per room (FIFO eviction)
- When a completed turn pushes a room over `maxStoredTurns` or `maxPointsPerRoom`, the pure reducer clears `items` to `[]` on the oldest turns that still carry items until within budget, keeping all turn metadata (`round`, `drawerId`, `drawerName`, `drawerAvatar`, `word`, `guessedCount`, `guesserCount`, `likesUp`, `likesDown`) and player scores intact.
- Appending `stroke.points` batches in `packages/shared/src/drawing.ts` links chunks persistently in $O(\text{batch})$ per op and materialises the flat coordinate array lazily or on stroke completion, avoiding $O(N^2)$ array spreading while keeping prior `OpLog` snapshots immutable.

### Security headers and privacy

- Every HTTP response sets:
  - `Content-Security-Policy` including `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`, `frame-ancestors 'none'` and `form-action 'self'`
  - `X-Content-Type-Options: nosniff`
  - `Referrer-Policy: no-referrer`
  - `X-Frame-Options: DENY`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`
- Raw secret words, custom words, chat messages, guesses, nicknames and session tokens never appear in server logs (at any level including `debug`), HTTP responses, or unauthorised WebSocket views.

## Acceptance criteria

- **AC-014-01** WebSocket `/ws` validates `Origin` against same-origin (`Host`) or explicit `ALLOWED_ORIGINS` before upgrade, rejects disallowed or malformed origins with HTTP `403`, and handles absent `Origin` according to `ALLOW_ABSENT_ORIGIN` (allowed by default when `ALLOWED_ORIGINS` is unset; rejected with `403` when `ALLOW_ABSENT_ORIGIN=false` or when `ALLOWED_ORIGINS` is set without `ALLOW_ABSENT_ORIGIN=true`).
- **AC-014-02** Forwarded headers (`X-Forwarded-Proto`, `X-Forwarded-Host`, `X-Forwarded-For`) are honoured for origin and IP checks only when `TRUST_PROXY` trusts the connecting peer; forged headers from untrusted peers are ignored.
- **AC-014-03** Global (`MAX_WS_CONNECTIONS`) and per-IP (`MAX_WS_CONNECTIONS_PER_IP`) WebSocket connection limits reject excess upgrades cleanly with HTTP `503` or `429` and release slots when sockets close.
- **AC-014-04** A `/ws` socket that does not send `join` within `PRE_JOIN_TIMEOUT_MS` (driven by the injected clock) is closed deterministically with code `1008`, while a socket that joins in time is not closed.
- **AC-014-05** Server-side WebSocket `ping`/`pong` keepalive (`HEARTBEAT_INTERVAL_MS` via the injected clock) keeps responsive sockets open, terminates unresponsive half-open sockets, and leaves zero orphaned timers after close or server disposal.
- **AC-014-06** A slow client whose outbound `bufferedAmount` exceeds `MAX_BUFFERED_BYTES` is evicted deterministically on send instead of queuing unbounded outbound memory.
- **AC-014-07** All WebSocket control and query message classes — `gallery.get`, `settings.update`, `like.set`, `reaction.send`, `draw.op`, `chat.send` and game control actions — enforce per-connection rate limits and return `rate_limited` when exceeded.
- **AC-014-08** `GET /api/rooms/:code` enforces per-IP rate limiting (HTTP `429`) to deter room-code enumeration, and HTTP rate-limit tables use bounded TTL/LRU eviction so churn from other IPs never wipes active attacker buckets.
- **AC-014-09** `RoomRegistry` generates room codes using `crypto.randomInt` by default (cryptographically secure and unbiased) while allowing an injected RNG for deterministic tests.
- **AC-014-10** The pure `packages/shared` reducer enforces `GALLERY_LIMITS` (`maxPointsPerRoom`, `maxStoredTurns`, `maxBannedClientIds`), compacting oldest turn drawing items when gallery budgets are exceeded while preserving turn metadata and scores, and bounding `bannedClientIds` in FIFO order.
- **AC-014-11** Stroke point batching in `packages/shared/src/drawing.ts` avoids $O(N^2)$ array spreading across many `stroke.points` batches while preserving reducer purity and immutability of prior `OpLog` snapshots.
- **AC-014-12** Every HTTP response includes `Permissions-Policy`, `X-Frame-Options: DENY` and `form-action 'self'` in `Content-Security-Policy` alongside existing security headers.
- **AC-014-13** Privacy regression tests using unique sentinel secrets verify that raw secret words, custom words, chat messages, guesses, nicknames and session tokens never appear in server logs, HTTP responses or unauthorised WebSocket views.
- **AC-014-14** `SECURITY.md` and `docs/HOSTING.md` document the threat model, `ALLOWED_ORIGINS`, proxy hardening, connection/backpressure limits and per-room memory budgets.
- **AC-014-15** The host can set or clear an optional room password in the lobby or during a game; the server stores only a salted `crypto.scryptSync` hash verified with `crypto.timingSafeEqual`, and neither the plaintext password nor its hash ever enters `RoomState`, `viewFor`, URLs, HTTP responses, logs or telemetry.
- **AC-014-16** Joining a password-protected room without a password fails with `password_required`, joining with an incorrect password fails with `wrong_password`, and repeated attempts from the same IP and room trigger per-IP/room brute-force rate limiting (`rate_limited`).
- **AC-014-17** The host can lock and unlock the room (`room.lock`): when locked, new player and spectator joins are rejected with `room_locked`, valid non-revoked reconnect tokens retain their existing seat across locks and passwords, and kicked/revoked tokens or banned `clientId`s cannot bypass lock or password checks.
- **AC-014-18** Non-host participants sending `room.lock`, `room.password.set`, `turn.skip`, `game.pause`, `game.resume`, `game.returnToLobby`, `host.transfer`, or `player.kick` are rejected server-side with `not_allowed` and cause no state mutation.
- **AC-014-19** Host migration preserves room lock and password settings and safely resumes a paused game if the departing host leaves while paused.

## Out of scope

- User authentication, accounts, TLS termination inside Node.js, or distributed multi-node rate limiting (handled at the reverse proxy or cluster ingress layer).
