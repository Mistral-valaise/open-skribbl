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
- In the lobby, the host can choose between four game modes/presets (`Classic`, `Quick Game`, `Custom`, and `Team Battle`) built on one pure rules engine in `packages/shared`, save reusable local host presets and custom word packs in `localStorage`, and import/export custom word lists as `.txt` files locally.
- In `Team Battle` (`mode: 'team'`), players are balanced across Team A and Team B (distinguished by design tokens, labels, and icons—never color alone), can switch teams or be shuffled by the host in the lobby, alternate drawer turns between teams, guess only for their own team's drawer, and see team totals, crowned team winners, and deterministic match awards on the scoreboard and results screen.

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

### Game modes, presets, local word packs, Team Battle and match awards

- **Modes and presets**: `GAME_PRESETS` (`classic`, `quick`, `custom`, `team`) are defined once in `packages/shared/src/constants.ts`. `classic` preserves classic scoring and turn rotation unchanged; `quick` applies a short preset (`rounds: 2`, `drawTime: 60`, `wordChoices: 3`, `hints: 2`, `difficulty: 'mixed'`, `mode: 'classic'`) in one click; `custom` opens local reusable host presets and custom word pack tools; `team` enables Team Battle (`mode: 'team'`).
- **Local host presets and word packs**: Hosts can save, apply, and delete named settings presets and custom word packs in browser `localStorage` (`kritzel.hostPresets`, `kritzel.wordPacks`) and import/export `.txt` word lists locally using `parseCustomWords` with zero server storage and zero external network calls.
- **Team Battle roster and balancing**:
  - Teams are `'a'` (Team A) and `'b'` (Team B), rendered with design-token accents (`info` + shield icon for Team A, `warning` + flame/star icon for Team B) plus text labels so color is never the sole indicator.
  - Enabling `mode: 'team'` assigns seated players in balanced alternating join order (`a`, `b`, `a`, `b`, …). Joining players (including mid-game late joins) and spectators switching to `player` are automatically placed on the smaller team (`a` on tie).
  - In the lobby while `mode === 'team'`, participants can switch teams (`player.team.set`; host may also move any lobby player) and the host can shuffle teams (`teams.shuffle`, Fisher-Yates using `ctx.random` into balanced halves).
- **Team Battle turns and isolation**:
  - Drawer order interleaves Team A and Team B players (`a1, b1, a2, b2, …`); when a round ends on Team A (odd player count), the next round starts with Team B to prevent back-to-back turns for the same team.
  - Only connected, non-waiting players on the active drawer's team are included in `turn.guesserIds` and may guess or earn points for their team.
  - Opposing team members and spectators observe the drawing: their guesses matching or close to the secret word are blocked (`message_blocked`), and `viewFor` strictly withholds `word` until `turnEnd`/`gameEnd`.
  - Team Battle handles odd player counts, late joins, disconnects/reconnects, host migration, spectators, and rematches (`playAgain` / `returnToLobby` preserve lobby teams while clearing scores and stats) deterministically in `reduce`.
- **Team totals, tie-breaking, and match awards**:
  - `teamScores` sums all points earned by players on each team (including players who left after scoring).
  - Winning team tie-breaker order: (1) highest `teamScores`, (2) lowest average correct guess time (`avgGuessMs`, finite beats `null`), (3) `'tie'`.
  - Deterministic match awards computed in `packages/shared`:
    - `fastest_guesser`: lowest single correct guess elapsed ms (tie-breaker: earliest turn, then chronological record order).
    - `crowd_favorite`: drawer of the gallery favorite drawing with `likesUp > 0` (tie-breaker: earliest turn).
    - `sharpshooter`: most correct guesses >= 1 (tie-breaker: lowest average guess time, then highest score, then lowest `joinedSeq`).
- **Solo mode compatibility**: Solo mode (`/solo`) remains directly reachable from Home (`App.tsx`) and preserves all `009-solo-mode.md` behavior.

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
- **AC-013-16** Game mode and presets (`classic`, `quick`, `custom`, `team`) share a single pure rules engine in `packages/shared`; `classic` rules and scoring remain unchanged; `quick` applies the documented short team-event preset (`2` rounds, `60s` draw time, `3` word choices) with one click.
- **AC-013-17** `custom` mode supports local-only reusable host presets and saved custom word packs in `localStorage`, plus `.txt` import/export with no server persistence and no external network calls.
- **AC-013-18** `team` mode (Team Battle) supports two named teams (`A` / `B`, using design tokens and icons, never color alone), automatic team balancing on join/shuffle, and optional lobby team switching (`player.team.set` / `teams.shuffle`).
- **AC-013-19** In Team Battle, drawer rotation alternates between teams; only teammates of the active drawer can guess and score points for their team; opposing team members observe and cannot leak or guess the secret word (`viewFor` enforces strict isolation).
- **AC-013-20** Team Battle handles odd player counts, late joins (auto-assigned to the smaller team), disconnects/reconnects, host migration, spectators, and rematches deterministically in the pure reducer.
- **AC-013-21** Scoreboard and Results screen display team totals first with individual contributions underneath, crown the winning team (with deterministic tie behavior: highest total score, then fastest average correct guess time, then tie), and compute deterministic match awards (e.g., Fastest Guesser, Crowd Favorite, Sharpshooter) with documented tie-breakers.
- **AC-013-22** Solo mode journey remains end-to-end reachable from Home (`App.tsx`) and passes all existing `009-solo-mode.md` tests.
- **AC-013-23** Every new visible UI string exists in `en`, `de`, `es`, and `fr`, and `pnpm spec:coverage --strict` passes 100%.

## Out of scope

- More than two teams, tournaments, persistent server-side accounts/teams, and bots (spec 101).
