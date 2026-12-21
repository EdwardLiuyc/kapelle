# Config

Five sources set configuration that does not belong in a run file (M2-7, #37;
M11-4, #478; #652):

- **User level** — `$XDG_CONFIG_HOME/kapelle/config.json`, or
  `~/.config/kapelle/config.json` when `XDG_CONFIG_HOME` is unset or relative.
  Holds the daemon-wide knobs, `port` and `permissionTimeoutMs`. One daemon
  serves every added repository (M2-1), so these cannot come from one
  repository's file.
- **Client level** — `$XDG_CONFIG_HOME/kapelle/client.json`, beside the user
  file. Holds `daemonAddress` and `accessKey` for a client that reaches a
  daemon elsewhere. The daemon never reads it.
- **Screen level** — `$XDG_CONFIG_HOME/kapelle/tui.json`, beside the client
  file. Holds the chat screen's own choices: the sidebar's `logo` and the
  exit `scrollback` (#670). Only the full-screen chat reads it, and `/logo`
  writes it.
- **Project level** — `<repo>/.kapelle/config.json`. Holds the run defaults:
  `stallIdleMs`, `stallRepeatCount`, `ttlMs`, `maxConcurrency` and
  `retentionMs`, plus `orchestratorTurnCap` for new rooms and `linkPaths` for
  new worktrees. **Commit it if you want
  to** (#129). It used to be
  uncommittable, because `.kapelle/` also held worktrees and run records and
  `checkStateDir` refused a repository that tracked it; that state now lives
  in `$XDG_STATE_HOME/kapelle/repos/<name>-<hash>/`, so this file is the only
  thing kapelle reads from inside your repository. You write it by hand, or with
  `/config` in the chat (M10-5), which saves through the daemon's `PATCH /config`;
  a safe invalid file can be replaced through `PUT /config` (#504).
  Nothing else creates it, and no preflight looks at it.
  A room reads it from the repository of its own `cwd`. One exception: a
  participant with its own `cwd` (M11-2) gets the `linkPaths` of the
  repository it works in. The room's watchdog limits, turn cap and retention
  still come from the room's repository. A chat (M11-13) reads its stall limits
  from the repository of its own `cwd`; a chat with no `cwd` has no project
  file, so it uses the defaults.
- **Environment** — `KAPELLE_*`. Overrides the user and project files; it does
  not set the client connection. For the run knobs an explicit run-file value
  still wins.

The user, client and project files are strict: an unknown key or a wrong
type is refused naming the file and the key, because a silently-ignored
`stallIdleMs` typo is a watchdog that never fires. A missing file is no
opinion, never an error. The screen file is the one lenient file: a screen
choice must never stop the chat. Only `/config` creates the project file, and
only `/logo` creates the screen file; nothing creates the user or client file.
Unknown `KAPELLE_*` names are the one warning path: the prefix is
also the secret namespace (`SECRET_PREFIX`, stripped from every harness), so an
unknown name may be a secret rather than a typo.

## The folders and their checks

kapelle checks each folder and file that holds a token, a key or a setting
before it reads it: the runtime and state folders, the user and project
config files, `client.json`, `tui.json` and `people.json`. On Linux and macOS each one
must be a real folder or a plain file, not a link, owned by you, with a closed
mode. The tables below give each file's mode rule. A failed check is a refusal
that names the path.

On Windows (M13 D2, D3):

- The config and state folders are in the same places under `%USERPROFILE%`:
  `.config\kapelle` and `.local\state\kapelle`. The runtime folder, which
  holds `daemon.json`, is not in the temp folder; where it is, is in
  [`docs/CLIENT-API.md`](CLIENT-API.md#find-the-daemon).
- Windows has no Unix owner or mode, so the checks keep only "a real folder or
  a plain file, not a link". A junction counts as a link. The default folders
  are inside your own profile, which other normal users cannot write. The
  project file is in your checkout instead, so the checkout's own permissions
  guard it: whoever can write the checkout can already write the code the
  harness runs.
- **Do not point an `XDG_*` variable at a shared folder on Windows.** No
  owner check protects it there, so another user who can write that folder
  could read or replace the token.
- An `XDG_RUNTIME_DIR`, `XDG_STATE_HOME` or `XDG_CONFIG_HOME` that starts at a
  root with no drive letter, such as `/c/Users/me/state`, is refused before
  anything is written: one line that names the variable, then exit 1. Node
  reads such a value as a path on the current drive. Use a drive path
  (`C:\Users\me\state`) or a network path (`\\server\share\state`).
  `LOCALAPPDATA` follows the same rule when kapelle uses it for the runtime
  folder; an empty or relative `LOCALAPPDATA` means
  `%USERPROFILE%\AppData\Local`.

Legend: **✅ happy** · **⚠ warning** · **❌ bad**.

## Where each config is read

| Config | Read by | Not read by |
| --- | --- | --- |
| User file | the daemon's start, however it is reached: `kapelle daemon start` or bare `kapelle` starting one (M9-2) | in-process CLI, merge, sweep |
| Client file | `cli.ts` for daemon-facing HTTP calls and the bare-client auto-start decision; `chat.ts` and `chat/`; the non-detached `run --file` and `kapelle demo` checks read it only to refuse | the daemon process, explicit `kapelle daemon start`/`stop`, `merge`, `workspace`, sweep |
| Project file | `POST /repos`, `POST /runs` (each request), `POST /rooms` and each room the daemon restores at start (its stall limits and turn cap), `POST /chats` and each chat the daemon restores at start (its stall limits), `kapelle run --file`, `sweepBoot` per repository (not for a removed chat: see `retentionMs` under "Precedence and built-in floors"), `GET /config`, `PATCH /config` and `PUT /config` | plain `kapelle "prompt"`, `merge` |
| Screen file | the full-screen chat at its start; `/logo` writes it | the daemon, every CLI verb, the piped chat |
| `KAPELLE_*` env | the daemon's start (including bare `kapelle`), every run-default and room-cap resolution, `kapelle run --file`, a removed chat's retention window | plain prompt, merge |

## User file — `$XDG_CONFIG_HOME/kapelle/config.json`

Daemon-wide knobs only: `port` and `permissionTimeoutMs`. Any failure here
refuses the daemon start (one line, exit 1), before the instance claim.

| Path | Case | Example | Result |
| --- | --- | --- | --- |
| ✅ | file absent | — | no opinion → env → built-in (4719 / 120 s) |
| ✅ | valid port | `{"port": 4719}` | daemon binds 4719 |
| ✅ | ephemeral port | `{"port": 0}` | OS picks; `daemon.json` records the real port |
| ✅ | valid timeout | `{"permissionTimeoutMs": 5000}` | unanswered permission denied after 5 s |
| ✅ | both | `{"port": 0, "permissionTimeoutMs": 1500}` | both applied; flags/env still win |
| ❌ | unknown key | `{"post": 5000}` | `<path>: unknown key "post". Known: port, permissionTimeoutMs.` |
| ❌ | wrong-layer key | `{"ttlMs": 1}` | `<path>: "ttlMs" is a per-repository knob; put it in <repo>/.kapelle/config.json.` |
| ❌ | wrong type | `{"port": "5000"}` | `<path>: "port" must be a whole number 0 or greater; got "5000".` |
| ❌ | port out of range | `-1`, `70000`, `1.5` | whole-number rule, or `must be a port 0-65535; got N.` |
| ❌ | timeout bad | `0`, `-5`, `"soon"`, `2147483648` | `must be a number of milliseconds above 0 and at most 2147483647` |
| ❌ | invalid JSON | `{port: 1}` | `<path> is not valid JSON: …` |
| ❌ | not an object | `[]`, `null`, `42`, `"x"` | `<path> must be a JSON object.` |
| ❌ | unreadable | `chmod 000` | `cannot read <path>: …` |
| ❌ | a directory, a symlink, someone else's, or group/other-writable | `chmod 666` | `<path> must be a plain file owned by you and not writable by anyone else.` |
| ⚠ | — | — | files never warn; strict refusal is the only failure mode |

## Client file — `$XDG_CONFIG_HOME/kapelle/client.json`

Client-local connection settings only. The daemon never reads this file; on a
remote client there need not be a daemon or `config.json` on that machine.
The file must be a plain file owned by you with mode exactly `0600`, because it
holds a credential. A stricter `0400` is refused too, as decided at pickup (#478).

```json
{
  "daemonAddress": "http://127.0.0.1:4719",
  "accessKey": "replace-with-a-person-key"
}
```

`daemonAddress` must be exactly `http://127.0.0.1:<port>`: no HTTPS, host
name, path, query, fragment or credentials. That loopback form is what an SSH
tunnel reaches today (D6). `accessKey` is sent as the bearer token. Use a
person key issued on the daemon's machine with `kapelle daemon key add
<person> --label <label>`; the command prints the clear key once, and the
person keys survive daemon restarts. A local client with no client file still
reads `daemon.json`, whose separate operator token is regenerated at each
daemon start. The key must be a bearer token: one or more letters, digits, or
`-._~+/`, then optional `=` padding. The key must never appear in a URL,
request path or log.

Both keys must be present together. A missing file or `{}` is no opinion and
falls back to `daemon.json`. A present setting wins over `daemon.json`: the
client never starts a daemon and never reads the runtime file. If the
configured daemon does not answer, the error names the address it tried.

`kapelle daemon stop` only reads the local `daemon.json`; it never stops a
daemon named by this file. When a configured daemon refuses its API version,
the message says to stop it on the machine that runs it. A chat that loses the
daemon tells a configured client to check the SSH tunnel on its local port or
the remote daemon, then reconnect with `kapelle chat`; a local client is told
to start the daemon. When no room is open and the daemon refuses the key
(`401`), a configured client is told that the `accessKey` is cancelled or
wrong, and to add a new key on the daemon's machine; a local client is told to
run `kapelle chat` again, which reads `daemon.json` again. `kapelle demo` is
refused because its folder and `demo-agent.mjs` are local; run it on the daemon
machine instead.

With a client setting active, a non-detached `kapelle run --file` is refused
with a message that points to `--detach`; running it locally would put the
harness on the wrong machine. A one-shot `kapelle "<prompt>"` still runs
locally by design: only `run --file` has a daemon-backed `--detach` path.
`--detach` is the supported remote run path. With a client setting active, a
folder sent to the daemon (`--cwd` on `run --detach`, `chat new`, or a `loop`
start; `kapelle daemon add`; or a chat form) is sent as typed and resolved on
the daemon machine: `~` and a relative path start from the daemon user's home,
and no `--cwd` means that home (M11-5). Quote a `~` on the command line, as in
`--cwd '~/app'`, or the local shell expands it to the local home. Folder
completion in the chat asks the daemon too. `kapelle loop` and `kapelle loop
list` ask the daemon for recipes and read its own recipe folders (M11-6).
`kapelle room …` still reads the local folder (M11 D7). The rule is in
[`docs/CLIENT-API.md`](CLIENT-API.md#rules-for-every-request).

| Case | Result |
| --- | --- |
| file absent, or `{}` | no opinion; use `daemon.json` |
| valid pair | use the configured origin and bearer key |
| only one key | refused: both must be set together |
| unknown key | refused, naming the known keys |
| not a plain file owned by you, or mode other than `0600` (including `0400`) | refused |
| bad address or invalid key | refused; the key is not echoed |
| `kapelle demo` | refused: its folder and agent are local |
| non-detached `kapelle run --file` | refused; use `--detach` |

## Screen file — `$XDG_CONFIG_HOME/kapelle/tui.json`

The full-screen chat's own choices (#652). It is apart from `client.json`,
which holds the access key and stays strict: a typo in a screen choice must
never stop the chat from connecting. On Windows it is
`%USERPROFILE%\.config\kapelle\tui.json`.

```json
{ "logo": "score", "scrollback": "hint" }
```

`logo` is the style drawn at the top of the sidebar: `sunset`, `ocean`,
`code`, `score` or `k`. `/logo` alone opens a pick list with a preview, and
`/logo <name>` switches at once; either one saves the file, keeping every
other key in it as written. A save writes only over a file it has read —
absent, or checked and parsed — and says the logo was not saved otherwise.
The chat makes the
folder when it is missing (mode `0700`), writes a new file with mode `0600`,
and renames it into place, so a crash never leaves half a file.

`scrollback` (#670) is what the full-screen chat leaves on the terminal when
it exits: `hint` prints the exit line and any error only, `full` prints the
whole transcript first, as it did before #670. `full` costs a long room about
half a second at 50k entries (`docs/FINDINGS.md`); `hint` skips that render.
It is read once at start. A piped `kapelle chat` is not affected.

| Case | Result |
| --- | --- |
| file absent | `score`, `hint` |
| a known `logo` | that logo |
| a known `scrollback` | that scrollback |
| an unknown name, another key only, a wrong type | each key takes its own default (`score` / `hint`); the chat starts as before |
| invalid JSON, JSON that holds no object, or a read or a check that fails | the defaults; the chat starts as before. `/logo` leaves the file as it is and says the logo was not saved |
| not a plain file owned by you with mode `0600`; on Windows, a link | not read; `score`, `hint`. `/logo` leaves the file as it is and says the logo was not saved |
| the save fails | the logo stays for this run; the status line says it was not saved |

## Project file — `<repo>/.kapelle/config.json`

Per-run defaults, retention, the orchestrator's turn cap, and the paths a new
worktree links from the main checkout. A bad file surfaces per read site:
`POST /repos` → 400; `POST /runs` → 400; `kapelle run --file` → exit 1; the
boot sweep → `cannot sweep <root>: …` notice and only that repository is
skipped. The daemon keeps booting and serving the rest.

| Path | Case | Example | Result |
| --- | --- | --- | --- |
| ✅ | file absent | — | no opinion → env → built-ins |
| ✅ | idle threshold | `{"stallIdleMs": 1000}` | stall warning after 1 s; `0` disables |
| ✅ | repeat threshold | `{"stallRepeatCount": 3}` | repeat warning at 3 in a row; `0` disables |
| ✅ | TTL | `{"ttlMs": 60000}` | cancel at 60 s; `0` disables |
| ✅ | concurrency | `{"maxConcurrency": 2}` | run-file default parallelism 2 (minimum 1) |
| ✅ | retention | `{"retentionMs": 86400000}` | this repo's terminal runs and dismissed rooms reaped after 1 day; `0` = reap on next sweep |
| ✅ | orchestrator cap | `{"orchestratorTurnCap": 12}` | new rooms allow 12 worker messages from the orchestrator (minimum 1; default 40) |
| ✅ | linked paths | `{"linkPaths": ["node_modules"]}` | each new run-task and room-participant checkout mirrors the path from the main checkout; a refused file link becomes a copy; a missing path is skipped |
| ✅ | all seven | — | all applied (a run-file value still wins for the run knobs) |
| ❌ | unknown key | `{"stallIdle": 1}` | `<path>: unknown key "stallIdle". Known: stallIdleMs, stallRepeatCount, ttlMs, maxConcurrency, retentionMs, orchestratorTurnCap, linkPaths.` |
| ❌ | wrong-layer key | `{"port": 5000}` | `<path>: "port" is daemon-wide; put it in <user-config-path>.` |
| ❌ | wrong type | `{"ttlMs": "soon"}`, `{"maxConcurrency": 1.5}`, `{"linkPaths": "node_modules"}` | whole-number rule naming the key, or the `linkPaths` array rule |
| ❌ | bad link path | `{"linkPaths": ["/x"]}`, `["../x"]`, `["a", "a/b"]`, `[".git"]`, `["sub/.git"]`, `42` | entry-specific rule naming the file and `linkPaths[i]` |
| ❌ | tracked / escaping link | `{"linkPaths": ["README.md"]}`, a path or a directory entry whose real target leaves the checkout | refused when the repository is added, a run starts, a room opens, or `PATCH`/`PUT /config` writes, as `invalid_config`; the path and its entries are checked again when a checkout is made |
| ❌ | link git would see | an untracked path no ignore rule matches | refused when a checkout is made: the task fails, or the room's add is a 400 `invalid_config`; the links are removed again |
| ❌ | out of range | negatives; `{"maxConcurrency": 0}`, `{"orchestratorTurnCap": 0}` | `0 or greater` (watchdog/retention) or `1 or greater` (concurrency/cap) |
| ❌ | invalid JSON / non-object | — | a structural refusal everywhere except `/config`, which shows a `200` invalid view so the file can be replaced |
| ❌ | unreadable | — | `cannot read <path>: …`; `/config` refuses it as unsafe and does not offer replacement |
| ⚠ | — | — | files never warn |

A linked path is **shared state, not a copy**, except for the file-copy
fallback below: the symlink points at the main checkout, so a task that writes
through it writes the operator's file, and an install in one checkout can
mutate the directory every task shares. List paths workers only read. A nested
entry needs its parent folders in the checkout already; the linker does not
create them. The links are absolute, so moving the repository
(`kapelle workspace move`) leaves them pointing at the old path.

On Windows a normal user cannot make a file symlink. Folders keep their
junction. If a file symlink is refused with `EPERM` or `EACCES`, kapelle copies
the file with `COPYFILE_EXCL`, so it never overwrites an existing file, and
prints one notice per copy. The fallback is not gated on platform: a POSIX
filesystem that refuses symlinks copies too, with a neutral notice. Windows
gets the Developer Mode advice:

```text
Windows refused a file link, so kapelle copied <path> into this worktree.
Turn on Developer Mode (Settings → System → For developers) to get links next time.
```

A copied file belongs to that checkout. A checkout that is rolled back leaves
no notice. If the copy itself fails, the checkout is refused with a
`LinkPathError` naming the path and the copy error.

A symlink that is a top-level entry of a linked directory must resolve inside
the main checkout. One that leaves it, or is dangling, is refused with
`invalid_config` naming `linkPaths[i]` and the entry; it is not skipped. The
listed path and its entries are resolved again when each checkout is made,
because either can be swapped for an outside symlink after the config was
validated.

A mirror link names a path, not a real target (#447). If that path in the
main checkout is later swapped for a symlink to an outside folder, the
checkout's link then points outside too. The path guard covers only the
client's own file requests (`fs/*`). Every mirror link resolves into the main
checkout, outside the agent's own checkout, so the guard refuses a write
through any mirror link, swapped or not, in every mode. It refuses a read in
`safe` mode, and in the other modes unless `allowReadOutsideRoot` is on. A
harness that reads or writes through its own process, with its shell or its
own file tools, is outside the guard; most harnesses send no `fs/*` at all
(`docs/FINDINGS.md` §M0-1, §M9-1 re-measure).

### Editing it in the chat — `/config`

`/config` opens a form for the repository of the room on screen, or for the folder
the chat started in when no room is open. A chat refuses `/config` and says to open a
room first, and its menu has no `config …` row. When that folder's repository is not
added, the chat asks to add it first, as `/new` does. The form lists every project
key with the file's value, and the value in use with its source: `default`, `config`
or `env`. Enter edits a value; a blank value removes the key, so its default applies
again. `linkPaths` is a JSON array, such as `["node_modules"]`. The save row sends
only the changed keys. On a pipe, `/config` prints the same rows for a valid file and
edits nothing.

The daemon checks each value with the rules above before it writes, and the
`linkPaths` the file will hold are also checked against git, as `POST /repos` does.
It never writes a default. A safe file whose content is invalid opens with the
validation error above the rows; saving valid values replaces the whole file through
`PUT /config`. The form warns that any key not entered is removed. Unsafe paths — a
symlink, a non-file, another owner, a file you cannot read, a group/other-writable
file, or a linked `.kapelle` — are refused and left alone. Only `/config` refuses a
linked `.kapelle`; the other config readers keep their read-only behavior.
`PATCH /config` still only merges changed keys into a valid file. A new file is
`0644` whatever the umask; an existing file keeps its mode. A saved value applies to
later runs, new rooms, the next sweep and new checkouts, not to work already underway.
On a pipe, `/config` prints the refusal and says to fix the file by hand or use
`/config` on a terminal to replace it.

## Environment — `KAPELLE_*`

`linkPaths` has no `KAPELLE_*` twin: it is a list of paths relative to one
checkout, and a daemon-wide value would be read against every added
repository. Keep it in the repository's own config. `KAPELLE_LINK_PATHS` is
an unknown name: it warns and is ignored.

Known names are validated and override both files; unknown names are the only
warning path. An offending known value blocks the daemon start and a
`kapelle run --file` the same way a file error does.

| Path | Case | Example | Result |
| --- | --- | --- | --- |
| ✅ | known + valid | `KAPELLE_TTL_MS=60000` | beats project config, loses to run file |
| ✅ | unset | — | no opinion |
| ⚠ | unknown name | `KAPELLE_FOO=1`, `KAPELLE_TOKEN=…` | warns once: `! unknown KAPELLE_* env ignored as config: KAPELLE_FOO. Known: KAPELLE_PORT, …`; ignored; still stripped from harness env by `resolveEnv`. Advisory, so `--quiet` drops it |
| ❌ | known but empty | `KAPELLE_TTL_MS=` | `KAPELLE_TTL_MS is set but empty.` |
| ❌ | known non-numeric | `KAPELLE_TTL_MS=soon` | `KAPELLE_TTL_MS must be a number; got "soon".` |
| ❌ | known wrong range | `KAPELLE_MAX_CONCURRENCY=0` | `… must be a whole number 1 or greater; got 0.` |
| ❌ | port out of range | `KAPELLE_PORT=70000` | `KAPELLE_PORT must be a port 0-65535; got 70000.` |
| ❌ | timeout out of range | `KAPELLE_PERMISSION_TIMEOUT_MS=0` | `… must be a number of milliseconds above 0 and at most 2147483647; got 0.` |

Known name → knob → accepted values:

| Env var | Knob | Accepts |
| --- | --- | --- |
| `KAPELLE_PORT` | `port` | integer 0–65535 |
| `KAPELLE_PERMISSION_TIMEOUT_MS` | `permissionTimeoutMs` | number > 0, ≤ 2147483647 |
| `KAPELLE_STALL_IDLE_MS` | `stallIdleMs` | integer ≥ 0 |
| `KAPELLE_STALL_REPEAT_COUNT` | `stallRepeatCount` | integer ≥ 0 |
| `KAPELLE_TTL_MS` | `ttlMs` | integer ≥ 0 |
| `KAPELLE_MAX_CONCURRENCY` | `maxConcurrency` | integer ≥ 1 |
| `KAPELLE_RETENTION_MS` | `retentionMs` | integer ≥ 0 |
| `KAPELLE_ORCHESTRATOR_TURN_CAP` | `orchestratorTurnCap` | integer ≥ 1 |

## Precedence and built-in floors

| Knob group | High → low | Built-in floor |
| --- | --- | --- |
| `stallIdleMs`, `stallRepeatCount`, `ttlMs`, `maxConcurrency` | task value → run-file run-level → `KAPELLE_*` → project config → default | 300 000 ms / 8 / 3 600 000 ms / 4 |
| `port`, `permissionTimeoutMs` | CLI flag → `KAPELLE_*` → user config → default | 4719 / 120 000 ms |
| `retentionMs` | `sweepBoot` option (tests) → `KAPELLE_RETENTION_MS` → project config → default; a removed chat skips the project config (M11-14) | 30 days |
| `orchestratorTurnCap` | room PATCH → `KAPELLE_ORCHESTRATOR_TURN_CAP` → project config → default | 40 |
| `linkPaths` | project config only (no env, no run-file field) | no links |
| `daemonAddress`, `accessKey` | client config only (no env or flag) | none; use `daemon.json` when the client file is absent or empty |

Notes:

- `--permission-timeout` is seconds; the env and file forms are milliseconds.
- Project config is re-read on every request/run (edit without a restart);
  the user config is read once at daemon start. `KAPELLE_*` is read at daemon
  start for the daemon-wide knobs, then re-read for every run-default
  resolution and per repository by the boot sweep.
- The client connection is read by each client command that needs a daemon;
  it has no environment or command-line override.
- `0` is a meaningful watchdog value (signal disabled) and a meaningful
  `retentionMs` (reap every terminal run, dismissed room and removed chat on the next sweep); `port: 0` means
  an OS-chosen port.

## Where this lives

- `core/config.ts` — key sets, value rules, both daemon/project file readers,
  the `KAPELLE_*` reader, `warnUnknownConfigEnv`, `resolveRunDefaults`,
  `DEFAULT_RETENTION_MS`, `resolveRetentionMs`, `resolveOrchestratorTurnCap`,
  `readProjectLinkPaths`, and for `/config` `projectConfigView`,
  `saveProjectConfig` and `replaceProjectConfig`.
- `client/daemon.ts` — `clientConfigPath`, the strict `client.json` reader,
  the client-over-`daemon.json` resolver, the HTTP transport and version check.
- `client/config.ts` — the `/config` rows as lines, the invalid-file lines, and the
  form's values as a `PATCH` or `PUT /config` body.
- `core/worktree.ts` — `openWorktrees` plans and makes the `linkPaths` mirrors,
  and refuses a tracked, escaping, or still-visible link, or an escaping or
  dangling entry of a linked directory.
- `daemon/main.ts` — `DEFAULT_PORT` / `DEFAULT_PERMISSION_TIMEOUT_S` and flag
  resolution.
- `daemon/routes/repos.ts` — `postRepo`, `GET /config`, `PATCH /config`,
  `PUT /config`.
- `daemon/routes/runs.ts` — `postRun`.
- `cli.ts` — `findDaemon`, the M11-4 `run --file` and `demo` refusals,
  `runFromFile`, and the project-config defaults for `--file`.
- `chat/common.ts` — the screen's `client.json`-first address read.
- `client/tui.ts` — `tuiConfigPath`, the lenient `tui.json` reader and its
  save; `chat/tui/logo.ts` draws the logos.
- `core/runfile.ts` — `RunDefaults` and the task > run > config > built-in chain.
- `core/sweep.ts` — the boot sweep and its use of the per-repository retention
  window.
- `core/watchdog.ts` — `WATCHDOG_DEFAULTS`.
- `protocol/registry.ts` — `SECRET_PREFIX`, the reserved `KAPELLE_*` namespace.
