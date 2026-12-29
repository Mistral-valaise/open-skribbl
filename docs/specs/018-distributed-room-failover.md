# 018 — Optional distributed mode (2-replica room failover)

|           |             |
| --------- | ----------- |
| Status    | Implemented |
| Milestone | M10         |

## Intent

Let an operator opt into running **two Kritzel game replicas** backed by a private Valkey/Redis lease and checkpoint store so an active multiplayer room survives a single game-process crash (`SIGKILL`) without losing completed scores, membership, host controls or team rosters. Single-container in-memory operation remains the zero-config default and requires no external store.

## Behaviour

- **Default preserved:** When distributed mode is not configured, Kritzel runs strictly in memory in one process with no external store.
- **Single fenced writer per room:** Each room has at most one active lease `(ownerId, fencingToken, leaseExpiresAt)` in the store. The `fencingToken` is a strictly monotonic epoch counter stored independently of the expiring lease key so expired leases never recycle an old token.
- **Checkpoints (completed turns and membership only):** Checkpoints persist durable milestones (`state.seats` with committed scores and hashed reconnect token verifiers, host/roles/bans/password hash/settings, team rosters/scores/turn order, completed turns, committed guess records, used and excluded word keys, monotonic `turnSeq`, and `schemaVersion`). Provisional mid-turn strokes, guesses and points are never persisted.
- **Interrupted turn retry:** When the surviving replica acquires the lease with a higher `fencingToken`, it hydrates the latest checkpoint, discards provisional strokes and points, retains the same drawer and team rotation, excludes the interrupted word via a private exclusion key (never disclosed to guessers), chooses fresh word options (pausing cleanly if no alternate word exists), starts a full turn timer, gives the drawer a bounded reconnect window, and notifies players in all four locales why the turn restarted.
- **Idempotent commits:** A crash after a turn has already committed (`turnEnd` / `gameEnd`) never duplicates scores or completed turns. Monotonic `turnSeq` guards against overlapping retries.
- **Secure reconnect and token rotation:** Only cryptographic hashes of reconnect tokens are stored in room state and checkpoints, compared in constant time. On valid rejoin, the server issues a fresh random reconnect token, fences the prior connection, and persists only the new verifier (never returning a stored verifier to the client).
- **One-hop authenticated peer relay:** When a client WebSocket join lands on the non-owner replica, the gateway relays the socket over a single authenticated hop to the known allowlisted owner peer, preserving frame-size and rate limits and closing both ends on error. Browsers are never redirected to internal peer addresses.
- **Stale owner fencing:** If a partitioned owner loses its lease or fails a fenced CAS checkpoint commit, it immediately halts `dispatch`, cancels all timers, closes all room sockets, and disposes the room with zero post-fencing broadcasts.
- **Fail-closed store outage:** When the store is unreachable, room creation fails cleanly, turn-completion awards block until a fenced checkpoint commits, outage telemetry emits, and active rooms dispose once their local lease TTL expires.
- **Bounded store calls:** Commands have a deadline of the smaller of one second and one quarter of the lease TTL (rounded down to milliseconds, at least one millisecond). Refuse offline commands instead of queuing them for later execution; do not resend unfulfilled commands when reconnecting. A command timeout is not proof that the server did not execute it: the existing fencing and CAS checks remain authoritative.
- **Distributed gateway failures:** An unexpected exception in async message handling closes only that WebSocket with status 1011, clears its timers and attachment, and skips any queued frames. Log a fixed diagnostic without exception text or frame content.
- **Schema migration:** Checkpoints are wrapped in `{ schemaVersion, fencingToken, turnSeq, revision, payload }` with deterministic additive upcasters for `N-1 -> N` and fail-closed rejection of unknown future `N+1` versions without overwriting stored data.

## Rules

