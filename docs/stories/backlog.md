# Stories: backlog

The index, the status of each milestone and how to read a story are in
[`docs/STORIES.md`](../STORIES.md).

## Backlog — named, not scheduled

Each carries its trigger, so none of these is waiting to become a blocker by accident:

- **Global live-harness cap (R40).** Added 2026-09-20 with the room model; the
  `ponytail:` anchor is the file header of `core/room.ts` since M6-0 (#144). Rooms make the
  live subprocess count `runs + Σ(busy participants)` across every room, and the default
  participant mode is `auto`, so nothing asks a human before a turn starts. `maxConcurrency`
  bounds **one run**; nothing bounds the daemon. v1 caps nothing on purpose — a cap is a
  knob, a default and a refusal path, and no room has yet had more than one participant.
  The shape when it is wanted: one daemon-wide key beside `port` in the user config,
  counted across runs and rooms, and a `429` when a message would exceed it — not a second
  queue on top of R41's per-participant FIFO, because "queued behind another room" has no
  honest place to be drawn in the TUI. *Trigger:* the first room with more than a handful
  of participants, or the first machine driven into swap or a failed harness spawn for want
  of resources.
- ~~**Orchestrator-response scan (experimental agent-to-agent).**~~ **Closed 2026-10-12
  by M8.** The delegation choice was taken up and the brief is amended, but with another
  shape: a message carries its sender, and the daemon sends replies and copies (M8-1,
  M8-2). The scan is not built. Named by R43 as the deferred agent-to-agent path: the
  orchestrator's answers are scanned for mentions and the daemon mediates the handoff.
- **The orchestrator decides more by itself.** Named by M8 (D6, 2026-10-12). In M8 it asks
  the person every choice, and M8-9 logs each answer. The shape when it is wanted: for
  one `kind` of choice at a time, the orchestrator may apply the person's earlier answer
  to the same kind of question. It says so in the timeline, and the person can undo it.
  *Trigger:* the log holds 20 or more answers of one kind, and the person asks for it.
- **A token for the orchestrator that works only in its own room.** Named by M8 (D7). It
  would stop a mistake, not an agent that tries to break out: an agent runs as the
  person's user and can read `daemon.json`. It goes with #255 (per-bridge tokens).
  *Trigger:* an orchestrator acts on another room or a run by mistake, or the daemon
  takes a caller who is not the operator (the sandboxing trigger).
  **Amended 2026-11-13:** M11-8 takes over #255, and M11 meets this trigger with its D8.
- **A cost cap per worker.** Named by M8 (D7). Only for a harness that reports a cost:
  claude does, pi does not, and `AGENTS.md` forbids adding up usage across harnesses.
  *Trigger:* a loop costs more than the person expected.
- **Reviewers side by side.** Named by M8 (D1). Two reviewers that start from the same
  commit make two branches, and a fast-forward cannot land both. *Trigger:* M6-6b lands a
  merge for per-participant bases, and a recipe asks for parallel reviewers.
- **A separate GitHub account for agents.** Named by M8 (D7). Every agent uses the
  person's own `gh` login, so GitHub cannot tell an agent's merge from the person's, and
  the private repository on the free plan has no branch protection. A public repository
  gets branch protection for free. *Trigger:* an agent merges or pushes to `master`, or
  the repository becomes public.
- **Bound the retained stderr to a head/tail window.** M1a-3 retains every stderr line for
  the life of the agent and attaches all of it to a death rejection. The 2026-08-31
  measurement says that costs nothing today — zero bytes per turn on all three harnesses in
  the configuration we ship — so it was left unbounded on purpose. The shape when it is
  wanted: keep the **first 12 and last 12 lines** with an elision marker, plus a per-line
  byte cap. First-and-last rather than last-N because the measurement put the actionable
  line near the head (17 lines from the end on claude); the per-line cap covers the one
  hazard no line-count bound touches — a progress spinner writing `\r` with no `\n`
  accumulates into a single unbounded line. *Trigger:* a harness measured emitting stderr
  through a normal turn (`opencode --print-logs` already does ~11 MB per agent per 4 h), or
  a rejection message large enough to be unreadable in the terminal or M2-2's event log.
  Note M1b-7 keeps the complete record on disk regardless, so this is about what is held in
  memory and pasted into an error, not about losing data.

- **Sandboxing (`bwrap` / `sandbox-exec`).** The only option that actually closes the shell
  gap rather than documenting it, and the only thing that bounds `auto` mode's blast
  radius — which is where the real risk lives, and which labelling does nothing for.
  ~~*Trigger:* a judgement call on `auto`'s blast radius, not an event.~~
  **Decided 2026-08-23 (#62 R2): deferred, and the trigger is now an event — M2's daemon
  accepting dispatch (`POST /runs`).** Until then `auto` is a human act in a terminal that
  human is watching; an API that accepts run files and executes them under `auto` is remote
  code execution as a service, which is a different risk arriving on a known date. What M1
  ships instead — worktree isolation, the containment label, the silent-autonomy warning —
  **bounds nothing about the shell**, and the docs must keep saying so. Two supporting
  findings: AgentPool's sandboxed execution environments would bind nothing here, since they
  contain only client-served `fs/*` and `terminal/*` operations and our harnesses use
  neither (`docs/archive/PRIOR-ART-AGENTPOOL.md`); and the platform matrix is real work — `bwrap` is
  Linux-only and macOS's `sandbox-exec` is deprecated — which is a second reason not to
  inline it into a milestone that already needs shrinking.
  **Trigger fired 2026-09-11 (M2-1, #31) — still deferred.** `POST /runs` ships behind a
  `0600` token file and a `127.0.0.1` bind, so dispatch still comes only from the local
  operator (`PROJECT-BRIEF.md`: local-first, single operator), and what reaches the daemon is
  no wider than what reaches the terminal. *New trigger:* the daemon binding anything other
  than `127.0.0.1`, or accepting a caller who is not the local operator. The token stops
  being enough at the same moment, so that day needs TLS as much as it needs a sandbox.
  Rooms add a surface: each participant runs a harness and the default room mode is `auto`, so the same trigger — a bind beyond `127.0.0.1`, or a caller who is not the operator — applies to the room API.
  **Amended 2026-11-29 (M11-8, #482):** person and bridge keys now let a caller who is
  not the local operator dispatch, so this trigger has fired. D8 accepts trusted teammates
  on that one system user, and sandboxing stays deferred. The trigger is now a caller who
  must not share that user or see another person's work.
- **Per-harness price table.** *Trigger:* M0-5 reporting that any harness names the model it
  selected. **Trigger fired 2026-08-22 — all three name it**, in `configOptions` on the
  `session/new` response with the reserved `category: "model"`. Still unscheduled, and M0-5
  changed what it should build: opencode and claude-agent-acp already report cumulative USD
  on `usage_update`, so pricing their tokens ourselves would only add a second, worse number;
  copilot reports no currency and meters premium requests (`_meta.copilotUsage`), so no token
  count converts to its spend. What is left is per-harness *unit* recording, plus an alias
  table for claude-agent-acp, whose `currentValue` is `opus`, not a concrete model id.
  **Decision 2026-08-22: nice-to-have, explicitly not scheduled.** The trigger fired and the
  entry stays here rather than becoming a story — two of three harnesses already report their
  own USD, so the table would mostly add a second, worse number.
- **`stallRepeatCount` per-harness tuning.** *Trigger:* an observed false positive. Safe to
  wait — a task re-running the same test command while iterating is a legitimate repeat, the
  default is deliberately generous, and repeats only ever warn.
- **`session/load` where a harness advertises it.** *Trigger:* M0-1 recording a harness with
  `agentCapabilities.loadSession`. **Trigger fired — all three advertise it**, and opencode
  and claude-agent-acp also advertise `sessionCapabilities.resume`/`.fork`. Still not
  scheduled, but it is now a known-available feature rather than a hypothetical, it must
  stay behind a per-harness capability check, and it depends on M2-6 persisting the harness
  `sessionId`.
  Rooms and participants are the second consumer: M6-7's Half A revives a participant after
  a daemon restart with a fresh session, not this call; Half B uses the capability-gated
  call when it lands.
  **Two gaps recorded 2026-09-21 (#145), both to close before Half B is scheduled.** Every
  `loadSession: true` we hold is a **handshake advertisement** (`docs/FINDINGS.md`
  §M0-1, `agentCapabilities`); §Multi-turn measured two turns in *one* process, and
  nobody has loaded a session into a **new** harness process — which is what a reboot
  needs. And pi-acp's measurement table
  (`docs/FINDINGS.md` §pi-acp) has no `loadSession` row at all, so "every measured harness
  advertises it" is true of three of the four. One probe answers both. M6-7's Half A does
  not wait on it.
  **Scheduled 2026-09-26:** the probe is M0-9 and Half B is M6-7b, because a shutdown must
  leave a participant's memory as a cancel does (R42, amended).
- **`#send` write backpressure.** `#send` ignores the return value of `write()`
  (`protocol/agent.ts`). *Trigger:* fan-out moving large file contents. The one item here that is
  genuinely "fix it when it bites" — Node buffers, so it degrades to memory growth rather
  than corruption.
- **Composing and dispatching runs from the browser.** M5+. Named because it is the stated
  trajectory and the reason M2's API has to be complete rather than observability-only.
- **Registry-resolved, zero-install harness spawn.** The ACP registry publishes per-platform
  distributions and AgentPool resolves them to `npx -y <pkg>` / `uvx` / a downloaded binary
  (`docs/archive/PRIOR-ART-AGENTPOOL.md`, item 2), which would delete the `npm i -g` / `EACCES`
  section of `README.md`. Deliberately **not** taken: silently resolving "latest" from a CDN
  contradicts a registry whose labels are measured per build. The *pinning* half is proposed
  inside M1a-4 instead. *Trigger:* a target harness with no stable install path, or a second
  machine where the manual install is the thing that breaks.
- **Politeness for unimplemented and extension methods.** Decline `session/request_elicitation`
  and acknowledge `_`-prefixed extension methods instead of returning `-32000`
  (`protocol/agent.ts`), as AgentPool's headless client does. *Trigger:* the wire tap recording
  any method reaching the `#handleRequest` default. **M0-1 measured zero across six turns**,
  so this is currently hardening against traffic that does not exist; ~10 lines whenever the
  trigger fires.
- **Filtering injected MCP servers by advertised transport.** Drop HTTP/SSE servers a harness
  cannot reach and warn, rather than failing `session/new`
  (`agents/acp_agent/helpers.py:17`). *Trigger:* the first story that passes anything to
  `newSession({ mcpServers })` — today nothing does, which is why it is here and not in M1a.
- ~~**CI workflow running `check` / `test` / `selftest`.**~~ **Landed #68, extended by
  M1a-3 (2026-08-31)** — `.github/workflows/code_checks.yml` now runs `fmt:check`, `check`,
  `test`, `selftest` and `knip` under a 15-minute job ceiling. The trigger below fired
  early; the entry is kept for the reasoning, not as pending work.
  M1's exit bar was deliberately
  offline — the two scripts pass locally and `npm run selftest` stays green — and the only
  workflow in `.github/` was the agent harness, which ran no tests. *Trigger:* the first
  milestone whose exit bar depends on a machine other than the developer's — likely M2's
  daemon, or the first harness build that changes measured labels (M0-7's lesson: a safety
  claim is a claim about a build, and builds change underneath you).
- **A pinned plan list per agent.** Claude Code and Codex pin the agent's plan as a
  checklist above the composer. Named by M7 (2026-10-09). `render.ts` draws `plan`, but no
  harness M0-1 measured sends it. *Trigger:* a harness that sends `plan`.
- **Themes, and a light terminal.** Named by M7 (2026-10-09). The TUI's colours are spread
  over `chat/common.ts` and the `chat/tui/` parts. *Trigger:* M7 landed, so all its new
  colours can move into one theme together.
- **A welcome screen with recent rooms.** gemini-cli and Crush open on one. Named by M7
  (2026-10-09). #664 added a welcome screen for a chat with no rooms and no chats; a
  list of recent rooms on it is still open. *Trigger:* a request; the person sees it
  once per start.
- **`NO_COLOR` for a `cli.ts` run.** Named by the #245 review (2026-10-10). `render.ts`
  reads `NO_COLOR` only to skip its Markdown repaint; its `dim`, `green`, `red` and `cyan`
  still colour. After M7-1 the chat TUI obeys it and a run does not. *Trigger:* someone
  pipes a run into a tool that cannot read colour codes, or asks.
- **Thinking text in a `cli.ts` run.** Named by the #245 review (2026-10-10). `render.ts`
  prints every `agent_thought_chunk` as dim text, and pi sends tens of thousands in one
  room. M7 only touches the TUI, which shows the word `thinking`. *Trigger:* a run whose
  output is hard to read because of thinking text.
- **Drop old runs, rooms and decisions from the daemon's memory.** Named by M12 (D2). The
  daemon keeps every run and room it loaded, every settled decision and every idempotency
  key until it stops; the boot sweep is the only cleanup. M12-11 bounds the largest entry.
  The shape when it is wanted: drop each kind with its own rule, on a timer. Do not call
  the boot sweep on a timer, because live objects still point at those runs. A key that
  expires lets a late retry start a second run, so its expiry is a contract change in
  `docs/CLIENT-API.md`. *Trigger:* a daemon seen to grow in memory over days.
- **A neutral folder for the client contract.** Named by M12 (D2). `daemon.ts` and four
  files in `daemon/` import `client/contract.ts`, so the server depends on a folder named
  "client". `docs/CLIENT-API.md` tells client authors to import that path, so a move
  changes it for them. *Trigger:* a client outside this repository imports the contract,
  or M11's remote screen ships a client package of its own.
- **Split `chat/tui.ts` and `chat/tui/panel.ts`.** Named by M12 (D2). They hold 1,725 and
  1,571 lines. Most screen logic is already pure, in `chat/view.ts` and `client/`. The
  shape when it is wanted: first the pure parts, the key bindings and the form
  definitions; the send flow only after it has a small interface to the screen.
  *Trigger:* a story that needs a big change to either file.
- **A lock between processes for `git worktree` commands.** Named by M12 (D4).
  `serializeWorktreeMutation` runs one command at a time in one process only, so the CLI
  and the daemon can race on one repository. *Trigger:* a worktree command seen to fail
  because another kapelle process held git's lock.
- **Every run goes through the daemon.** Named by M12 (D4). `kapelle run --file` would
  post the run and follow it, as `--detach` and `attach` do. For: one owner for all run
  state, so the race above and M12-6's case go away; more than one `ask` task in a run
  (today they all fall to `safe`); one way to draw a run instead of two. Against: a run
  needs the daemon; a folder outside every added repository needs a rule; ^C must cancel
  the run (`DELETE /runs/:id` has no verb); with M11's remote daemon, the folder must
  exist on the daemon's machine; and about 60 places in `tests/cli.test.ts` change. It
  reverses M2-9's choice to keep the in-process path. *Trigger:* a person wants more than
  one `ask` task in a run they watch, or the race above is seen. Decide it with M11-4.
