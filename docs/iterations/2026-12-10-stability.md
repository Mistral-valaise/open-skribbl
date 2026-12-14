# Stability iteration — 2026-12-10

## Starting point and scope

Started from `0583ebc` (v1.1.1), with a clean checkout. The owner selected one bounded stability package per project. There were no open issues or pull requests. No tracked Antigravity handoff was found; `AGENTS.md`, the glossary, architecture, specs and roadmap remain the working contract for subsequent agents.

The recent private-room and host-control changes already have server and reducer coverage. This iteration adds browser evidence and fixes a separate, reproduced deployment-preflight failure.

## Changes and evidence

- Extended spec 016 with AC-016-30 before implementation. Seventeen negative CLI regression cases were observed failing before their fixes: denied or malformed Pod, ResourceQuota and LimitRange reads/entries/quantities; empty/comment-only, invalid or workload-free manifests; invalid workload templates; and unreadable files. Positive cases preserve valid nano, micro and exponent quantity notation.
- Preflight now stops with actionable advice when these checks are incomplete. Failed API reads are no longer treated as empty lists of restrictions. No cluster resources are changed by these tests.
- The independent standards/spec review exposed malformed-item cases beyond list-wrapper validation. These are fixed with Zod schemas for the fields actually consumed by accounting, including finite nonnegative quantities. The tooling uses Zod 4.6.7, already present in the monorepo, as a direct root development dependency; it adds no game runtime dependency.
- Added a browser flow for wrong/correct passwords, player reconnect through a locked room, rejection of a new spectator, pause/reload/resume and return to the lobby with access settings preserved. The test also checks that the password is absent from URLs and browser storage.
- Fixed a platform assumption in the existing keyboard-only test: native select arrow keys did not change the selected value in headless macOS Chromium, reproduced with a standalone HTML select. Keyboard type-ahead (`1`) selects the first round option without using mouse input or bypassing the UI.
- Documented Helm 4 and `helm dependency build deploy/helm/kritzel-observability --skip-refresh` for a fresh checkout. Dependencies remain pinned by `Chart.lock`; no package or chart version was changed.
- Aligned README and old spec text with the already implemented Team Battle, lobby role switching, room access and Origin checks.

## Verification

- `pnpm check`: passed after the review fix, including 532 tests and references for 341/341 implemented acceptance criteria.
- `pnpm build`: passed.
- New room-access Playwright test: passed against the actual local server.
- Full `pnpm e2e`: 22 passed, 16 environment-specific cases skipped. Includes the keyboard-only flow after its macOS correction.
- Independent standards and spec re-reviews: original boundary finding resolved; no remaining findings within the selected scope.

Container-image, external TLS proxy, OpenShift and live observability cases require their respective environments. A locally skipped environment-specific case is not evidence that it passed. No deployment or release was performed.

## Handoff

Work is on `codex/stability-iteration-2026-12-10`. Before continuing, check `git status`, fetch remote refs and compare main: other agents may have advanced the repository. Do not merge old release/dependency branches merely because their refs remain; there were no open PRs at the time of this audit.

Future iteration candidates: bounded preflight resource-accounting coverage for init containers and rolling upgrades; a deployed Route access-control smoke test. Keep new game features spec-driven and separate from this stability package.