- **Fault boundary:** Covers two game replicas surviving a game process crash. Makes no host, node, network or store HA claim and does not replay mid-turn strokes.
- **SLI targets:** Failover RTO (owner crash to first playable state at the reconnecting client) `p95 <= 10s`; fenced checkpoint commit latency `p95 <= 100ms`; duplicate turn awards `0`; accepted writes from stale owners `0`; valid post-failover reconnect success rate `>= 99%`.
- **Single binary:** WebSocket handling, peer relay and game rules stay in one binary (scoped extension to [ADR 0001](../adr/0001-single-process-in-memory-state.md)).
- **Privacy & telemetry:** Keep `viewFor` as the sole visibility gate; never log tokens, words or chat; keep distributed telemetry signals strictly bounded inside `SERIES_BUDGET`.
- **Release simplification:** Early release tags wait boundedly for the exact `main` commit image digest without rebuilding or substituting `edge`, and share version/contract validation with PR hygiene.

## Acceptance criteria

- **AC-018-01** With distributed mode unset, startup requires no external store and the default single-container check and image-test suites pass unchanged.
- **AC-018-02** Under a 2-replica owner `SIGKILL` mid-turn after provisional strokes and guesses, the surviving replica acquires a strictly higher `fencingToken`, retries the turn with the same drawer, a fresh different word and a full timer, discards provisional strokes and points, and produces zero duplicate awards.
- **AC-018-03** Under a 2-replica mid-turn owner crash in Team Battle mode, the surviving replica restores team rosters, team scores and active drawing team/drawer, retries with a fresh different word and full timer, and credits team points once upon turn completion.
- **AC-018-04** Players reconnect to the surviving replica with their reconnect token to reclaim `seat.id` while rotating to a fresh token; forged or mismatched tokens are rejected in constant time; secret words reach only authorized seats via `viewFor`.
- **AC-018-05** When a partitioned owner loses its lease or fails CAS fencing, it halts `dispatch`, cancels all timers, closes all room sockets, and disposes with zero post-fencing broadcasts.
- **AC-018-06** When the store is unreachable during an active turn, fenced checkpoint commits fail closed (no duplicate award), new room creation fails cleanly, outage telemetry emits, and the room disposes when its local lease TTL expires.
- **AC-018-07** Loading a `schemaVersion` `N-1` checkpoint upcasts cleanly preserving membership and completed scores; loading an unknown `schemaVersion` `N+1` fails closed without corrupting stored state.
- **AC-018-08** Automated 2-replica synthetic crash verification in CI (`.github/workflows/image-test.yml` and `.github/workflows/ci.yml`) records machine-verifiable evidence (RTO, fencing rejections and zero duplicate awards).
- **AC-018-09** Spec `018` is registered in `docs/specs/README.md`, ADR 0001 carries the scoped extension, Valkey store operations enforce atomic code reservation, independent monotonic epoch, unexpired lease and revision CAS with per-room async serialization, and `apps/server/src/gateway.ts` relays non-owner joins over a single authenticated hop to allowlisted peers only.
- **AC-018-10** `packages/shared/src/game/reduce.ts` separates committed scores from live deltas, persists a private exclusion key for interrupted words (pausing with retry if no alternate word exists), handles crash after guess+late-join and post-commit crashes without reviving removed seats, rotates reconnect verifiers safely across concurrent reuse or lost acknowledgments, and `apps/web` explains restarted turns in all four locales.
- **AC-018-11** Distributed telemetry records bounded lease, fencing, checkpoint latency, turn-retry, store-outage and recovery-duration metrics separately from ordinary reconnects without leaking player data or breaking gameplay when telemetry is off.
- **AC-018-12** `.github/workflows/release.yml` waits boundedly for the exact `main` commit image digest on early tags (never substituting `edge`, failing on failed producer, missing digest or timeout) and shares version validation across prepare-release and PR checks without rebuilding duplicate releases.

## Out of scope

- Multi-host/multi-region HA, Valkey cluster failover, or replaying mid-turn canvas strokes after a crash.
