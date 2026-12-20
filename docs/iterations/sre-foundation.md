# Kritzel Spec: Optional Distributed Mode (2-Replica Room Failover)

Proposed · Refs #45 · reviewed baseline `fc804e9`. Estimates and thresholds below are proposed test targets. No runtime change or measured result is claimed.

## Scope & Principles

- **Spec registration:** Add this spec and its acceptance IDs to `docs/specs/README.md`.
- **Default preserved:** Single-container in-memory operation remains the zero-config default. Distributed mode activates only when explicitly configured; single-container mode requires no external store.
- **Bounded fault model:** Supports **two game replicas** with a **single fenced writer per room** to survive a **game process crash**. Explicitly makes **no host, node, network, or store HA claim** and does not replay mid-turn strokes.
- **Extend, do not duplicate:** Build on existing room dispatch (`dispatch(event: RoomEvent)` in `apps/server/src/rooms/room.ts`), pure state transitions (`reduce`), visibility filtering (`viewFor`), timers (`setTimer`/`clearTimer`), room lookup (`apps/server/src/rooms/registry.ts`), and telemetry (`apps/server/src/telemetry/contract.ts`). Do not duplicate game rules, wire messages, or client UI flows.

## Architecture & State Contract

- **Single Fenced Writer:** An external lease/checkpoint store assigns one active lease per room `(ownerId, fencingToken, leaseExpiresAt)`. Every checkpoint write uses an atomic compare-and-swap (CAS) on `fencingToken`.
- **Checkpoints (Completed Turns + Membership):** Persist only durable milestones: room membership (`state.seats`, host/roles, hashed reconnect tokens), team rosters/scores/turn order, completed-turn scores, used-word history, monotonic `turnSeq`, and `schemaVersion`. Never persist provisional mid-turn points, guesses, or strokes.
- **Atomic Dispatch & Effect Guard:** In `apps/server/src/rooms/room.ts`, `dispatch(event: RoomEvent)` must verify active lease ownership and, on checkpoint boundaries, commit the fenced write before finalizing `this.current` or running `send` / `broadcastState` / `setTimer` effects. If `this.disposed` is true or fencing fails, abort effect execution immediately.
- **Interrupted Turn Retry:** When the surviving replica acquires the lease (`fencingToken + 1`), it hydrates the last checkpoint, discards all provisional points and strokes, retains the **same drawer**, picks a **fresh different word** (excluding the interrupted and prior words via `this.deps.words` and `this.deps.random`), starts a **full turn timer** via `setTimer` using `this.deps.clock.now()`, and broadcasts `room.state` via `viewFor`. Enforcing monotonic `turnSeq` prevents **duplicate awards**.
- **Secure Reconnect:** Issue an opaque per-seat reconnect token on join and store only its cryptographic hash in checkpoints. On reconnect, `apps/server/src/rooms/registry.ts` resolves the active owner; the owner verifies the hash in constant time, binds it to `seat.id` and room code, updates `seat.connId`, and sends `room.state` via `viewFor` (the sole gate for secret words). Never log tokens, words, or chat.
- **Team Mode:** Checkpoints record team assignments, team scores, and active drawing team/seat rotation. Mid-turn failover retries the same drawer on the same team without advancing team rotation or double-awarding team points.
- **Stale Owner:** If a partitioned owner loses its lease or receives a `fencingToken` CAS rejection, it halts `dispatch(event: RoomEvent)`, cancels timers with `clearTimer`, closes every socket in `this.conns` via the `close` effect, and executes `dispose` without broadcasting stale state.
- **Store Outage:** Fail closed when the store is unreachable: reject new room creation, block turn-completion awards until a fenced checkpoint commits, emit outage signals via `apps/server/src/telemetry/contract.ts`, and dispose active rooms once local lease TTL expires so dual writers cannot form.
- **Migration:** Wrap checkpoints in `{ schemaVersion, fencingToken, turnSeq, payload }` with deterministic upcasters on load. Single-container deployments need no migration; enabling distributed mode boots cleanly with empty leases; unknown future `schemaVersion` values fail closed without overwriting stored data.

## Implementation Tasks

- [ ] **Spec & Distributed Registry** (`docs/specs/README.md`, `apps/server/src/rooms/registry.ts`)
  - [ ] Register this spec and `AC-018-01..08` in `docs/specs/README.md`.
  - [ ] Keep the default in-memory registry path untouched in `apps/server/src/rooms/registry.ts` when distributed mode is off.
  - [ ] Add distributed lease acquisition, owner lookup, and fenced takeover coordination in `apps/server/src/rooms/registry.ts`.
