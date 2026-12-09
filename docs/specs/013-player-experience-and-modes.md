# 013 — Player experience and host controls

|           |             |
| --------- | ----------- |
| Status    | Implemented |
| Milestone | M9          |

## Intent

Running a live party game with real groups requires practical room moderation and flexible participation without forcing players to recreate the room. Hosts need safe controls to moderate active turns (kick, skip, pause/resume, return to lobby, transfer host, lock/password), and participants need to switch between player and spectator seats cleanly in the lobby while preserving Classic game rules and accessibility.

## Behaviour

- During an active game, the host can remove a disruptive participant directly from the scoreboard (`player.kick`), skip the current choosing/drawing turn (`turn.skip`), pause and resume the turn (`game.pause` / `game.resume`), or return the entire room to the lobby (`game.returnToLobby`).
- In the lobby or during a game, the host can transfer host authority (`host.transfer`) to another connected active player, toggle room lock (`room.lock`), and set or clear an optional room password (`room.password.set`).
- In the lobby, any participant can toggle their own role between player and spectator (`player.role.set`) without leaving and rejoining, subject to `maxPlayers` and `MAX_SPECTATORS` caps.
- When joining a password-protected room, the join form prompts for the room password without ever placing passwords in URLs or query strings.
- All host controls, status banners, and error messages are accessible and localized in English, German, Spanish, and French.
- On coarse-pointer devices (phones and tablets), drawing color swatches meet >=44 px touch targets, the mobile toolbar presents tools and colors in a compact ergonomic two-row layout with visible scroll affordance, and the custom color picker uses a palette icon rather than an eyedropper pipette.
- On desktop pointers, the drawing canvas displays a live brush-size/color cursor ring preview; holding Shift constrains brush or eraser input to a straight line; stylus pen barrel-eraser input erases directly; and players can toggle a distraction-free focus canvas mode (exited with Escape).
- A discoverable keyboard-shortcut help modal (`?`), a "Skip to main content" link, modal focus trapping on `WordChoiceOverlay`, and a master volume slider plus a distinct close-guess audio cue improve accessibility and audio ergonomics.
- `WordMask` clearly communicates per-word letter counts for multi-word phrases without ever leaking unrevealed letters.
- `InviteCard` renders a 100% locally generated SVG QR code (zero external network calls, never containing passwords or session tokens), an optional Web Share button when `navigator.share` is available, and an estimated game duration calculated from room settings.
- `Gallery` provides lightbox inspection and stroke-by-stroke drawing replay using the shared `DrawingRenderer` while preserving local PNG export.

## Rules

### In-game moderation and turn controls

- **In-game kick (`player.kick`)**: Available to the host in both lobby and active game phases (scoreboard rows). Removes the target immediately, records their `clientId` in `bannedClientIds`, and applies existing drawer/player-count transitions.
- **Skip turn (`turn.skip`)**: Host-only during `choosing` or `drawing`. Clears any active pause and ends the turn immediately with reason `host_skipped` (drawer receives `0` points; guessers who already guessed keep their points).
- **Return to lobby (`game.returnToLobby`)**: Host-only in any non-lobby phase. Cancels all active game/pause timers, resets scores and waiting flags to `0`/`false`, clears `game` and `turn`, and returns the room to `lobby` while preserving participants, host, settings, lock, and password.
- **Pause and resume (`game.pause` / `game.resume`)**:
  - Host-only during active game phases (`choosing`, `drawing`, `turnEnd`).
  - Pausing freezes the remaining phase duration (`pauseRemainingMs`) and any pending hint timer, cancels active phase/hint/grace timers, closes any open stroke, and schedules a bounded auto-resume timer (`PAUSE_MAX_MS = 300_000`, 5 minutes).
  - While paused, drawing ops, word choices, and reactions are rejected with `not_allowed`; non-knower chat messages matching or close to the secret word are blocked with `message_blocked`.
  - Resuming (by host, auto-resume timeout, or host departure) restores the exact remaining phase duration, shifts `turn.startedAt` by the pause duration so scoring and subsequent hint timings stay accurate, re-schedules timers, and re-arms disconnect grace timers if needed.
  - Reconnecting while paused receives `paused: true` and the exact `pauseRemainingMs`.

### Host transfer and lobby role switching

- **Host transfer (`host.transfer`)**: Host-only; target must be a different, connected participant with role `player`. Transfers `hostId` immediately and emits a `new_host` system message.
- **Lobby role toggle (`player.role.set`)**: Allowed in `lobby` phase for any participant. Switching to `player` fails with `room_full` when seated players are already at `settings.maxPlayers`; switching to `spectator` fails with `room_full` when seated spectators are already at `MAX_SPECTATORS`.

### Drawing, accessibility, audio, invite QR and gallery replay

