# Roadmap

A milestone is done when every spec assigned to it is `Implemented`: all its acceptance criteria are covered by passing tests and `pnpm check` is green. Each milestone ends with one push.

**Version 1.0.0** is the first release. It contains the milestones marked `Done` below; the [changelog](../CHANGELOG.md) lists what that means for players and hosts.

| Milestone                           | Content                                                                                                                                                                                                | Specs                   | Status |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------- | ------ |
| **M0** Foundation                   | PRD, architecture, design guideline, feature specs, ADRs, glossary, agent instructions, workspace scaffold, CI                                                                                         | —                       | Done   |
| **M1** Core game                    | Rooms and lobby, game loop, drawing, guessing and chat, scoring. English interface with a starter word list.                                                                                           | 001, 002, 003, 004, 005 | Done   |
| **M2** Full multiplayer             | Four interface languages and full word lists, custom words, reconnect, spectators, late join, reactions, likes, gallery, avatar builder                                                                | 006, 007, 008, 010      | Done   |
| **M3** Solo mode                    | Dataset pipeline, replay engine, solo run, personal best                                                                                                                                               | 009                     | Done   |
| **M4** Polish and release           | Themes, sound, responsive and touch polish, accessibility pass, Docker image, GHCR publishing, load test, hosting guides                                                                               | 011, 012                | Done   |
| **M5** Security & player experience | Transport security, rate limits, heartbeats, memory budgets, room locks/passwords, host controls, drawing UX, QR invite, gallery replay, Team Battle mode, presets, local word packs, and match awards | 013, 014                | Done   |
| **M6** Cloud-native operations      | Opt-in OpenTelemetry with a local observability stack, SLOs generated with Sloth, a Helm chart and the OpenShift demo deployment.                                                                      | 015, 016                | Done   |
| **M7** Release process              | Release by promotion of a tested, scanned and signed image, security checks on every change and weekly, pinned actions and tool images                                                                 | 017                     | Done   |
| **M10** Optional distributed mode   | Opt-in 2-replica Valkey lease fencing, checkpoint migration, token rotation, 1-hop authenticated peer relay, and automated SIGKILL failover evidence                                                   | 018                     | Done   |

## After v1

| Item                                                       | Spec                                            | Notes                                                                                 |
| ---------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------- |
| Bots: the computer guesses drawings and joins normal rooms | [101](specs/roadmap/101-bots.md)                | Needs a sketch-recognition model that runs locally.                                   |
| Team mode                                                  | [013](specs/013-player-experience-and-modes.md) | Implemented in Spec 013 (`AC-013-18..21`); see [102](specs/roadmap/102-team-mode.md). |
| Gallery replay animation                                   | [013](specs/013-player-experience-and-modes.md) | Implemented in Spec 013 (`AC-013-13`).                                                |
| More interface and word languages                          | —                                               | Add a dictionary and three word lists; see spec 006.                                  |

## Build order inside M1

Work from the inside out so every layer is testable before the next depends on it:

1. `packages/shared`: word matching, mask and hints, scoring, op log, game reducer, protocol schemas.
2. `apps/server`: room registry, room runtime, WebSocket gateway, integration tests.
3. `apps/web`: connection store, home, lobby, game screen, canvas.
4. End-to-end test: two browsers play a full game.