- [ ] **Fenced Room Lifecycle & Retry** (`apps/server/src/rooms/room.ts`)
  - [ ] Guard `dispatch(event: RoomEvent)` with lease checks and fenced CAS checkpoints on membership changes and completed turns; skip provisional strokes and points.
  - [ ] Implement failover hydration and interrupted-turn retry: preserve drawer and team state, select a fresh different word via `this.deps.words`/`this.deps.random`, reset full timer via `setTimer`, and broadcast via `viewFor`.
  - [ ] Enforce idempotent `turnSeq` commits so retried or overlapping transitions never issue duplicate awards.
  - [ ] Handle stale-owner lease loss/CAS rejection by calling `clearTimer`, closing `this.conns` via `close`, and triggering `dispose`.
- [ ] **Secure Reconnect, Outage & Migration** (`apps/server/src/rooms/room.ts`, `apps/server/src/rooms/registry.ts`)
  - [ ] Hash reconnect tokens before checkpointing, verify in constant time on rejoin, and keep secret words strictly gated by `viewFor`.
  - [ ] Implement fail-closed store-outage handling (block turn awards, reject new rooms, dispose on lease expiry).
  - [ ] Add `schemaVersion` validation, additive upcasters, and safe rejection of unknown future versions.
- [ ] **Telemetry & Synthetic Failover Evidence** (`apps/server/src/telemetry/contract.ts`, `.github/workflows/ci.yml`, `.github/workflows/image-test.yml`)
  - [ ] Extend `apps/server/src/telemetry/contract.ts` with signals for lease acquisition/loss, fencing rejections, checkpoint latency, turn retries, reconnect outcomes, and store outages (bounded categories and counts only).
  - [ ] Add an automated 2-replica process-kill synthetic failover test wired into `.github/workflows/image-test.yml` (`test`) and `.github/workflows/ci.yml` (`container`, `observability`) that records RTO, fencing rejections, and award invariance.

## Acceptance Test Cases & Verification

1. **AC-018-01 (Single-Container Default):** With distributed mode unset, startup requires no store and existing `.github/workflows/ci.yml` (`check`) and `.github/workflows/image-test.yml` (`test`) suites pass unchanged.
2. **AC-018-02 (Crash & Interrupted Turn Retry):** Run 2 replicas, accumulate provisional strokes and guesses mid-turn, and SIGKILL the owner replica; the surviving replica acquires `fencingToken + 1`, retries the turn with the same drawer, a fresh different word, and a full timer, discards provisional strokes/points, and produces zero duplicate awards.
3. **AC-018-03 (Team Mode Failover):** Repeat mid-turn owner crash in team mode; surviving replica restores team rosters, team scores, and active drawing team/drawer, retries with a fresh different word and full timer, and credits team points once upon turn completion.
4. **AC-018-04 (Secure Reconnect):** Players reconnect to the surviving replica with their original reconnect token and reclaim `seat.id`; forged/mismatched tokens are rejected; secret words reach only authorized seats via `viewFor`.
5. **AC-018-05 (Stale Owner Fencing):** Freeze/partition the initial owner until lease TTL expires and replica 2 takes over; on resume, the stale owner's write fails CAS, halts `dispatch(event: RoomEvent)`, calls `clearTimer`, closes `this.conns`, and runs `dispose` with zero post-fencing broadcasts.
6. **AC-018-06 (Store Outage):** Sever store connectivity during an active turn; fenced checkpoint fails closed (no duplicate award), new room creation fails cleanly, outage telemetry emits via `apps/server/src/telemetry/contract.ts`, and the room disposes when its lease expires.
7. **AC-018-07 (Checkpoint Migration):** Loading a `schemaVersion` N-1 checkpoint upgrades cleanly preserving membership and completed scores; loading `schemaVersion` N+1 fails closed without corrupting stored state.
8. **AC-018-08 (Synthetic Failover Evidence):** CI executes the 2-replica synthetic crash scenario in `.github/workflows/image-test.yml` (`test`) and `.github/workflows/ci.yml` (`container`, `observability`) and captures machine-verifiable evidence (RTO, fencing rejection count, zero duplicate awards).

- **Verification Gate:** Pass `AC-018-01..08` plus `.github/workflows/ci.yml` (`check`, `container`, `observability`), `.github/workflows/image-test.yml` (`test`), and `.github/workflows/security.yml` (`audit`, `dependency-review`, `codeql`, `secrets`, `image`).

## SLIs, Security & Rollback

- **SLIs:**
  - Failover RTO (owner crash to first playable state at the reconnecting client): p95 <= 10s.
  - Fenced checkpoint commit latency: p95 <= 100ms.
  - Duplicate turn awards: 0; accepted writes from stale owners: 0.
  - Valid post-failover reconnect success rate: >= 99%.