- **Touch targets and mobile toolbar**: Color swatches carry `pointer-coarse:size-11` (`44px`) on coarse pointers; the mobile toolbar splits tools/actions/sizes and colors into an ergonomic two-row layout with visible scroll affordance; the custom color picker displays a `Palette` icon.
- **Desktop drawing aids and focus mode**: Desktop mouse hover shows a scaled brush cursor ring matching current size and color; Shift + drag draws a straight two-point stroke segment from start to release; stylus pen barrel-eraser (`pointerType === 'pen'` with `button === 5` or `(buttons & 32) !== 0`) draws with `'eraser'` without altering the selected tool; focus canvas mode hides secondary chrome and exits on `Escape`.
- **Accessibility and audio**: A visible-on-focus "Skip to main content" link targets `#main-content`; pressing `?` or activating the help button opens a focus-trapped keyboard shortcuts dialog; `WordChoiceOverlay` traps keyboard focus inside its dialog; `SoundPlayer` supports a persisted master volume (`0..1`) and a distinct `closeGuess` audio effect extending Spec 011's seven base cues.
- **Multi-word mask hints**: `WordMask` derives per-word counts exclusively from the server-provided mask (e.g. `5, 4`) and never leaks hidden characters.
- **Local QR invite and duration estimate**: `InviteCard` encodes `<origin>/r/<CODE>` locally via a pure-TypeScript ISO 18004 QR matrix encoder (byte mode, ECC level M, versions 1–10) rendered as inline SVG with zero network calls, offers `navigator.share` when supported, and displays an estimated duration derived from rounds, draw time, and player count.
- **Gallery replay lightbox**: Clicking or replaying a gallery item opens a focus-trapped lightbox using `DrawingRenderer` to animate strokes and fills chronologically with play/pause, restart, scrubber, and local PNG download.

### Localization and compatibility

- Every new visible label, banner, button, prompt, and error message goes through `t()` with keys in `en`, `de`, `es`, and `fr`.
- Classic scoring, hint schedule, reconnect behavior, and existing `data-testid` attributes remain unchanged.

## Acceptance criteria

- **AC-013-01** The host can kick participants in-game from the scoreboard as well as in the lobby, immediately removing them and applying normal drawer/player-count rules.
- **AC-013-02** The host can skip the current choosing or drawing turn (`turn.skip`, ending with reason `host_skipped`) and return the room to the lobby mid-game (`game.returnToLobby`), resetting scores and active timers while preserving room settings and access controls.
- **AC-013-03** The host can pause (`game.pause`) and resume (`game.resume`) an active game with a bounded maximum pause duration (`PAUSE_MAX_MS = 5 minutes` auto-resume), preserving remaining phase and hint timers accurately across pause/resume and client reconnect.
- **AC-013-04** The host can manually transfer host authority (`host.transfer`) to another connected active player, while rejecting transfers to spectators, disconnected seats, or self.
- **AC-013-05** Lobby participants can toggle their own role between `player` and `spectator` (`player.role.set`) without leaving/rejoining, respecting `maxPlayers` and `MAX_SPECTATORS` capacity caps and rejecting toggles outside the lobby.
- **AC-013-06** Lobby, Game, and Join UI expose accessible controls for room lock, optional room password prompt (never placed in URLs/query strings), role toggle, host transfer, pause/resume, skip turn, in-game kick, and return to lobby, localized in `en`, `de`, `es`, and `fr`.
- **AC-013-07** All new host and participant controls preserve existing Classic game rules, scoring, reconnect flows, and accessibility without regressing existing `data-testid` contracts.
- **AC-013-08** Tablet and coarse-pointer color swatches meet >=44 px (`pointer-coarse:size-11`) touch targets, the mobile toolbar exposes tools and colors ergonomically in a compact two-row layout with visible scroll affordance, and the custom color picker uses a palette icon rather than an eyedropper pipette.
- **AC-013-09** Desktop canvas displays a live brush-size/color cursor ring preview; Shift constrains brush/eraser input to a straight line; stylus pen barrel-eraser erases cleanly; and a distraction-free/fullscreen canvas toggle exits on Escape.
- **AC-013-10** A discoverable keyboard-shortcut help modal (`?`), "Skip to main content" link, modal focus trap on `WordChoiceOverlay`, master volume slider, and distinct close-guess audio feedback in `soundPlayer.ts` are implemented and verified.
- **AC-013-11** `WordMask` shows word-length digit hints for multi-word phrases (e.g. `5, 4`) without leaking any hidden letters.
- **AC-013-12** `InviteCard` renders a 100% locally generated SVG QR code (zero external network calls, never containing passwords or tokens), optional `navigator.share` button, and estimated game duration computed from room settings.
- **AC-013-13** `Gallery` supports stroke-by-stroke replay and lightbox inspection by reusing `DrawingRenderer` while preserving local PNG export.
- **AC-013-14** Every new visible UI string exists in `en`, `de`, `es`, and `fr`.
- **AC-013-15** Mobile touch Playwright test (`e2e/mobile-drawing.mobile.spec.ts`) verifies touch drawing and controls on the `mobile-chrome` project.

## Out of scope

- Team Battle mode, game presets, custom word pack import/export (scheduled for later specs/milestones).
