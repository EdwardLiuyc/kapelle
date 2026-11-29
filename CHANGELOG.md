# Changelog

What changed in each version that a user can see. A release writes its section;
`docs/RELEASING.md` says how.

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

- **Breaking, after 0.3.0, not released yet:** the hall room is gone, and the API is
  now 2.0. A chat is one agent with its own record and log; `/chat`, "new chat …",
  `kapelle chat list`, `kapelle chat attach @name` and `kapelle chat scratch` use
  chats. A removed chat no longer shows at start. The daemon no longer opens the hall: its agents stop, and none
  moves to a chat. `/rooms/hall`, the `hall` field, `hall_permanent` and
  `/rooms/:id/scratch` are removed, with nothing kept for an old client (#559). Remove
  the old hall by hand, in this order. `<stateDir>` is `~/.local/state/kapelle`, or
  `$XDG_STATE_HOME/kapelle`:
  - each checkout `<stateDir>/repos/<name>-<hash>/wt/hall/p-*`, with
    `git worktree remove <path>` in its repository;
  - each branch `kapelle/hall/*`, with `git branch -D <branch>` in that repository;
  - the hall's record and log, `<stateDir>/repos/hall-<hash>/`;
  - the hall's folder, `<stateDir>/hall/`;
  - its scratch folders, `<stateDir>/scratch/hall/`.
- Git 2.36 is now required. Older Git skips worktree cleanup rather than guessing at
  paths (#532).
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