- **Security:**
  - Store only cryptographic hashes of reconnect tokens; compare in constant time; never log tokens, chat text, or words.
  - Keep the call to `viewFor` in `apps/server/src/rooms/room.ts` as the sole visibility boundary and restrict `apps/server/src/telemetry/contract.ts` signals to bounded outcomes, timings and counts.
  - Require authenticated TLS to the store with least-privilege credentials; keep `.github/workflows/security.yml` (`audit`, `dependency-review`, `codeql`, `secrets`, `image`) and `.github/workflows/scorecard.yml` (`analysis`) mandatory.
- **Rollback:**
  - Stop new admission, let rooms finish and verify zero active rooms before switching modes.
  - Drain active replicas, redeploy the previous signed image digest from `.github/workflows/release.yml` (`sign`, `promote`), and let scoped keys expire by TTL.

## Integration order and edge cases

- [ ] **AC-018-09.** In the implementation PR move this proposal to the next available numbered spec, register it in the index, and map criteria to the strict coverage format with their tests. Record a scoped extension to ADR 0001. Keep WebSocket handling and game logic in one binary.
  - [ ] Add a store boundary under `apps/server/src/rooms/`. Use private Valkey in the distributed profile. Reserve codes atomically across replicas. Use store time and an expiring lease with a monotonic epoch independent of the lease key. Check epoch, unexpired lease and expected revision atomically for each commit. Serialize asynchronous operations per room. A delayed result cannot advance another turn.
  - [ ] In `apps/server/src/gateway.ts` route a join reaching a non-owner over an authenticated internal relay to the current owner. Allow only known peers. Limit to one hop, enforce existing rate and size limits and close both ends on failure. Never redirect a browser to internal addresses. Test two users landing on different replicas.
- [ ] **AC-018-10.** In `packages/shared/src/game/reduce.ts` separate the committed score ledger from live deltas. Persist a private exclusion ID for the interrupted word before disclosing it. Never send that ID to guessers. If no alternate word exists, pause and offer a retry. Membership changes during drawing must copy the committed ledger, never provisional scores.
  - [ ] Test a crash after a correct guess plus a late join, and after the final commit but before notification. Restore the former with an empty canvas and the latter at the next turn or results. Preserve host, bans, password protection and settings. Do not revive removed seats.
  - [ ] Adapt the current raw token comparison and resume response in the reducer. On valid rejoin exchange the presented token for a new random token, fence the prior connection and persist only the new verifier. Test concurrent reuse and lost acknowledgments. Never return a stored verifier to the client.
  - [ ] In `apps/web/src/connection/roomConnection.ts` reuse buildJoin and reconnect backoff. Explain why the turn restarted in each locale. Allow the same drawer a bounded reconnect window before the existing drawer-left rule. Reapply existing pause and insufficient-player rules.
- [ ] **AC-018-11.** Start with `pnpm install --frozen-lockfile`, `pnpm check`, `pnpm build` and `pnpm e2e`. Record test sample count and recovery duration separately from ordinary reconnects. Alert on any duplicate or stale write. On failure suspend new distributed rooms and inspect lease ownership before rollback.

## Release simplification

- [ ] **AC-018-12.** Preserve the shared image-test workflow, names of required checks and read/write boundaries. In `.github/workflows/release.yml` replace the early-tag manual retry with a bounded wait for the exact main commit image. Never substitute edge. Stop on failed producer, missing digest or timeout. Test early, late and duplicate tags.
  - [ ] In `.github/workflows/prepare-release.yml` and `scripts/release-prepare.mjs` share validation with PR hygiene. Publish one summary with SHA, digest, test, scan and signing outcomes. Reuse an existing signed digest only after verification. Re-running the same tag must not produce another build or overwrite a different release.

## Agent execution contract

1. Read repository guidance and the linked issue. Confirm the current base, existing user edits and dependencies. Treat paths as anchors and check symbols again after rebasing.
2. Pick the first unblocked task. Cite its acceptance ID in a failing test, implement the smallest change and rerun that test plus the repository gates. Separate runtime and release changes. Leave unrelated edits intact.
3. For each change record the command, expected and actual output, revision, limitations and rollback. Use synthetic fixtures. Never include player content, credentials, personal identifiers or operational endpoints in published evidence.
4. For runtime telemetry use bounded outcome categories, service name, version and environment. Keep high-cardinality correlation in private traces. Test that unavailable telemetry leaves the primary user journey usable. Static-only clients use synthetic checks without a new tracking SDK.
5. Hand off the remaining task IDs and unresolved decisions to the next agent. Keep the issue open until implementation and acceptance evidence have been reviewed.
