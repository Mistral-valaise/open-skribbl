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

## Out of scope

- Team Battle mode, game presets, custom word pack import/export (scheduled for later specs/milestones).
