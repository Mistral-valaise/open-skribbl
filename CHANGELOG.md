# Changelog

Notable changes to Kritzel, newest first. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html). A release is the image `ghcr.io/mistral-valaise/open-skribbl:<version>`; [`docs/HOSTING.md`](docs/HOSTING.md) explains the tags.

## [Unreleased]

### Fixed

- Deployment preflight refuses incomplete or malformed resource checks and unusable manifests, with actionable diagnostics (AC-016-30).
- Keyboard-only browser verification handles native select behavior on macOS and Linux.

### Added

- Browser regression coverage for room passwords, locks and reconnects through pause/resume.

## [1.4.0] - 2026-12-20

### Added

- **distributed**: optional 2-replica Valkey room failover and peer relay (AC-018-01..12) ([#48](https://github.com/Mistral-valaise/open-skribbl/pull/48))

### Changed

- Bump the minor-and-patch group with 6 updates ([#35](https://github.com/Mistral-valaise/open-skribbl/pull/35))
- Bump the actions group with 3 updates ([#34](https://github.com/Mistral-valaise/open-skribbl/pull/34))

### Operations

- **release**: reuse the verified main image for early tags (AC-017-11 / AC-018-12) ([#47](https://github.com/Mistral-valaise/open-skribbl/pull/47))

## [1.3.0] - 2026-12-18

### Added

- **telemetry**: filter /healthz spans, extract W3C traceparent, and enrich gameplay span attributes ([#40](https://github.com/Mistral-valaise/open-skribbl/pull/40))
- **marketing**: upgrade Kritzel promo video with CC-BY lofi music, ops blueprint outro & README banner ([#37](https://github.com/Mistral-valaise/open-skribbl/pull/37))

### Fixed

- **container**: run apk upgrade --no-cache in runtime image to patch Alpine CVEs ([#41](https://github.com/Mistral-valaise/open-skribbl/pull/41))
- **deploy**: fail closed on incomplete preflight checks (AC-016-30) ([#31](https://github.com/Mistral-valaise/open-skribbl/pull/31))

### Changed

- **readme**: add live demo link (kritzel.mistraln.de) ([#39](https://github.com/Mistral-valaise/open-skribbl/pull/39))

## [1.2.0] - 2026-12-14

### Added

- **ops**: add drain-safe rollout control and calculated release gates (AC-012-16..17, AC-017-35..36) ([#32](https://github.com/Mistral-valaise/open-skribbl/pull/32))

## [1.1.1] - 2026-12-10

### Fixed

- **docker**: update node:22-alpine digest to Alpine 3.25.0 to patch 7 HIGH CVEs ([#29](https://github.com/Mistral-valaise/open-skribbl/pull/29))
- **ci**: wait for in-progress CI and Release runs in OpenShift demo guard ([#28](https://github.com/Mistral-valaise/open-skribbl/pull/28))

## [1.1.0] - 2026-12-10

### Added

- security hardening, private room access, host controls, UX upgrades and Team Battle (v1.1.0) ([#25](https://github.com/Mistral-valaise/open-skribbl/pull/25))
- **devops**: harden CI/CD, add OSS governance, and split Helm charts (specs 016, 017)

### Fixed

- **ci**: enable Actions PR creation and harden Prepare Release workflow ([#19](https://github.com/Mistral-valaise/open-skribbl/pull/19))
- **observability**: parameterize Loki data dir for Helm (/var/loki) and Compose (/loki) ([#18](https://github.com/Mistral-valaise/open-skribbl/pull/18))

### Changed

- Build the JavaScript on the build platform, not under emulation (AC-017-29)

## [1.0.0] - 2026-11-27

The first release: the complete game, a way to host it in one command, and a release process that publishes only an image that was tested, scanned and signed.

### The game

- Private rooms by link or six-character code for 2 to 12 players plus spectators, with host settings for rounds, draw time, word choices, hints, difficulty and custom words.
- Drawing with brush, eraser, fill, undo, redo and clear on mouse, touch and stylus; the same picture for everyone.
- Guessing that tolerates accents, umlauts and spacing, with close-guess notices and a separate chat for players who already guessed.
- Scoring by speed: 100 to 500 points for a guess, 50 more for the first one, and for the drawer half of what the guessers average, so that a game for two is not a permanent tie.
- Reconnect without losing points, late join, host migration, reactions, likes, a podium and a gallery of all drawings with PNG download.
- Solo mode against the computer with a personal best.
- English, German, Spanish and French, for the interface and the word lists.
- Dark and light theme, layouts from phone to desktop, keyboard and screen-reader support. On a phone the drawing, the newest chat line and the input stay in view while the keyboard is open.
- No ads, no accounts, no tracking: every request goes to the server that hosts the game.

### Hosting and operations

- One container image for `linux/amd64` and `linux/arm64` that needs no database and no configuration.
- Optional OpenTelemetry metrics, traces and logs over OTLP/HTTP, off by default, with a local stack of collector, Prometheus, Loki, Tempo and Grafana, dashboards, and service level objectives generated with Sloth.
- A Helm chart for Kubernetes and OpenShift, and a workflow that deploys a demo to the OpenShift Developer Sandbox.

### Release and security

- Releases promote an image instead of building one: the image of a commit is built once, played through by the test suite, scanned with Trivy and signed with cosign before `latest`, the version tags or `edge` point to it.
- Every release carries a software bill of materials and build provenance, and states the digest it was made from.
- Dependency audit, dependency review, CodeQL and a secret scan run on every change and weekly; the released image is rescanned weekly.
- Every GitHub Action and tool image the workflows use is pinned to a commit or digest.

### Credits

- Created by [Mistral N](https://mistraln.de/). The interface names its author in the footer of the home, join and solo screens.

[1.4.0]: https://github.com/Mistral-valaise/open-skribbl/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/Mistral-valaise/open-skribbl/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/Mistral-valaise/open-skribbl/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/Mistral-valaise/open-skribbl/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/Mistral-valaise/open-skribbl/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/Mistral-valaise/open-skribbl/releases/tag/v1.0.0
