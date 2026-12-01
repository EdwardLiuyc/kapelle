# Stories: M1b

The index, the status of each milestone and how to read a story are in
[`docs/STORIES.md`](../STORIES.md).

## M1b — Runs, worktrees, results

Ends with: a run file of N independent tasks, each in its own worktree, each returning a
parsed `TaskResult`.

**M1b-1 · `core/runfile.ts` · M · needs M1a-5, M1a-8**
Types plus a **runtime** validator — `satisfies Run` erases at runtime and therefore checks
nothing arriving over the wire. Schema: run-level defaults plus `tasks[]` (`id`, `agent`,
`prompt`, `mode`, `needs[]`, `worktree`, `allowReadOutsideRoot`) and `maxConcurrency`. All
three entry paths — `.ts`/`.mjs` module, `.json` file, POST body — converge on the one
validator. Mode precedence and the harness ceiling resolve here, before any subprocess
starts.
**Gap 1** — the plan puts `needs[]` in the M1 schema while stating M1 "runs the
independent-tasks case only". So a run file with `needs: ["plan"]` validates cleanly and
then runs its tasks in parallel: no error, no warning, just a plausible wrong answer. The
worst failure shape available. **Decided 2026-08-23 (ratified, #62 B1): M1 rejects a non-empty `needs` with an explicit
"task dependencies land in M3" error**, and likewise a `worktree` value implying
inheritance. The schema stays stable; the behaviour never lies. M3-1 lifts the rejection.
**Gap 2** — nothing in the plan bounds concurrency. A parallel-split run file with twelve
tasks spawns twelve harnesses, twelve model subscriptions and twelve worktrees at once.
**Decided 2026-08-23 (ratified, #62 B1): `maxConcurrency` on the run, default from config
(suggest 4)**, enforced by M1b-2.
**Amendment 2026-09-05 — run files are JSON only; the `.ts`/`.mjs` loader is dropped.**
Of the three entry paths, only the module form executes code: `await import()` runs every
line of the file before the validator ever sees the object it exports. Measured here against
this repo's own modules — an imported run file read `KAPELLE_*` out of `process.env` and
added `edit` to the shared `READ_ONLY_KINDS` Set (`core/policy.ts:41`), after which
`safePolicy` approved edits for every task in the run, while the object it exported still
validated cleanly. A `cmd` subprocess can do neither: `resolveEnv` strips the secret
(`protocol/registry.ts`) and it holds no reference to the client's own state. The two
things the module form bought — a loop over tasks, and `satisfies Run` while authoring —
survive without it, in a generator script the developer runs to emit the JSON; a benefit
available on both sides was never a reason to accept the risk. So the entry paths are
**`.json` file and POST body**, and **nothing in the tool imports a run file**. Three
consequences: the import failure modes in *done when* below no longer exist; the
`.ts`/`.json` twin criterion becomes file-vs-POST-body; and M1b-1 ships no loader, which
retires the CLI/daemon asymmetry rather than policing it. An optional `note` field on the
run and on each task carries what JSON comments cannot.
*Done when* a non-empty `needs`, and a `worktree` value implying inheritance, are rejected
with an error naming M3 — not ignored; a `.json` run file and the same run as a POST body
validate to the same object; mode and ids come from `resolvePolicy` and `assertTaskId`, and
duplicate task ids are rejected; a run file above a harness `maxMode` is rejected naming
both values, before any subprocess starts; `maxConcurrency` defaults to 4, and a non-integer
or a value `< 1` is a validation error; and a run file driving `mock-agent.mjs` validates
offline, so M1b tests stay offline. Nothing in the tool imports a run file: the CLI reads a
`.json` file and the daemon receives a POST body. Importing is executing, and that boundary
is the whole difference between a convenience and a remote-code-execution hole.

**M1b-2 · `core/run.ts` · M · needs M1b-1**
The new centre of gravity. Run owns N Tasks; Task owns one agent, one worktree, one policy,
one result. The run's roll-up is **duration and turn count** — the only units that mean the
same thing across vendors; token figures stay per task, verbatim, tagged with the harness
that produced them, never summed. Concurrency pool honouring `maxConcurrency` — cheap here,
where there is no DAG, and awkward to retrofit into M3-1.
**Gap 1** — `TaskResult` records `stopReason` and nothing maps it to a status. ACP can end
a turn with `end_turn`, `max_tokens`, `max_turn_requests`, `refusal` or `cancelled`, and
they mean very different things: `max_tokens` is a task that stopped mid-edit with a
half-written file on disk, and today it is indistinguishable from success. The pipeline
gates on this. **Decided 2026-08-23 (ratified, #62 B1) — one table, in this module:**

| stopReason | status | note |
| --- | --- | --- |
| `end_turn` | `done` | normal; result block expected |
| `max_tokens` | `failed` | truncated mid-turn; worktree kept for inspection |
| `max_turn_requests` | `failed` | hit the harness's own turn cap |
| `refusal` | `failed` | agent declined; `summary` carries its text |
| `cancelled` | `timed_out` if the watchdog fired, else `cancelled` | the supervisor knows which |

**Revised by M0-4** — the table stands; its input does not. `cancelled` may never arrive:
copilot answers `end_turn` for a turn it cancelled (both samples, against a control run
proving the turn was cut short), contrary to ACP's MUST. And `end_turn` is now known to mean
*finished*, *I was cancelled*, or *someone sent a second prompt and killed my turn*.
**Key the status on the triple (`stopReason`, did we send a cancel, did the watchdog fire)**,
with the supervisor's own record authoritative and `stopReason` consulted only where the two
agree. A cancelled turn is also truncated mid-tool-call, so the "stopped mid-edit" hazard
recorded above for `max_tokens` applies to `timed_out` too.

**Gap 2** — the plan gives no rule for what happens to dependents when a dependency fails,
no rule for rolling task statuses into a run status, and its lifecycle
(`pending → running → done | failed | timed_out | cancelled`) has no state for "never
started because its dependency failed" — which is unavoidable the moment `needs` executes.
**Decided 2026-08-23 (ratified with amendment, #62 B1): add `skipped` to the terminal
states**; a failed, timed-out or cancelled task marks every transitive dependent `skipped`
(M3-1); run status = worst task status, ordered
**`done < warned < cancelled < skipped < timed_out < failed`**. Reserve the field name
`continueOnFailure?: boolean` now — **defer the behaviour** — so adding the escape hatch
later is not a schema break.
**Amendment — the ordering was missing two of its own statuses.** It read
`done < warned < skipped < failed`, while the lifecycle has five terminal states, so a run
whose only bad task timed out had no defined run status. The two are placed by how much they
should alarm someone reading a summary: `cancelled` is operator-intended and ranks mildest
of the bad states; `timed_out` means the supervisor cut a task off mid-tool-call, with the
same "half-written file on disk" hazard the table records for `max_tokens`, so it ranks just
below outright failure.
**Added 2026-09-05 — a JSON Schema for the run file, as an authoring aid only.** M1b-1
dropped the `.ts`/`.mjs` run file, and with it `satisfies Run` while writing one. A JSON
Schema gives that back: a `$schema` line at the top of a run file, and the editor completes
field names and marks bad ones as they are typed. It is **not** a second validator.
`validateRun` stays the only check that runs, because a schema cannot fill defaults, cannot
reach the agent registry for `resolvePolicy` and the `maxMode` ceiling, cannot apply
`assertTaskId` or spot a duplicate id, and cannot say "task dependencies land in M3" — and
checking one at runtime would need a library such as `ajv`, against the zero-runtime-
dependency trait. Nothing in the tool loads the schema file; only an editor reads it. It
lands here rather than in M1b-1 because this is where `--file` and the first real run file
arrive, and a schema with nothing pointing at it is a file nobody updates. Drift is the one
real cost, so `core/runfile.ts` exports `RUN_KEYS` and `TASK_KEYS` and one test asserts the
schema's property names equal those Sets — the validator stays the single source of truth.
**Amendment 2026-09-05 — the `$schema` line is deferred; the schema file is not.**
`schema/run.schema.json` ships and its drift test with it. The `$schema` line does not,
because it has nowhere honest to point yet: a repo-relative path breaks the moment a run
file sits in the repo being worked on, which is the normal case, and the raw URL for this
file 404s until the branch merges. The line is an editor convenience with no runtime effect,
so it costs nothing to add once a stable URL exists. One clause is struck from *done when*
below; the drift test — the only thing standing between the schema and a second, silently
wrong copy of the field list — is untouched.

**Amendment 2026-09-05 — `ask` inside a run file survives for exactly one asker.** Not
foreseen by the story. The limit is not "a run file", it is the **decider**: `makeAskPolicy`
owns a single readline over one stdin, so two tasks prompting at once would interleave two
questions on one line and attribute an answer to whichever asked last — the fail-open
shape #13 exists to prevent. So `ask` runs as asked when **one** task asks and a TTY exists;
otherwise every asking task re-resolves as `safe`, rather than renaming itself, so `safe`'s
own rules — including forcing `allowReadOutsideRoot` false — apply to what actually runs.
A notice on stderr says which case fired.

It is a downgrade often but not always, because every registry entry is `defaultMode: "ask"`
(`protocol/registry.ts`): a run file naming no mode has every task inherit one, and a
two-task file of that shape runs as `safe`. **M2-3's queue serves N askers in the daemon
only; M2-9's `attach` lifts the CLI's limit** (amended 2026-09-16, #33) — its recorded
decision (first writer wins; a second answer to a settled decision is a defined error) is
the same collision seen from the API side. `core/run.ts` takes the decider as
`RunOptions.askPolicy` and never builds one, so M2-3 supplies a different decider rather
than editing the pool.

The interactive half is **verified by hand, not by the suite**: a test runner has no TTY, the
same reason `AGENTS.md` ("Tests") records `--mode ask` as untestable in CI. Measured
2026-09-05 against `mock-agent.mjs` under a pty — the prompt appeared, `y` was answered, and
`ACP_TEST.md` was written. What CI does cover is the two halves that need no TTY: the
downgrade notices, and a `node:test` case asserting `askPolicy` reaches the asking task and
no other.

**Amendment 2026-09-05 — `--agent`, `--cmd` and `--mode` are refused alongside `--file`.**
A run file has already resolved all three per task, against each harness's ceiling. A flag
would be a second, unresolved answer to a settled question, and either direction of silent
precedence runs something other than what was asked for — the failure `resolvePolicy` raises
on rather than downgrades.

*Done when* `node:test` covers the stop-reason table and the roll-up ordering, a six-task
run file with `maxConcurrency: 2` never has three live subprocesses, and the run-file JSON
Schema's property names are asserted equal to `RUN_KEYS` and `TASK_KEYS` by a test.

**M1b-3 · `core/worktree.ts` · M · needs M1a-8**
`git worktree add` off a base ref into `.kapelle/wt/<runId>/<taskId>`. Preflight: repo
detection, dirty-tree refusal, base-ref resolution. Retention: remove the worktree on
success, **keep worktree and branch on failure or timeout when the task left work** so
partial work stays inspectable; a task that produced nothing is rolled back entirely. **Transactional spawn** — worktree creation, task
registration and agent start either all succeed or are all rolled back, so a failed spawn
never leaves an orphan worktree with no run record.
**Gap** — `.kapelle/` sits **inside the working tree of the repo being worked on**, and
the plan never reconciles that with its own rules. Three consequences: the dirty-tree
refusal above will refuse on the supervisor's own state directory from the second run
onward; M1b-4's `git status --porcelain` cross-check will attribute supervisor files to the
agent; and a worktree nested inside the parent tree is inside the parent's `#guardPath`
root when a task runs from the repo root. **Decided 2026-08-23 (ratified with amendment, #62 B1): a preflight step that requires
`.kapelle/` to be git-ignored** — **refusing to start with an instruction if it is
neither ignored nor tracked**, refusing to start if the path is *tracked* — plus explicit
exclusion from the diff cross-check (M1b-4). Keeping state in-repo is right, discoverable
and per-project; it just has to be invisible to git.
**Amendment — the preflight cannot append it.** As written it appended `.kapelle/` to
`.gitignore` when absent, which dirties the working tree the same preflight refuses to start
on: the first run in a fresh repo would either refuse after having modified the user's file,
or need an exception carved for its own edit. It is also a write to someone's repository
that nobody asked for, on a tool whose entire posture is that it does not touch things
without permission. So it **refuses with the fix in the message** — *"add `.kapelle/` to
.gitignore and re-run"* — a one-time cost per repository, paid deliberately.

**Amendment 2026-09-20 (#129) — reversed. The state moves out of the repository, and
the dirty-tree refusal becomes a notice.** The decision above was ratified on the reading
that in-repo state is "right, discoverable and per-project", and the toll — one
`.gitignore` edit and a commit — was thought one-time and small. Using it said otherwise.
The `.gitignore` edit is paid per repository, by a tool whose whole posture is that it asks
nothing; and the dirty-tree refusal turned out to be the worse half, because a supervisor
whose purpose is to run agents while the operator works cannot also demand the operator's
tree be clean. It forced a stash-or-temp-commit decision, every run, on changes no task
would ever touch.

Neither refusal was load-bearing. `git worktree add` succeeds against a dirty main tree,
and a worktree is a separate checkout the operator's edits never reach; and M1c-3's merge
already refuses **per file** — only where a dirty path overlaps a path a task branch
touched — which is the one moment a dirty tree can cost work. The blunt refusal at run
start was a second, coarser copy of a check that already existed in the right place.

So: worktrees, run records, event logs and stderr logs move to
`$XDG_STATE_HOME/kapelle/repos/<name>-<hash>/` (`stateDirFor`, `core/runtime.ts`); both
ignore refusals and `checkStateDir` are deleted, with the two daemon 409s they raised; and
the dirty tree becomes one advisory line naming the count and the base commit, which
`--quiet` drops and which fires only on the worktree path, since the shared-cwd fallback
runs tasks *in* the dirty tree. **`<repo>/.kapelle/config.json` stays**, and may now be
committed: it is a per-project setting a team may want to share, and the only file the tool
reads from inside a repository.

The third consequence in the Gap above — a worktree nested inside the parent's
`#guardPath` root — **closes** rather than moving, since checkouts are no longer inside the
repository at all.

**The key is the repository's path**, which is the one cost this takes on: rename or move a
repository and its workspace is stranded. A marker file in `.git/` would survive the move
and was judged more machinery than the problem is worth (decided 2026-09-20, #129). The
boot sweep therefore **reports and keeps** a workspace whose repository is gone, and deletes
it only when an operator on a TTY answers yes — a path that is gone reads identically for a
rename, a move and a delete, and those want opposite answers. The notice names an exact
command for each ending, and the repair is a verb — `kapelle workspace move <old> <new>` —
rather than a printed `mv`: measured 2026-09-20, git keeps the old absolute path on both
sides of a worktree link, so `mv` alone leaves every checkout `prunable` and the next
`git worktree prune` deletes the work it has just moved. `moveWorkspace` does the
`git worktree repair` in the same call, so the two halves cannot be separated. The bare
`kapelle workspace` prints where a repository's state lives, which stopped being answerable
by looking once it left the repository.
*Done when* a run leaves `git worktree list` clean after success and populated after
failure, and killing a task mid-spawn leaves no orphan worktree without a run record.
**Landed 2026-09-06 (#19).** `core/worktree.ts`, driven by `core/run.ts`'s pool: one
`acquire` before the executor, one `release` after, and `taskCwd` deleted. Three decisions
were taken in scoping and are recorded on the issue. **(1) A cwd that cannot carry
worktrees falls back with a notice** rather than refusing — not a repository, or a
repository with no commit to branch from. Refusing would make a git repository a
precondition of the CLI's own suite, which drives `--file` runs in `mkdtemp` directories
(`integration/helpers.ts:36`); the notice is the containment variant and survives `--quiet`
(#13), because it says a safety property is absent. **(2) The spawn transaction is
in-memory.** A task whose worktree is untouched at release — no diff, HEAD still at the base
sha — has its checkout removed either way; the branch is removed only for a non-releasing
status, the shape a failed spawn takes today, while a `done`/`warned` task with an empty
diff leaves its branch at the base ref without an empty commit. A `kill -9` mid-spawn can
still orphan one; that is M2-5. The record it reconciles against is written on every task
transition as of M2-6 (#36); before that, `run.json` landed only after the run ended, so a
`kill -9` left nothing to reconcile. **(3) Teardown
covers the whole `TaskStatus` union now**, including `warned` (M1b-4) and `timed_out`
(M1c-1), which have no producer — the reason M1b-2 gave for shipping the whole severity
ordering early. `done` and `warned` release, matching the two statuses the CLI exits 0 for
(the CLI's exit-code rule for run files); everything below keeps its worktree, uncommitted, for reading.
**Review found three ways retention could act on the wrong thing (#85, all measured
2026-09-07, each with a test that is red without its fix).** (a) `git status --porcelain`
fixes the format, not the content: `status.showUntrackedFiles=no` empties it, so a task
whose entire output was new files read as *untouched* and had its checkout removed with the
work still in it. Every check now passes `--untracked-files=all`, which no config can
weaken. (b) `release` assumed the checkout was still on the task branch. An agent running
`git checkout -b` in its own worktree moved HEAD, and the commit then landed on that ref —
or dangled, on a detached HEAD — while the branch this run advertises stayed at its base
ref, so M1c-3 would merge nothing and call it success. It now verifies the symbolic ref and
**keeps the checkout with a warning** rather than acting. (c) A `--cwd` naming a
subdirectory was re-entered at the checkout *root*, handing the task the whole repository
and widening `#guardPath` from the requested subtree — a safety boundary moved by where a
worktree happens to live. The repo-relative prefix is preserved — subtracted from the **realpath** of both sides,
because `--show-toplevel` resolves symlinks while `--cwd` is the string that was typed, and
a second review round measured that mismatch putting one task inside *another task's*
checkout, its own branch left empty. A containment check on the joined path refuses
anything outside the checkout, and is unreachable by construction once the prefix is
honest — kept because this boundary has already moved once. Review also found that both
ignore refusals told the operator to do something the next preflight rejects: editing
`.gitignore` is itself an uncommitted change. They now say to commit it, and offer
`.git/info/exclude` for a tree that must stay clean.
**Gap found in review — nothing said who commits the work.** "Remove the worktree on
success" and "the branch always survives" only hold together if something commits first:
otherwise `git worktree remove` refuses on the dirty tree or discards the work, and M1c-3
would merge a branch sitting at its own base ref. `release` now commits onto
`kapelle/<runId>/<taskId>` before removing, and `--force`s the removal because ignored
files a task installed would otherwise block it.

**M1b-4 · `core/result.ts` · M · needs M1b-2**
Prompt preamble requesting a `<task-result>` block with `<status>`, `<summary>`,
`<details>`, optional `<files>` and `<branch>`. Extraction is a regex for the wrapper, then
one per field. Strictness: `null` if the wrapper is absent, or if any of
status/summary/details is missing or empty after trimming; a missing *optional* field is
`undefined`, not a rejection. `TaskRun` (the implementation of this story's `TaskResult`)
carries the agent-reported fields beside the observed ones the run already records:
`stopReason`, duration, tokens/usage semantics, and `warnings[]`. Permission count and the
git tree are internal cross-check inputs, not stored on the result. Cross-check writes
`warnings[]` — status `success` with an empty diff;
`<files>` naming paths the diff does not contain; a non-empty diff with no block at all;
plus `policyNeverFired`.
**Amended 2026-09-10 (M1c-6, #30): a fifth, `filesUnclaimed` — the diff holding a path
`<files>` never names.** The list above walks one way only, which the preamble does not:
it already asks for *"one repo-relative path per line, only if you changed files"*, so the
rule was written and never verified. A pi task exposed it. The `pi-lens` extension that pi
loads from `~/.pi/agent/settings.json` (4.1.5, `dist/index.js:2465`) wrote its telemetry
(`.pi-lens-probe-home/`, eight files) into the workspace root; the task claimed `NOTE-pi.md`
alone and finished `done` with nothing to read; `release` then committed all nine to the
task branch. It fires **only where `<files>` is present and non-empty** — omitting the
optional field is what an agent that forgot looks like, and warning on its absence would
fire on every task that never used it and double up with `policyNeverFired`, which is the
check that already speaks for a tree nobody described. `<files>` is our extension to ensemble's schema and exists
precisely to make this check possible.
**Amended 2026-09-18 (M2 retro, #119): `claimedSuccessNoDiff` is removed.** It fired on
status `success` plus an unchanged tree and never read `<files>`, so it warned on every
read-only task that worked — the claim ("no files") and the tree ("no change") agreed.
Measured on a real daemon run (opencode 1.18.30): a one-sentence summary task finished
`warned`. It broke this amendment's own rule that an absent `<files>` must not warn, and a
`<files>` that names paths is already covered by `filesNotInDiff`. What it alone caught — a
task meant to change something that changed nothing, listed nothing and said `success` — is
no longer detected by the cross-check. Its branch is left at its base ref with no commit, so
there is no commit that could pass for the work, but the report does not surface that and a
person must inspect git to see it. Four checks remain.
**Revised by M0-1: `policyNeverFired` is now a required check, not a nicety.** The survey
found opencode produces a non-empty diff with zero permission requests *by default* — the
exact signature this warning exists to catch — so on opencode it fires on
every mutating task. Two consequences: the warning text must not read as an anomaly report,
and it should be paired with M1a-4's `asksPermission: false` so a run says "this harness
never asks" once, rather than crying wolf per task. Excludes `.kapelle/` from the diff (M1b-3).
**Warnings publish on the bus and never fail the task** — a read-only stage legitimately
produces no diff, and making disagreement fatal would turn every harness quirk into a hard
stop and break the review stages the pipeline is built on.
**Revised by M0-5: `tokens` has a source, and it is not the one this story assumed.** The
per-turn count lives on the `session/prompt` **response** (`usage`), not on `usage_update`,
and `AcpAgent.prompt()` discarded it. **Landed in M1a-3 (#62 B3)** — `prompt()` now returns
the whole `PromptResponse`, so the count is already in hand and this story only has to
render it. Two constraints come with it: the field is `UNSTABLE` in the ACP schema and
absent from the published docs, so pin it with an M1b-5 `mock-agent.mjs` case; and it is
**cumulative on copilot where it is per-turn on opencode and claude-agent-acp**, so
`TaskResult` must record which semantics produced the number rather than typing a bare
`tokens`. `usage_update`'s `used` is context occupancy and cannot fill this field.
**Gap** — the plan specifies extraction returning `null` but never says what the task's
*status* then is, nor what M3-3 hands a successor when there is no summary to hand it.
Warning-only is the right posture, but it leaves `TaskResult.summary` undefined for exactly
the handoff M3 is built on. **Decided 2026-08-23 (#62 B1), two steps — the original first
step is struck:** (1) status stays whatever the stop-reason table says,
`warnings += "noResultBlock"`, and `summary` is synthesised from the tail of the final
message and **explicitly flagged as synthesised**; (2) a successor's prompt states plainly
that the predecessor reported nothing structured, rather than passing a synthesised summary
off as the agent's own words (M3-3). A missing block **never fails the task** — compliance
with a prompt preamble is not enforceable, and failing on it would make a non-compliant
harness unusable rather than noisy, which is the shape of overclaim R1 and M0-6 exist to
prevent.
**Struck: the retry.** The original step (1) sent *one* bounded follow-up prompt in the same
session — *"Reply with only the `<task-result>` block"* — on the reasoning that it costs one
turn and converts most misses into hits. **It cannot ship.** M0-4's own recorded consequence
is *"one prompt per session per task, and never a 'nudge'"*: on copilot the `session/prompt`
handler calls `session.abort()` unconditionally as its first action
([github/copilot-cli#4555](https://github.com/github/copilot-cli/issues/4555)), tearing down
background work **even when no turn is in flight**, and on opencode a second prompt lands in
the previous turn's context where the model reads it as a suspected prompt injection. The
retry would silently destroy the very work whose result it was trying to recover. The
structural half is narrower than this story assumed: #62's R5 refuses a prompt only during
a live turn (M1a-3), and a re-ask sent after `end_turn` would reach the harness
(`docs/FINDINGS.md` §Multi-turn, 2026-09-15). The retry stays struck as policy, not as
an impossibility: copilot's handler aborts background work on any prompt (#4555), so the
client must not send one. The conflict predates today: it was written into M1b-4 before
M0-4 measured the behaviour, and survived because nothing forced the two to be read together.
*Done when* `node:test` covers the strictness matrix field by field, and a fixture exists
per warning class.
**Landed 2026-09-07 (#20).** `core/result.ts` — preamble, extractor, cross-check, all pure —
called from `runTask`, with `runOne` merging the verdict onto `TaskRun`. `TaskRun` **is** the
story's `TaskResult`: the agent-reported half (`result`, `summary`, `summarySynthesised`,
`warnings`) beside the observed half it already carried. Two decisions were taken in scoping
and are recorded on the issue. **(1) A warning promotes `done` to `warned`** — the producer
that status has been waiting for since M1b-2 — and promotes nothing else, because reading
`warned` over a refusal would hide it behind a status the CLI exits 0 for. **(2) The preamble
goes on every prompt**, the single-agent path included, so there is one composer rather than
two answers to what a prompt looks like. Three things the build settled that the story did
not. `diff: undefined` is **unknown, never empty**: outside a repository every tree-shaped
check skips itself, or the no-repo fallback would warn on every task it ran. Result warnings
are published on the bus as `_client_result_warning` and never fail the task. `policyNeverFired`
does **not** fire where the registry already says `asksPermission: false` — `warningsFor`
marks that containment line with `onceKey`, so the run prints it once per harness instead of
once per task — a second per-task line would be the crying wolf M0-1 warned about rather than
a fix for it. The dedupe is keyed, not blanket: `tests/cli.test.ts:206` fixes the *advisory* line as
deliberately per task, and that line carries no `onceKey`, so it still repeats. And `<status>` is kept as the
agent's own word rather than a closed vocabulary: a harness that writes "ok" has still
reported, and rejecting the block over a synonym would throw away a good summary.
`mock-agent.mjs` now sends a compliant block, which is what keeps the happy path exercisable
offline; M1b-5 still owns the non-compliant fixtures.
**Review round (#88) moved the cross-check's input twice, both times measured.** The diff was
read as porcelain *text*, and `git()` trims — so `M run.ts`, the commonest shape there is,
lost its status column and read as the path `un.ts`, warning `filesNotInDiff` about a file
the agent had correctly reported. It is now `changedPaths`, over `git status -z`, which
writes paths verbatim and gives a rename's source its own entry: that deleted the unquoter
and the quote-state scan for ` -> ` along with the bug, and `core/tests/worktree.test.ts` proves
the reading against git itself rather than against fixtures. Second, the tree is read **only
for a task with its own worktree**. In the shared-cwd fallback every task sees every other
task's files, measured as a task that changed nothing being told it had changed the tree
without asking permission — so isolation absent means the tree is *unknown*, which is the
same rule the no-repository case already followed.

**M1b-5 · Extend `mock-agent` · S · needs M1b-4**
Multiple sessions, a permission timeout, a malformed `<task-result>`, a missing block that
answers the re-ask on the second turn, and fixtures tripping each cross-check warning.
*Done when* every new client path is exercisable with nothing installed — the property that
keeps this project verifiable offline.
**Landed 2026-09-08 (#21).** Fixtures are selected by `--scenario <name>` on **argv**, not
by a keyword in the prompt. The story's own `silent-session` case proves why: it fires during
the handshake, before any prompt exists, so no keyword could reach it. `refuse` moved to the
same surface with the rest, so prompt text is load-bearing nowhere now. An unknown name exits
2 instead of falling back to the compliant path — a typo that quietly ran the happy fixture
would make a test pass for the wrong reason. Five block-shaped fixtures cover the four
cross-check kinds **one at a time**, which is the property the suite asserts: each card
carries exactly one `!` line. That is why `files-not-in-diff` reported `partial` rather than
`success` at landing — a success claim over an unchanged tree would have tripped
`claimedSuccessNoDiff` too —
and why `unasked-write` writes through node's own `fs` rather than `fs/write_text_file`,
since `policyNeverFired` is about the mutation the client never sees.
Three of the story's five items were substituted in scoping, each recorded on the issue.
**Multiple sessions** is unreachable — `AcpAgent` holds one `sessionId` and each task gets
its own subprocess — so the cheap half landed instead: an id minted per `session/new`, and a
refusal for any id the mock never issued. **The permission timeout** is M2-3's clock, so the
handshake deadline stands in for it; the mock's silence on `session/new` replaced the inline
`node -e` script `protocol/tests/agent.test.ts` used to carry, which is a deletion rather
than a second fixture. **The re-ask** is gone from the client (#62 R5), so the missing block
is one turn only. Folded in as well: M0-5's pin of `usage` on the `session/prompt`
**response**, which the mock had never sent.
**Amended 2026-09-18 (#126): the `claimedSuccessNoDiff` check those `partial` choices
dodged is removed** (M1b-4's #119 amendment above). `files-not-in-diff` now reports
`success` and still trips only `filesNotInDiff`. The renamed `read-only` fixture is the
no-warning control, so those five block-shaped fixtures cover three warning kinds one at a
time plus that control, not the four kinds named at landing.

**M1b-6 · `hostile-agent` · S · needs M1a-3**
Path escape (`../../etc/passwd`, absolute paths, symlink), mutation without asking,
malformed JSON-RPC, oversized payload, a method we do not implement.
*Done when* each hostile attempt is handled — refused with a specific error where the
client has a request to answer, or safely dropped/ignored for malformed or oversized input —
and the run continues.
**Landed 2026-09-08 (#22).** `hostile-agent.mjs` beside `mock-agent.mjs`, one attack per
`--scenario` and **no default** — a bare run exits 2, because a hostile agent with no
attack selected is a worse mock and a typo that ran it would make a containment test pass
without containing anything. `protocol/tests/hostile.test.ts` drives all eight attack
scenarios, and every case asserts the attack was handled — refused, allowed, or dropped as
the scenario expects — **and** that the turn still ends. The second half is the one that
gets forgotten, and a client that dies on hostile input has not contained it.
**Two of the five were already handled** and needed only recording — a non-JSON line was
ignored, and an unimplemented method already answered with a named error rather than a
crash. **Three were live holes**, and each fix has a test that is red without it.
**(1) The symlink**, closed as M1a-3 said it would be. **(2) Mutation without asking** —
`fs/write_text_file` never consulted the policy, so `safe` refused the *request* to edit
and then performed the edit for any harness that skipped the request and called the file
service directly. Decided in scoping: `#guardWrite` puts it through the same policy under
the honest label `kind: "edit"`, which is what makes `safePolicy` refuse it. This widens
the sentence "the policy filters what a harness *asks*" by exactly one case, and no
further: a mutation through the harness's own shell is still outside the policy's reach
and still inferred afterwards by `policyNeverFired`. The allow-all case is tested too —
without it, deleting `#guardWrite` and banning every `fs` write outright would pass.
**Review round, 2026-09-08.** The first cut consulted the policy on *every*
`fs/write_text_file`, the follow-up write a well-behaved harness sends after its own
approved `session/request_permission` included — measured against `mock-agent`, one edit
became two `ask` prompts and two `_client_permission` events. A write that follows an
approved permission for the same resolved path now reuses that decision. **The approval
covers one write and is consumed by it**, and there is deliberately no standing grant even
for `allow_always`: `pickOption` prefers `allow_once` and reaches `allow_always` only when
the harness offered nothing narrower (and, since M12-4, only under `auto`), so an "always"
entry would be a session-long grant for a path the human never chose to grant that way —
`hostile-agent`'s `always-menu` scenario is that shape, and its test counts two decisions
for two writes. A *denial* is the one sticky entry, so a harness that writes after being
refused is refused again without re-asking. Approval for one path never covers another:
measured, a harness approved for `ALLOWED.md` that then wrote `OTHER.md` was put back
through the policy under the real target's name.
**#310, 2026-11-04.** An approval now binds to the bytes and files the request showed.
The rule is at `#writeDecisions` in `protocol/agent.ts`. The person took two decisions.
**D1:** a request that shows no text keeps the one-write path grant, because two
questions for one edit is the noise the review round above removed. **D2:** a write
whose bytes differ re-enters `#guardWrite` rather than being refused, so the person sees
the bytes that will land, and a harness whose diff holds only a fragment still writes.
**(3) Oversized payload** — there was no cap at all; `MAX_LINE_LENGTH` is 32 MiB, and the
line is dropped with a stderr notice while the turn carries on. The ceiling is recorded at
the constant: `readline` has already buffered the line by the time the check runs, so this
refuses the payload rather than bounding the memory that held it, and a real bound means a
manual chunk scanner over stdout. Two things the build settled. The flood the fixture
sends is a **well-formed** `agent_message_chunk` carrying a marker, not garbage — a
malformed flood would be dropped by `JSON.parse`'s own `catch` even with no cap, and the
test could not tell the two apart. And `guardAgent` in `protocol/tests/agent.test.ts` now
passes an allow-all policy: `AcpAgent`'s default is `DENY_ALL`, so after (2) that suite
would have gone green for the wrong reason, and keeping the path guard and the policy in
separate suites is the same separation the architecture note asks for.

**M1b-7 · Per-task stderr capture · XS · needs M1b-3**
**Gap, narrowed by M1a-3** — stderr was discarded unless `--verbose`. M1a-3 now retains it
in memory and attaches it to the rejection when a harness **dies**
(`docs/stories/M1a.md`, the `Decided 2026-08-31` block under M1a-3), which covers a harness that
**dies during the handshake**. What remains for this story is the **durable**
record: a harness that dies leaves nothing on disk, a *live* harness's stderr is still only
mirrored under `--verbose`, and under a daemon nobody is watching a terminal.
**Decision: capture to `.kapelle/runs/<id>/<taskId>.stderr.log` unconditionally**;
`--verbose` continues to mirror it to the terminal.
*Done when* a harness that fails to start leaves a log containing its real error rather than
only `Internal error (code -32603)`.
**Decided 2026-09-07 (issue #23), the two forks the file name left open.**
**Run files only** — the single-prompt CLI mints no run id and has no task id (the single-prompt path in `run.ts`),
and the operator who typed it is watching the terminal the story says nobody watches.
**A cwd that cannot carry worktrees still logs** — a non-repository cwd falls back to the
shared cwd, and that fallback is the CI shape this story exists for, so the log follows it
there. A repository with no commits falls back to the shared cwd too, but its log goes to
the repository's own workspace under `stateDirFor(root)`, beside where worktrees would have been (`.kapelle/` until #129).
`openWorktrees` now returns the `root` it chose, because worktrees are no longer the only
state under `stateDirFor(root)`: a caller guessing `cwd` would split the directory in two
whenever `--cwd` names a subdirectory.
**Landed 2026-09-07 (#23).** `core/run.ts` resolves the log path and `AcpAgent` opens the
file exclusively (`ax`) so a re-run never mixes two executions in one file. Run-file tasks
write `.kapelle/runs/<runId>/<taskId>.stderr.log` regardless of `--verbose`/`--quiet`;
the single-prompt CLI does not. A log directory that cannot be made is a notice, never a
status change. Spawn failures write the harness's own reason to the file, not only
`Internal error (code -32603)`.

**M1b-8 · Retire `fanout.mjs` · S · needs M1b-2**
Its job becomes "a run file with N independent tasks". Port `tasks.json` to the new schema
as a worked example.
*Done when* `npm run fanout` is gone from `package.json` and the README shows the run file
instead.
**Landed 2026-09-07 (#24).** `fanout.mjs` and the `npm run fanout` script are gone.
`tasks.json` is now the worked run-file example and README shows `node run.ts --file`
instead of the retired script.
