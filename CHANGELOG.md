# Changelog

What changed in each version that a user can see. A release writes its section;
`docs/RELEASING.md` says how.

## 0.5.0

### Added

- Windows support. kapelle installed from npm works on Windows 10 and 11, on x64. The
  README's Windows section lists the limits (#686). This covers the folders and their
  checks (#627), starting an agent from an `.exe` or an npm `.cmd` launcher (#629),
  stopping a process tree (#635), old daemon and run records (#636, #644), folder Tab
  completion (#639), Windows path spellings (#645, #649, #667), long paths (#648), a
  `linkPaths` file copied when a link is refused (#655), Ctrl+C in `ask` mode (#656)
  and `kapelle workspace move` (#665).
- `POST /daemon/stop` stops the daemon cleanly. `kapelle daemon stop` uses it on
  Windows (#637).
- Each message and question answer has the name of the person who sent it. The screens
  show `you → ana` and `bob → ana`, and another person's message counts as unread
  (#602).
- `GET /version` names the daemon's system, so Tab completion follows a remote daemon's
  path rules (#639).
- The chat sidebar shows a logo. `/logo` picks one of five styles, saved in
  `$XDG_CONFIG_HOME/kapelle/tui.json` (#653).
- With no rooms and no chats, the chat shows a welcome screen with three first steps
  (#671).
- `/setup` shows each agent as its check ends, in a table. `POST /harnesses?stream`
  sends the find first, then one line per agent (#674).
- While a form row is open, the pop-up title names it, such as `new room › name`
  (#643).

### Changed

- `/leave` is now `/exit`, with `/quit` as a second name. A typed `/leave` goes to the
  agent as a message (#679).
- When the chat exits, it prints only the exit line and any error. Set `scrollback` in
  `tui.json` to print more (#673).
- `cmd` keeps a quoted part as one word, with `"..."` or `'...'`. A backslash is an
  ordinary character (#634).
- Copilot starts with `--context long_context` (#601).
- The agent forms have one picker for a ready agent or a typed command (#672).
- The `/chat` form says an empty folder means a scratch folder. The `/add` form shows
  the room's folder (#651).
- A tool call's detail comes from its input's shape, for every agent. kimi's `safe`
  sends `default`, because `plan` fails a turn on kimi 2.10.2 (#677).
- On Windows, `/term` says it is not available, and the terminal bell is the only
  notice (#638).
- The client API is now 2.6 (#602, #637, #639, #674).

### Fixed

- With no room open, a refused key no longer tells a remote client to check its SSH
  tunnel. The message names the refused key (#600).

## 0.4.0

### Added

- Chats: one agent outside every room, with its own log. A chat keeps its mode, model
  and level over a daemon restart, and `/remove` archives it (#569, #582, #584).
- `kapelle chat archive list` and `kapelle chat archive show <chatId>` read a removed
  chat (#589).
- A client can use a daemon on another machine: set its address and key in
  `$XDG_CONFIG_HOME/kapelle/client.json` (#566, #574). The daemon then gives the
  folders, Tab completion and loop recipes (#583, #590).
- People and their access keys: `kapelle daemon person add`, and
  `kapelle daemon key add | list | cancel`. A cancelled key stops working at once, with
  no restart (#593).
- The TUI status line shows a spinner and the time while an agent starts (#592).

### Changed

- Chats replace the hall. A chat refuses `@name`, `/add`, `/title`, `/cap`, `/role`,
  `/ff`, `/dismiss`, `/delete` and `/config`. The client API is now 2.0, with nothing
  kept for an old client. The old hall's checkouts stay until you remove them (#584).
- The daemon's boot cleanup finishes a cut-short chat remove, and removes an archived
  chat after the retention time (#581).
- Git 2.36 is now required. Older Git skips worktree cleanup rather than guessing at
  paths (#547).
- `ask` and `safe` never send `allow_always`. A request with no `allow_once` option is
  refused (#550).
- The CLI refuses an unknown flag by name, and prints the command's usage (#579).
- `run --file --detach --cwd '~/app'` and `kapelle daemon add '~/app'` now mean
  `$HOME/app`, not a folder named `~` (#583).
- A daemon boot leaves a run that another live process writes as it is.
  `DELETE /runs/:id` refuses it (#551).
- A kept tool-call title is cut at 1,000 characters (#578).
- The TUI sidebar has an empty row above the chats section (#588).

### Fixed

- A failed async event listener is logged, not left as an unhandled rejection (#546).

## 0.3.0

### Added

- The hall: a room the daemon always keeps, with no orchestrator. Its agents show as
  chats under `── chats ──` in the sidebar. `/chat` starts one from any view, and
  `kapelle chat list` prints each as `@name (hall)` (#519).
- `kapelle chat attach @name` on a pipe opens one hall chat (#525).
- `kapelle chat scratch [clean [--yes]]` lists the kept hall scratch folders, and
  removes the stale ones (#528).
- `/chat` and `/add` take `--cwd`, and their forms have a folder field. Each agent can
  work in its own repository, or in a folder with no git (#523).
- Pick an agent's thinking level: `@name /level` lists the model's levels, and
  `@name /level <id>` picks one (#508). `kapelle room add` takes `--level <id>` (#521).
- The TUI status line shows the thinking level (#512).
- `/config` opens a form for the project config, `.kapelle/config.json` (#503).

### Changed

- `/config` opens a config file whose content is not valid. It shows the error, and a
  save replaces the whole file (#529).
- A chat refuses `/title` and `/cap`, as it refuses `/add` (#522).

### Fixed

- When a room is deleted, the other chat screens say "the room was deleted". They no
  longer mark it as lost (#513).

## 0.2.0

### Added

- `--model <id>` for `kapelle loop` and `/loop`. The loop does not start when the
  orchestrator is not confirmed on that model (#460).
- `/loop` with no arguments opens a form: pick the folder, the recipe, the task, the
  agent and the model (#468).
- `kapelle demo`: a room with an offline demo agent. It needs no agent and no account
  (#472).
- A `starter` loop recipe ships in the package, and the README has a "Your first loop"
  section (#492).

### Changed

- When an agent fails to start, the next line names the login command, the stderr log,
  or `--verbose` (#486).

### Fixed

- A saved room whose participant's agent is no longer known now opens. That participant
  is set aside, and the rest of the room comes back (#459).
- `/new` and `/add` refuse an empty `--model` (#467).

## 0.1.0

The first release.
