# Stories: M1c

The index, the status of each milestone and how to read a story are in
[`docs/STORIES.md`](../STORIES.md).

## M1c — Watchdog, merge, and the M1 bar

**M1c-1 · `core/watchdog.ts` · M · needs M1b-2, M0-4**
One interval timer over all running tasks (default 60s). Two signals, both chosen because
they port across vendors: **idle** — no events for `stallIdleMs`; and **repeat** — the same
operation firing `stallRepeatCount` times consecutively (default ~8), the busy-loop case
idle time structurally cannot see. **Amended 2026-10-31 (#354):** an operation is the
title, kind, whole `rawInput` and first location (path and line), read when the call
completes or fails. The title alone was a false-positive source: claude names every shell
call `Terminal`, and none of the 195 same-title runs of 8 or more in our room logs was one
operation repeated (`docs/FINDINGS.md` §Repeat by tool title). Both signals warn and the task keeps running; the separate, longer
`ttlMs` calls `session/cancel`, preserves the branch and marks the task `timed_out`.
Every knob disabled at `0`. Best-effort throughout — one task's failure must never halt
the sweep.
**M0-4 fills in the TTL rung** (`docs/FINDINGS.md` §M0-4): every harness ended its turn
within 64 ms of `session/cancel`, sent nothing afterwards, and accepted a further prompt — so
**wait 2 s after cancelling, then force-kill**, and expect never to reach it. Mark
`timed_out` from the watchdog's own record: copilot's cancelled turns come back `end_turn`.
*Done when* `node:test` covers the repeat counter's reset behaviour and one task throwing
inside the sweep does not stop the others being checked. There is deliberately no third
rung: ACP gives no way to nudge a turn in flight, so detection reports rather than corrects.
**M0-4 turned that into a hard rule.** A second `session/prompt` is accepted by all three
harnesses and kills the running turn; on opencode and copilot its text is merged into that
turn's context, where both models read it as a possible prompt injection. Copilot aborts the
session on *any* prompt, even one sent while idle
([github/copilot-cli#4555](https://github.com/github/copilot-cli/issues/4555)). One prompt
per session per task.
A token-based signal was considered and dropped — `usage_update` reports context occupancy
in units that are not comparable between vendors.
**M0-5 makes that drop evidence-backed rather than cautious** (`docs/FINDINGS.md` §M0-5).
Occupancy *is* comparable as a fraction, but its denominator is not trustworthy: claude
reports `size: 200000` for the whole of a session's first turn whatever the real window, and
copilot's `size` matches neither its own reported window nor its usable space. And opencode
sends exactly one `usage_update` per turn, at the end, so a context-based rung would be blind
on the harness where turns run longest. If a context signal is ever wanted, it belongs behind
a per-harness trust flag, not in the vendor-neutral core.

**M1c-2 · `mock-agent` stall and repeat modes · XS · needs M1c-1**
Stall: accepts the prompt, emits nothing, never returns. Repeat: the same command on a
loop, in opencode's measured shape: the command on `in_progress` updates, then a bare
`completed`, which is when the watchdog counts the call (#354). One per watchdog signal.
*Done when* stall produces a warning then a cancel at TTL with the branch intact, and repeat
produces a warning and is **not** cancelled.
**Amended 2026-09-09 (#26).** Stall writes one file **at startup**, before the handshake. A
task that changed nothing is untouched, and `release` deletes the branch of an untouched task
that did not finish (`core/worktree.ts:382`) — so "with the branch intact" had nothing left to
check. At startup rather than on the prompt because `core/run.ts:535` starts the TTL clock
before the worktree and the spawn, so a slow machine could reach the TTL with the file still
unwritten and fail the test for the wrong reason.
Stall also *answers* `session/cancel` (M0-4's measured 64 ms); the harness that ignores a
cancel is already covered by the inline stubborn agent in `tests/cli.test.ts`.

**M1c-3 · `core/merge.ts` — preflight and `--squash` · M · needs M1b-3**
`kapelle merge <runId>`, never automatic. A run produces branches; landing them is a
distinct act with its own failure mode. Preflight refuses if the working tree has
modifications to any file a task branch touches, and refuses if two task branches in the run
touch the same file. All-or-nothing: preflight completely, then merge, so a run never
half-lands. `--squash` (default) leaves the combined changes **unstaged**, nothing
committed — right for a parallel split, where the branches are independent.
**Gap** — the plan ships `--rebase` in M1 and justifies it as "right for a pipeline, where
one inherited worktree carries several stages' commits". Pipelines are M3. M1's own
verification checklist then asks for "`--rebase` on a pipeline run preserves per-stage
commits" — a run that cannot be authored at M1. **Decided 2026-08-23 (ratified, #62 B1): M1 ships the preflight (the
load-bearing, hard part) plus `--squash` only; `--rebase` moves to M3-4.** This also shrinks
M1, which needs shrinking.
*Done when* a two-task run lands as unstaged changes; the same merge with a conflicting
local edit aborts having changed nothing; and `node:test` covers overlap detection on branch
file sets.

**M1c-4 · `core/notify.ts` · S · needs M1a-6**
Attention signal for the two events a human needs while looking elsewhere: permission
pending, and stall warning. Terminal bell plus a distinct stderr line; optionally
`notify-send`/`osascript` when present, best-effort, never a dependency.
*Done when* the bus event exists independently of the terminal output — M4-4's toast
subscribes to the same one.
**Landed 2026-09-10 (#28).** Half the story was already on the bus: `_client_stall_warning`
(M1c-1). The other half was missing and not obviously so — `_client_permission` is emitted
*after* the decision, and a record of what was decided cannot ring a bell for the human the
decision is waiting on. So this story added `_client_permission_pending`, emitted in
`protocol/agent.ts` immediately before **both** policy awaits (`#requestPermission` and
`#guardWrite`), rather than hanging a callback off `makeAskPolicy`: the *Done when* asks for
a bus event independent of the terminal, and M4-3's browser answering needs the same one.
**It therefore fires in every mode**, since `AcpAgent` holds a `Policy` and not a
`ClientMode` — pushing the mode into the protocol layer to filter there is the wrong
direction. The consumer filters instead: on the single-agent path `asks` is whether the
resolved mode is `ask`; on the `--file` path it is `canAsk` (did one asker survive?)
plus `askIds` naming that one surviving asker, so a `safe`/`auto` task in the same run
does not ring for a decision that never waits on a human. `makeNotifier` still takes
`asks: boolean` and not a mode.
**A second filter, found in review: `kind`.** The event means *a decision is pending*, not
*a human is waiting* — `makeAskPolicy` auto-approves `READ_ONLY_KINDS` without touching
readline, so a `read` or `search` under `ask` rang a bell nobody was needed for. The
notifier imports the set from `core/policy.ts` rather than restating it, so what `ask`
auto-approves and what the bell skips cannot drift apart. The review's own justification
overstated the volume — it cited M0-4's 443 events, which are opencode's, and opencode has
`asksPermission: false` and sends no permission requests at all — but the finding stands on
its own terms for claude and copilot, which do ask.
**This story did not pay M1a-6's deferred union widening** (task started, worktree created,
task finished). It consumes none of the three; M2's persisted log is their real first
consumer, and widening a union for a consumer that does not read it is the cost M1a-6's own
2026-09-06 amendment exists to defer.
Two smaller decisions, neither a fork: the bell survives `--quiet` — same reasoning as #13's
containment line, and the notifier took over the stall line `run.ts` used to print so the
run does not say it twice; and the desktop half is spawned unguarded, because a presence
check buys nothing a failing spawn does not already give.

**Amended (room model):** the second consumer of `_client_permission_pending` is the TUI overlay (M4-3), not a browser; the event and the notifier are unchanged.

**M1c-5 · Package identity · XS**
**Gap** — the plan invokes `kapelle merge`, but `package.json` is `private`, named
`acp-mvp`, and has no `bin`; and no document states which platforms are supported, while
M1c-4 shells to `notify-send`/`osascript` and `git worktree`, paths and `sep` all behave
differently on Windows. **Decision: rename, add the `bin` entry, and declare macOS and Linux
supported with Windows explicitly unsupported** — rather than discovering it.
**Amended 2026-09-10 at pickup — the planned name was taken, and `private` stays.** npm
`agent-team@0.2.0` is live, unrelated, describes itself as *"Multi-agent CLI orchestrator via
ACP protocol"*, and declares `bin: {"agent-team": …}`, so the collision is on the package name
**and** on the command a user types. **Decision: the package and the command are `kapelle`** —
the ensemble a *Kapellmeister* directs, the players rather than the conductor. **`private:
true` is kept**: it blocks `npm publish` alone, never `bin` and never `npm link`, so it costs
nothing while nothing here is ready to publish, and the day it is, the name is a two-line
edit. **The name reaches the disk as well as the command**, each with exactly one
definition: `STATE_DIR` (`core/worktree.ts:42`) is `.kapelle`, `BRANCH_PREFIX`
(`core/ids.ts:73`, extracted from an inline literal so the two cannot drift) is `kapelle`,
`SECRET_PREFIX` (`protocol/registry.ts:96`) is `KAPELLE_`, and the per-task commit subject
is `kapelle: <taskId> (<runId>)`, which has to match the branch it lands on. The one
identifier that does not follow is the schema `$id`: it is the repository's URL, so it
tracks the repository name rather than the tool's. The `bin`
wraps **today's argv** and adds no `run` subcommand — `cli.ts` already dispatches `merge`, so
`kapelle merge <runId>` works on day one, while `kapelle run <file>`, `attach` and `--detach`
stay M2-9's surface. `"os": ["darwin", "linux"]` is the whole of the Windows block: measured
2026-09-10 on Node 24.20.0, npm enforces it on the **root** package, so `npm install` there
fails `EBADPLATFORM` and installs nothing; `npm install --force` and running `node cli.ts` on
a populated checkout still bypass it, and both were left open rather than paying for a
`win32` guard no report has asked for. WSL is Linux.

**Amended 2026-10-31 (M9-7, #306):** the `private: true` decision above is
superseded. The package is prepared for publication with `prepack`, and M9-8
performs the publish.

**Added 2026-09-06 — this story also renames the front-end file, and is the only cheap
moment to do it.** `run.ts` (the CLI) and `core/run.ts` (the engine) share a name and differ
only by a directory. M1b-2 made that collision live rather than theoretical: `run.ts
--file` calls `runRun` from `core/run.ts`, so both names appear in one import block.
**Decision: the front end becomes `cli.ts`; `core/run.ts` keeps its name.** That direction
and not the other, for two reasons. `core/run.ts` is named as a deliverable in M1b-2 and in
`PROJECT-PLAN.md`'s architecture, so renaming it edits many documents to fix one file; and
`run.ts` is the one whose name stops being user-facing **here** — after the `bin` lands,
people type `kapelle run`, never a filename, so this story is the last moment the rename
is nearly free. It touches `package.json`, the README, `tests/cli.test.ts`,
`integration/helpers.ts`, `CLAUDE.md` and the `note` field of every file in
`assets/example/`; all mechanical, all covered by the suite except the last, which no test
reads. That last one is listed because it is the one that would rot quietly: the examples
must stay copy-pasteable, so their notes name the command that works **today**, and this is
the story that makes `node run.ts` stop being that command.
Also amended at pickup: the rename list gains `docs/PROJECT-PLAN.md`, this file
and the usage banner in `cli.ts`.
`fanout.mjs` needs no decision — M1b-8 deletes it.
Coordinate with the M2-9 amendment, which drops `runs.ts` entirely, so the end state is two
files with two jobs and two names: `cli.ts` for everything a person types, `core/run.ts` for
the engine.

**M1c-7 · `core/markdown.ts` — render agent text as Markdown · M · needs M1a-7**
Render `agent_message_chunk` text as Markdown in the terminal, by default, using an existing
package. Full CommonMark plus GFM — tables, nested lists, fenced code — not a subset.
**The schema is normative here and we do not follow it.** Schema 0.28.1, on the text variant
of `ContentBlock`: *"Text content. May be plain text or formatted with Markdown. All agents
MUST support text content blocks in prompts. **Clients SHOULD render this text as
Markdown.**"* We are the client and `render.ts` prints the source, so headers, tables and
fences reach the terminal as literal `##`, `|` and backticks. The protocol *website*
(`/protocol/content`, `/protocol/v1/content`) says nothing about markdown — only the schema
does, which is why this went unnoticed through M1a. Found by hand against opencode on
2026-09-04, in the same session as M1a-7's thought-chunk fix, and both bugs have one shape:
`mock-agent.mjs` is too tidy to show what a real harness sends.
**Gap — this is the project's first runtime dependency.** The rule is not a preference: it is
stated in `README.md`, `CLAUDE.md` and `docs/PROJECT-PLAN.md`, traced to the brief's
*"build thin, don't adopt a platform"* survival argument, and repeated verbatim at M4-1.
`package.json` has no `dependencies` key at all, and `npm run knip` fails in CI on a
dependency that is unused or unlisted. No document says when one may be added; the only
written conditions are M1a-2's SDK checkpoint, which priced the trait as **one cost among
three** rather than a veto, then declined on a different criterion.
**Proposed, to be ratified when this story is picked up:** a runtime dependency is acceptable
when it sits **entirely downstream of the bus, in presentation**, and its worst failure is
cosmetic — it cannot change a permission decision, a path guard, a policy, a mode
negotiation, or what reaches a subprocess. That mirrors the dependency direction the code
already enforces (`core/` may import `protocol/`, never the reverse). Two conditions ride
with it: the version is pinned exactly, and `core/markdown.ts` catches a renderer failure and
falls back to raw text, so a bad release costs the screen and never the run.
**Candidates, measured 2026-09-04 from the npm registry.** `md4x` 0.0.29, MIT, **zero own
dependencies**, ANSI and HTML from one parser, a `heal` option, 3.76 MB unpacked, first
published 2026-02-19 across 25 releases. `marked` 18.0.11, MIT, zero deps, parser only —
but `marked-terminal` 7.3.0 carries seven dependencies and peers on `marked >=1 <16`, so it
**cannot pair with marked 18** and was last published about two years ago. `cli-markdown` is
GPL-3.0-or-later with 14 dependencies, ruled out on licence. `markdown-it-terminal` depends
on the unmaintained `cardinal`.
**Recommended `md4x`; the choice is deliberately left to pickup.** It is itself
zero-dependency so the tree stays one package deep; it renders ANSI and HTML from one parser,
which is what the shared-renderer requirement below needs; and its `heal` option exists for
exactly our input — *"fixes incomplete markdown from streaming LLM output"*. Priced risk:
`0.0.x`, six months old. The fallback path is what makes that affordable, since its worst
outcome is the screen we have today.
**Decided at pickup, 2026-09-09 (issue #78).** The dependency exception is **ratified** as
proposed — "zero runtime dependencies" was a recorded status, not a rule — and `README.md`,
`CLAUDE.md`, `PROJECT-PLAN.md:47` and M4-1 (`docs/stories/M4.md`) now say so. **`md4x` is dropped on
measurement**: 0.0.29, its latest release, renders `- one\n  - alpha` as `* one  * alpha`,
gluing the child onto the parent line, numbers a nested ordered list `1,2,3` straight through
the nesting, and joins table cells with tabs — it fails this story's own nested-list
criterion. Its Node entry also `require`s a prebuilt `.node` binary, so a native crash aborts
the process and the try/catch fallback cannot catch it, failing "worst failure is cosmetic"
as well. **`marked` 18.0.12 is taken alone** — MIT, zero own dependencies, 44 KB ESM, ships
its own types — with the ANSI paint written here, rather than `marked-terminal`, which pins
`marked` below 16 and pulls 40 packages. `earendil-works/pi` (MIT) was read as prior art and
makes the same choice: its whole TUI package declares `marked` 18.0.11 and
`get-east-asian-width`, and walks the tokens itself. Two shapes are taken from its
`packages/tui/src/components/markdown.ts` — a list drawn as a marker prefix plus a
continuation pad of equal width (:756), and a table that prints its own source rather than a
broken box when the terminal is too narrow (:842). Its streaming model does **not** transfer:
it re-parses the whole message per chunk and lets a full-screen layout engine repaint, where
this client writes into scrollback and can only erase the rows it drew. Its 1337-line
`utils.ts` (grapheme segmentation, emoji width, ANSI-aware wrapping) is declined, so nothing
in `core/markdown.ts` wraps text — the terminal does — and `width` reaches the table renderer
alone.

**One renderer for every surface.** `core/markdown.ts` is the only file that knows a markdown
library exists: `toAnsi(md, {width})` now, `toHtml(md)` when M4 wants it. `render.ts` calls
the first, M4-1's `dashboard-js-render` the second. M1a-6's rule is what forces this shape —
**the bus carries the wire object, never a rendered form** (#62 B4) — so every surface
renders from the same raw markdown string. The parser is shared; the paint is per surface.
**This amends M4-1**, whose *"no runtime dependency"* sentence must be revised rather than
quietly broken; with `md4x` the browser half is `md4x/standalone`, one ~140 KB self-contained
ESM served statically, and vendoring that single file is the fallback if the sentence is
judged load-bearing.
**Streaming — decided 2026-09-04. Draw raw live, repaint one markdown block at a time.**
Text arrives a few tokens at a time and markdown cannot be parsed until a construct closes,
so `render.ts` buffers only the **current, unfinished block** — one top-level unit:
paragraph, heading, list, table, fenced code. Chunks print raw as they arrive, exactly as
today, so the live feel is unchanged. A block closes on a blank line, tracking whether a
fence is open so a blank line inside one does not close it early; on close the lines just
drawn are erased and the rendered block replaces them. Blocks already drawn are finished and
never touched again. The repaint is **skipped** — raw printed, move on — when stdout is not a
TTY, when `NO_COLOR` is set, or when the drawn block is taller than `process.stdout.rows`;
non-TTY is the common case, since CI and `npm run selftest` both pipe. The open block flushes
before any `line()` event so a tool call never lands mid-paragraph, which the stream state
machine added in M1a-7's follow-up already owns, and the end of a turn flushes what is left.
**Single writer — a constraint, not an assumption.** The erase-and-redraw step moves the
cursor up over the lines it just drew, which is only correct while one thing owns the cursor.
`render.ts` is already a single-writer renderer: its stream state is module-level, one
variable per process rather than one per agent. Nothing is broken today because the
multi-agent path never subscribes it — `run.ts` drives one agent, and `fanout.mjs` keeps its
own listener that buffers each agent's prose and prints only milestones, because interleaved
token streams are unreadable. **Live markdown and concurrent agents on one terminal are
therefore mutually exclusive.** Whatever replaces `fanout.mjs` (M1b-2) keeps the
buffer-and-milestone shape, and a future multi-agent view renders per pane or after the fact.
Do not make the stream state per-agent and assume that settles it: that stops the output
corrupting and leaves it unreadable, which is the half that matters.
No new flag: `NO_COLOR` and non-TTY are the escape hatches until someone asks for more.
**Scope.** In: `agent_message_chunk`. Out: tool titles, plan entries, permission lines and
notices — those are our formatting, not agent markdown. **Decided out: `agent_thought_chunk`
stays raw**, being dim and terse, where repainting two interleaved streams would double the
state for little gain. Noted: the schema's UNSTABLE `PlanMarkdown` delivers a plan as raw
markdown, and if it ever arrives it is a second *consumer* of `core/markdown.ts`, not a
second renderer.
**Measurement to run at pickup** — does any harness populate `messageId` on chunks? It is
typed (`protocol/types.ts`, *"chunks of one message share an id"*) and **has never been
measured**; no M0 finding covers it. This design does not need it, since block detection uses
blank lines, but record the answer: it is the natural fallback key if blank-line detection
proves wrong against a real harness, and it costs one run per harness.
*Done when* a table, a nested list, a fenced code block and a header from a **real harness**
all render formatted in a TTY; the same run piped to a file carries no repaint escapes and
reads as plain markdown source; a fenced block containing a blank line is not split in two; a
tool call arriving mid-paragraph does not land inside the block; `npm run selftest` and
`npm run knip` stay green with the dependency listed; and `node:test` covers block-boundary
detection as a truth table, a pure function separate from the drawing, per M1a-1's rule.
*Note* `mock-agent.mjs` needs a message carrying a table, a nested list and a fence with a
blank line inside it — coordinate with M1b-5, which rewrites that file.

**Amended (room model):** the second consumer of `core/markdown.ts` is the TUI (`client/` plus pi-tui's `Markdown`), not `dashboard-js-render`; `toHtml` returns only if a browser client does.

**M1c-6 · M1 acceptance · M · needs all M1c**
A run file with three independent tasks against three real harnesses, each in its own
worktree, each returning a parsed `TaskResult`; `git worktree list` clean afterwards. Kill
the process mid-run, restart, confirm orphans are reaped. A `.json` run file and the same run
as a POST body validate to the same object (amended 2026-09-05, M1b-1: run files are JSON
only). A run file exceeding a harness `maxMode` is rejected, naming both values, before any
subprocess starts.
**Amended 2026-09-10 (#30): the orphan-reap clause is dropped, and the story grew an M1
stage retrospective.** Nothing reaps today and nothing was meant to — the sweep is M2-5,
which needs a record written on state transitions (M2-6); this story documents the surviving
state instead.
Measured 2026-09-10 on the fixture that stalls: `kill -9` mid-run leaves the checkout at
`.kapelle/wt/<runId>/<taskId>` **and** its branch, a second run adds a second one beside it
rather than clearing the first, and in this fixture the harness exits when its stdin closes
with the parent, so the state observed surviving a crash is on disk. A real harness that
outlives the supervisor stays M2-4's registry to track and M2-5's sweep to reap. The
retrospective is the second half and is the reason the story is no longer S.
**DONE 2026-09-10 (#30). Four harnesses, not the three the story asked for** — pi-acp has
been a measured fourth since #99, and "three" here dates the story rather than bounding it.
One run, `maxConcurrency: 4`: opencode 1.18.30 9.1 s, claude-agent-acp 0.75.1 8.4 s,
copilot 1.0.83 8.2 s, pi-acp 11.7 s, each `done` with a parsed `<task-result>`,
`git worktree list` back to one entry, four `kapelle/<runId>/<taskId>` branches and four
`.kapelle/runs/<runId>/<taskId>.stderr.log` files beside a `run.json`, and
`kapelle merge <runId>` through the linked `bin` landing all four as unstaged additions.
**The fourth harness is what found the gap below.** pi loads the `pi-lens` extension from
`~/.pi/agent/settings.json` on this machine, and pi-lens 4.1.5 writes its telemetry —
`.pi-lens-probe-home/`, eight files — into the workspace root it is given
(`dist/index.js:2465`). That is this machine's pi setup, not pi-acp: a pi without the
extension would not show it, and any extension that logs to its cwd would. The client
committed them with the task's real output, merged them into the developer's tree, and said
`done` with no warning: pi's `<files>` named `NOTE-pi.md` alone, and `crossCheck`
(`core/result.ts`) only walks *claimed → diff* (`filesNotInDiff`). The reverse — a diff
holding paths the result never claimed — has no check, and M1b-4 in `docs/stories/M1b.md`
enumerates four warnings without ever ruling it out. A three-harness run cannot see this: the other three
touch only what they were asked to.
The version-drift warning fired for opencode and copilot and stayed silent for claude,
which is the one build whose `measuredOn` still matches. The ceiling rejection was observed
end-to-end by lowering opencode's `maxMode` to `safe` behind a PATH shim that records an
exec: the run printed `task "a": mode "auto" exceeds the ceiling for "opencode": maxMode is
"safe".` and the shim was never touched. Every shipped entry is `maxMode: "auto"`
(`protocol/registry.ts:103`), so the committed cover for it stays the injected-entry test
at `core/tests/runfile.test.ts:127`.
