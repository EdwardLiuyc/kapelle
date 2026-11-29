# Story breakdown

`PROJECT-PLAN.md` reviewed against the code and sliced into deliverable stories.

## Where this came from

The plan was reviewed line by line against the source before being broken down. **It held
up.** The architecture is coherent, the decisions table records *why* rather than only
*what*, prior art is metabolised rather than copied, and every code reference in it
(`protocol/agent.ts`, `agents.mjs`, `render.mjs`) checks out. It was written with the code open.

What it lacked was not architecture. It was a set of **contract-level decisions that
several modules each need and none of them owns** — identifiers, terminal-state mapping,
failure propagation — plus a few places where a milestone's scope and its own verification
checklist disagreed. Those are recorded here, inside the story that closes each one, so
that finishing the story clears the gap rather than deferring it.

Three structural deviations from the plan, each argued in the story that carries it:

1. **M1 is split into M1a / M1b / M1c.** The plan's M1 is ten modules, a toolchain
   migration, a five-file port, two test doubles and a merge command — coherent as a
   destination, unusable as a unit of work.
2. **`--rebase` moves from M1 to M3**, landing with the pipelines that give it meaning
   (M1c-3).
3. **`node:test` is the unit-test runner** for pure functions (M1a-1), and — amended
   2026-08-31 — for behaviour whose subject is the wire itself.

## Reading a story

- **Size** — `XS` under 2h · `S` half a day · `M` 1–2 days · `L` 3–5 days.
- **Needs** — hard ordering only. Anything unlisted can run in parallel.
- **Gap** — what the plan left undefined, contradictory, or unowned. Present only where
  there is one.
- **Done when** — the observable check. If it cannot be observed, it is not a criterion.

## Decided before M1a starts

**Settled 2026-08-23 in the M0 retrospective (#62).** Eleven stories opened with a decision
rather than code: the ten below, plus **M2-2** (event log shape and cursor semantics), which
was and remains deferred to M2 planning — not past it, because M2-2's *size* depends on the
answer.

All ten are **ratified as written**, with four amendments found by walking them. They were
ratified rather than re-opened for a reason worth keeping: every one is a convention — a
timeout value, an id format, a status vocabulary, a git-ignore path — and M0's seven-for-seven
correction rate was entirely against claims about *what harnesses do*. Nothing M0 measured
touches any of these ten.

| story | outcome |
| --- | --- |
| **M1a-1** (`node:test`) | ratified |
| **M1a-3** (request timeout) | ratified, and the story grew three things: B3's usage capture, R4's cancel-intent event, R5's in-flight guard |
| **M1a-4** (registry `env` field) | ratified; gains `measuredOn` (B2) and the unverified-entry notice (B5) |
| **M1a-5** (`allowReadOutsideRoot`) | ratified; R1 resolved alongside it |
| **M1a-8** (ids and branch names) | ratified **with amendment** — the charset produced illegal git refs |
| **M1b-1** (`needs` rejected at M1) | ratified |
| **M1b-2** (`stopReason` mapping, `skipped`, roll-up ordering) | ratified **with amendment** — two statuses were unplaced in the ordering |
| **M1b-3** (`.kapelle/` git-ignore) | ratified **with amendment**, then **reversed 2026-09-20 (#129)** — state moved out of the repository |
| **M1b-4** (missing result block) | **decided** — the retro was right that only extraction had been settled, not disposition |
| **M1c-3** (`--rebase` deferral) | ratified |

**The labelling convention that stops this recurring:** text that has been decided reads
**`Decided <date>`**; text that is still a draft reads **`Proposed`**. B1 existed because the
two were indistinguishable. Each of the ten below now carries a date; story-local decisions
elsewhere in this file were not in the retro's scope and are unchanged.

---

## M0 — Reconnaissance

Builds nothing except three papercut fixes. Every M1 default depends on its findings.

### M0-1 · Harness availability and handshake survey · S · DONE

> Survey complete — `FINDINGS.md`, M0-1 section. All three targets **available**
> (opencode 1.18.18, claude-agent-acp 0.49.0, copilot 1.0.78), none unavailable, none
> untested. `loadSession: true` on all three. No harness calls `fs/*`. opencode never
> sends `session/request_permission` and wrote a file under `safe`. The stories below
> marked *(revised by M0-1)* changed as a result.
Run the current MVP against `opencode acp`, `claude-agent-acp` and `copilot --acp`. Record
per harness: does it spawn, does it complete a turn, which `session/update` variants arrive
that `render.mjs` does not handle, which methods hit the `#handleRequest` default
(`protocol/agent.ts`), and what `agentCapabilities` it advertises.
**Gap** — the plan's decisions table asserts all three harnesses are "verified end-to-end",
and every M0 story downstream assumes they are installed and authenticated. Nothing names
what happens if one is not. That is the single biggest schedule risk in the plan and it is
unwritten.
*Done when* the findings note has a row per harness, and any harness that could not be
installed or authenticated is recorded as **unavailable rather than untested** — the two
have very different consequences for M1a-4. Also record `agentCapabilities.loadSession`
per harness: the plan frames persistence as history-only "because ACP has no resume", which
is true of the protocol but not necessarily of every harness, and a harness that advertises
it is a cheap win later.

**M0-2 · Registry papercut fixes · XS**
`copilot acp` → `copilot --acp` (`agents.mjs`). Bake `env -u CLAUDECODE` into the
`claude` entry (`agents.mjs`) — a two-line fix for a papercut `CLAUDE.md` documents at
length.
**Revised by M0-1** — `copilot --acp` confirmed against `copilot --help` (1.0.78), and the
env scrub is three variables, not one: `CLAUDECODE`, `CLAUDE_CODE_SSE_PORT`,
`CLAUDE_CODE_ENTRYPOINT`. That is what M0-1 ran with successfully.
*Done when* both harnesses start from a clean shell with no manual env fiddling.
*Note* the `claude` fix needs the registry `env` field from M1a-4, or a stopgap that M1a-4
replaces.
**DONE** — both verified end-to-end (copilot 1.0.78, claude-agent-acp 0.49.0, each
completing a turn from inside a Claude Code session with no `env -u` prefix). The env list
went straight into a registry `env` field shaped `{unset?, set?}`, so M1a-4 inherits it
rather than replacing a stopgap. Two things the story did not anticipate: the negative
control **did not reproduce** — 0.49.0 tolerates an inherited `CLAUDECODE`, so the scrub is
regression insurance, not a live fix — and the deprecated `claude-code` entry was
**removed** rather than fixed alongside `claude`, leaving one Claude harness id.

**M0-3 · Terminal and shell-routing spike · M · needs M0-1**
Flip `clientCapabilities.terminal` to `true` (`protocol/agent.ts`), stub `terminal/*` as logging
no-ops in `#handleRequest`, and run each harness on "run the tests" in a throwaway
workspace under `--mode auto` — under `safe` the `execute` permission is denied before any
terminal call would happen.
*Done when* each harness has a recorded verdict on two **separate** questions: does
`terminal/create` ever arrive (scopes M3-5), and does it route commands across our boundary
with real argv or run them internally (populates the containment label). The second
outlives the first, which is why it is recorded separately.
**Done 2026-08-21** (`docs/FINDINGS.md` §M0-3). Two corrections to this text as written:
the stub cannot be a "logging no-op" — `terminal/create` must return a `terminalId` or the
turn dies, so it really executes; and the answer to question 2 is not binary. **No harness
called `terminal/create`** even with the capability advertised, and the command text
reaches us on ordinary `session/update` notifications — a channel neither this story nor
the plan anticipated.

**M0-4 · Cancellation probe · S · needs M0-1**
Send `session/cancel` mid-turn to each harness. Record whether the turn ends promptly and
with what `stopReason`. Confirm the expectation that none accepts a second `session/prompt`
while a turn is in flight.
*Done when* the note states the observed stop reason and latency per harness — M1c-1's TTL
rung is only as good as this answer.
**Done 2026-08-21** (`docs/FINDINGS.md` §M0-4). Three corrections to this text as
written. The probe could not be a `run.mjs` run: its SIGINT path kills at 2 s
(`run.mjs`) and `#failAll` (`protocol/agent.ts`) would have turned any slower cancel into
an exit error, so the answer needed tooling that cancels and waits — plus an **uninterrupted
control run**, without which "the turn ended" cannot be told from "the turn was ending
anyway". The expectation about a second `session/prompt` is **false on all three**: none
rejects it, the in-flight turn dies, and both requests answer `end_turn`. And latency turned
out not to be the interesting number — everything landed inside 64 ms — while
**copilot reports `end_turn` for a turn it cancelled**, which is what actually moves M1b-2.

**M0-5 · Context window and usage reporting survey · S · needs M0-1**
*(refocused mid-story, 2026-08-22 — was "Usage reporting survey")*
Per harness: does `usage_update` arrive, and what do its fields mean? `{used, size}` is
context occupancy, not spend. **The focus is the context window: how much a task has left,
how reliable `size` and `used` are, and whether the harness marks "running out of tokens",
"no credits left" or a "90% used" warning at all.** Cumulative or billable counts and
anything naming the model actually selected are recorded too, but the price table they feed
is nice-to-have, not a deliverable.
*Done when* the note states, per harness, whether the context numbers can be trusted as a
budget and what exhaustion signal exists — and distinguishes occupancy from spend.
**Done 2026-08-22** (`docs/FINDINGS.md` §M0-5). Four corrections to this text as written.
The story's `{used, size}` shape is right but **incomplete**: `cost` (cumulative USD) rides
on the same notification from two of three harnesses, and `size` is per-model rather than the
constant M0-1 recorded. The **cumulative-or-billable count the story went looking for is not
on `usage_update` at all** — it is `usage` on the `session/prompt` response, populated by all
three, `UNSTABLE` in the schema and absent from the published docs, and **cumulative on
copilot where it is per-turn on opencode and claude-agent-acp**, which is the finding most
likely to produce a wrong number quietly. "Anything naming the model actually selected" is
**answered yes for all three**, in `configOptions` on the `session/new` response, not in
copilot's `config_option_update` — that notification only repeats what `session/new` said and
did not re-fire when we changed the model. And the survey needed a **second run per harness
on a different model**, not a longer turn: opencode's `cost.amount: 0` is the provider being
unmetered, proven only by switching it to a metered one, where the same field reported real
spend.
**The refocused question — can a supervisor see a task running out? — answers no on two of
three harnesses.** ACP has no quota, credit or threshold concept at all (schema 0.28.1), and
its only exhaustion stop reasons, `max_tokens` and `max_turn_requests`, appeared in none of
eleven sessions. **claude-agent-acp is the only harness that warns**, via a vendor `_meta`
extension (`_claude/rateLimit`: `allowed_warning`, `utilization`, `resetsAt`,
`credits_required`, `out_of_credits`) that `render.mjs` drops today and that we never saw
fire, being nowhere near a limit. copilot and opencode report consumption with nothing to
compare it against. So the threshold is **ours to compute** — and the survey found `size`
unfit for that denominator on two harnesses: claude reports 200k for the whole of a session's
first turn regardless of the real window, and copilot's 200000 matches neither its own
264k window nor the ~175k it leaves usable. Compaction is announced only in prose; on copilot
`used` drops silently one turn late, on claude it rose through one. **opencode emits
`usage_update` once per turn, at the end**, so it offers no in-turn context signal at all.

**M0-6 · Correct the safety claims · S** *(was XS; revised by M0-1)*
`CLAUDE.md` and `README.md` both say "even `--mode auto` cannot write outside the
workspace root". True of `fs/*` only; a shelling agent never touches `#guardPath`. The
policy does still fire on the `execute` tool call, but it judges an agent-authored title
string, not argv.
**Revised by M0-1 — this is no longer XS, and the drafted wording is itself an
overclaim.** The survey found that against opencode *nothing* crosses the protocol: no
`fs/*` call, no `session/request_permission`, and a file written to disk while running
under `safePolicy`. "`safe` blocks everything that crosses the protocol" is true and
useless there, because it reads as a guarantee to anyone who has not measured what crosses.
It also found `#guardPath` protects nothing in production — no harness calls `fs/*` at all —
so the sentence it is correcting is wrong in a second way the story did not anticipate.
**Decision: the claim becomes per-harness and points at the registry**, along the lines of
*`safe` blocks what a harness routes through the protocol; a harness that routes nothing —
opencode today — is uncontained, and the registry says which is which.*
*Done when* `CLAUDE.md` and `README.md` both carry the per-harness claim, name opencode
as uncontained, and no longer imply `#guardPath` bounds `--mode auto`.
**Done 2026-08-23** (`c4307f3`). One correction to the story as written: the claim lived at
**four** sites, not the two it names. And one thing nobody could have scoped — **the shipped
wording was measurably stale within hours.** M0-7 re-verified copilot on 1.0.80 and found it
now reads a named file through a native `read` tool that `safe` allows; the "shells `cat`,
so `safe` refuses its reads" half was true of 1.0.78 only. M0-7 carries the fix; this story
stays closed. The durable lesson is that a per-harness safety claim is a claim about a
**build**, and needs the version in the sentence.

**M0-7 · Findings note · XS · needs M0-1, M0-3, M0-4, M0-5**
`docs/FINDINGS.md`. The input to M1a-4's containment labels and env list, M1c-1's TTL
default, and M3-5's terminal scope.
**Partially landed with M0-1** — the file exists, the M0-1 section is complete, and the
M0-3/4/5 sections are stubbed with the partial input that survey already produced (no
`terminal/*` traffic under `terminal: false`; copilot supplying real argv on the permission
request; `usage_update` shapes, including `cost` on opencode alone).
**M0-3 and M0-4 filled 2026-08-21; M0-5 filled 2026-08-22. No sections remain — M0-7 is
unblocked**, and its assembly is now editorial: the note carries M0-1, M0-3, M0-4 and M0-5
in full, and the "incidental" usage paragraph under M0-1 is superseded by §M0-5 rather than
deleted, so the correction stays visible.
**Done 2026-08-23**, and it was not purely editorial. Assembly exposed that the note had no
cross-harness view — the plan's own M0 exit criterion (`PROJECT-PLAN.md`) asks its questions
per harness, and the answers were spread across four sections — so the note now opens with a
**roll-up table** (an index; the sections stay authoritative) plus a registry-evidence table
for M1a-4, and closes with what it does not cover. Two corrections beyond the plan:
copilot's column spanned **two builds** (M0-1 on 1.0.78, everything else on 1.0.80), which
M0-4's "pin the version next to every row" forbids, so this story **re-verified M0-1's
copilot checks on 1.0.80** (`spike/m0-7-reverify`) — finding three changed behaviours, one
of which falsified a safety sentence M0-6 had shipped the same day. And the mode ids the
M0-1 table abbreviates as `#agent`/`#plan`/`#autopilot` are **not the ids** — the full
canonical URL is, and the bare fragment returns `-32602`, which would have gone straight
into M1a-4's registry as a broken value.

**M0-8 · The `_meta.terminal_output` capability · S · needs M0-3 · DONE (resolved, not probed)**
**Added 2026-08-23, closed as docs reconciliation 2026-08-23** — `docs/archive/PRIOR-ART-AGENTPOOL.md`
§8c found a second output channel that M0-3 could not have seen by varying only the
*method*, not the *capability*. AgentPool documents claude-agent-acp checking
`clientCapabilities._meta["terminal_output"] === true` at `initialize`. With it, a Bash
tool call was claimed to become a three-notification lifecycle carrying an **exit code**.
**Already measured — not a probe.** M0-3's own second commit, `87cbfe3` on
`spike/m0-3-terminal`, advertised `_meta.terminal_output: true`, and the result is recorded
at `docs/FINDINGS.md`: claude-agent-acp's Bash `tool_call` gains a `terminal_id`
and a `{type:"terminal"}` content block for a terminal that was **never created**, with
still zero `terminal/*` calls and **no command output crossing the wire**, and **no exit
code**. It is a rendering convention for a client that already draws the terminal, not the
visibility M0-3 called unobtainable. `argvChannel` therefore gains no fourth value, and
M1a-4 is not gated by this.
**Decision (2026-08-23): park, no further action.** The capability axis is settled for the
MVP; no backlog entry is scheduled. The record lives in §M0-3 (`FINDINGS.md`), which
already holds the finding, so no new §M0-8 is added to the findings note.

**M0-9 · `session/load` into a new harness process · S · needs M0-1**
**Added 2026-09-26.** M6-7b needs it. Every `loadSession: true` we hold
is a handshake claim (§M0-1). Nobody has loaded a session into a **new** harness process,
and pi-acp has no `loadSession` row at all (§pi-acp). For each installed harness: run a
turn that edits a file, stop the process, start a new one, `session/load` the session, and
ask about the earlier turn. Do it twice: once after a **clean stop** (cancel, then stop)
and once after a **kill during a turn**. The second case says what a `killed` participant
can reload: all of its memory, memory that is behind the files, or nothing.
*Done when* `docs/FINDINGS.md` §M0-9 records, per harness, whether the load works after
each of the two stops, and what the harness remembers after the kill.

---

## M1a — Toolchain and protocol core

Ends with: today's behaviour, in TypeScript, typed, both safety layers intact, and
`npm run selftest` still green.

**M1a-1 · Toolchain · S**
Node 24 in `engines`. `tsconfig.json` with `strict`, `erasableSyntaxOnly`, `noEmit`.
`typescript` as the only devDependency. `npm run check` → `tsc --noEmit`; `npm run test` →
`node --test`.
**Decided 2026-08-30 (ratified on #9): add `allowImportingTsExtensions` to the tsconfig
list.** Node type stripping requires imports to carry `.ts` extensions, and `tsc` only
accepts those under `noEmit` with this flag — without it the first ported file fails
`npm run check`. Scoped in the issue's comment (2026-08-23).
**Gap** — the plan states there is no unit-test framework and that it does not add one.
That rule predates the plan's own Node 24 decision. `node:test` and `node:assert` are
**built into the runtime**: using them adds no dependency, no devDependency and no build
step, so the zero-runtime-dependency survival trait the brief names is untouched. M1
introduces exactly the code end-to-end runs verify badly — mode precedence and ceiling
resolution, `<task-result>` extraction strictness, DAG toposort, merge overlap detection,
the watchdog's consecutive-repeat counter. Each is a pure function with a truth table, and
driving one through a subprocess handshake to check a boundary condition is slow and covers
little. **Decided 2026-08-23 (ratified, #62 B1): `node:test` for pure functions in `core/` and
`protocol/`; `mock-agent` and `hostile-agent` keep owning end-to-end and adversarial
coverage.** It is
why several stories below have a truth-table criterion rather than an end-to-end one.
**Amended 2026-08-31 (M1a-3, issue #11): subprocess-driven `node:test` is in scope where
the behaviour under test *is* the wire.** Some properties are statements about what does or
does not reach the subprocess, and a pure function cannot express them — M1a-3's own
ratified criteria require exactly that ("a second `prompt()` … throws **without a byte
reaching the subprocess**"), which is provable only by counting what a real harness
received. The pure-function rule stands everywhere else, and the boundaries are unchanged:
`mock-agent` still owns end-to-end runs (`npm run selftest`), and `hostile-agent` (M1b-6)
still owns adversarial coverage — M1a-3's `#guardPath` cases are the containment baseline it
builds on, not a replacement for it. The original justification does not hold for this
class: `protocol/tests/agent.test.ts` runs in about six seconds (measured 2026-08-31, most of it
deliberate waits proving deadlines fire), and every case is mutation-proven
(the mutant is recorded in the commit that added it) rather than merely green.
*Done when* both scripts pass on an empty test set and no build step exists. Note that Node 22.18+ and 24 already strip types, so this is a smaller lift than the
plan's Node 24 framing implies — the bump is for LTS, not for the language feature.
**DONE 2026-08-30** — `engines` `>=24`; `tsconfig.json` with `strict`, `erasableSyntaxOnly`,
`noEmit`, `allowImportingTsExtensions`; `typescript` the only devDependency; `npm run check`
and `npm run test` both green on the empty set; no build step. Two things the story did not
anticipate. **`tsc` cannot pass an empty input set** — `include` matching nothing is TS18003,
`files: []` is TS18002 — so `check` guards on file discovery and runs `tsc --noEmit` only when
a `.ts` file exists, printing the skip instead of failing; the mirror of `node --test`'s
empty-set pass. Verified with a throwaway smoke test: `node --test` discovers `core/tests/*.test.ts`
under `type: module`, and with files present `check` runs tsc and fails when it should.
**npm `latest` now resolves to TypeScript 7.0.2, the native (tsgo) compiler** — the flags
behave as ratified, the lockfile is new to the repo. **Open decision flagged on #9:** TS7
ships no Node globals, so the first real test file fails `check` until `@types/node` is
added — the "typescript as the only devDependency" rule never anticipated the checker
needing the runtime's types. M1a-2's `node:test` criteria trip on it; decide before that
story starts.
**Amended 2026-08-31 (#68): Biome format + lint lands on this toolchain.** `biome` devDep
(pinned via lockfile), `biome.json` (2-space, `recommended` preset), `fmt` → `biome check
--write .` and `fmt:check` → `biome check .`, an AGENTS.md rule, and CI running
`fmt:check` + `check` + `test` on push/PR. `tsc` stays the type checker, markdownlint stays
for `.md`, pi-lens stays the deeper session layer.
**Amended 2026-08-31 (M1a-3, issue #11): CI gained two steps and the repo a fourth
devDependency.** The push/PR job now runs `fmt:check` + `check` + `test` + `selftest` +
`knip`, with `timeout-minutes: 15` and `node --test --test-timeout=30000` so a subprocess
that goes silent fails the job instead of hanging it. `selftest` is there because
`npm test` alone never loads `protocol/agent.ts`, leaving the `.mjs` → `.ts` type-stripping
edge the whole client depends on with no automated cover. `knip` runs because it is the
tool pi-lens's knip lane merely reports, and that lane was observed serving stale findings
(see AGENTS.md, *Disproving a finding*) — the authoritative verdict belongs somewhere
reproducible. `knip` is pinned as a devDependency rather than fetched with `npx -y`, so an
upstream release cannot redden CI with no change here; the devDependency list is now
`typescript`, `@types/node`, `biome`, `knip`.

**M1a-2 · `protocol/types.ts` · M · needs M1a-1**
Hand-written definitions for every message we touch. The `session/update` discriminated
union is the point of the exercise: `update.sessionUpdate` was a bare string
compared in two places (`acp.mjs`, `render.mjs`) with nothing keeping them in sync.
**Decided 2026-08-23 (#62 B4): the types keep `_meta`, in both directions.**
`_meta?: Record<string, unknown>` on the **base** of the message types — inbound
notifications and responses, outbound requests alike — not on the variants that happen to
need it today. This answers the retro's B4. Three reasons it is decided here rather than
deferred. It is *preservation, not addition*: `protocol/agent.ts` already hands the whole update
object to `onEvent`, so `_meta` reaches consumers today and only `render.mjs` ignores it —
this port is where we would start losing it. The fleet's **only** exhaustion warning lives
there (`_meta["_claude/rateLimit"]`, `FINDINGS.md` §M0-5), M0-3 found harnesses gating
behaviour on `_meta` extensions we do not advertise, and M0-3's `87cbfe3` already recorded
the third (`terminal_output`). And
the cost of deferring is **not** a refactor — adding the field later is one line — it is
that every run recorded in the meantime has no `_meta` in its event log. Code is
recoverable; unrecorded data is not. Outbound is included so M1b-4 finds the door open when
it wants `_meta.claudeCode.options.systemPrompt.append`
(`docs/archive/PRIOR-ART-AGENTPOOL.md`, §8d).
*Done when* adding a variant to the union makes `tsc` fail at every unhandled `switch`, and
a message carrying `_meta` round-trips through the types with it intact — dropping it fails
a `node:test`, rather than passing silently.
**Proposed, not decided** — `locations[]` on `tool_call` belongs in the union too
(`docs/archive/PRIOR-ART-AGENTPOOL.md`, item 5). M0 never recorded whether any harness populates
it, so type it and let a probe decide whether `render` ever shows it.
**Decided 2026-08-30 (issue #10 review loop): the types stay a hand-written subset;
full-schema coverage is deferred, and the decision fires at M1a-5.**
`@agentclientprotocol/sdk` v1.4.0 (github.com/agentclientprotocol/typescript-sdk) ships
schema-generated types (`types.gen.d.ts`, ~6,150 lines), zod-backed runtime
deserialization and JSON-RPC framing — it is what `claude-agent-acp` is built on, and its
bundled `schema.json` was already M0's cross-check source. Within the subset we type,
everything is verified field-for-field against the schema as of the #10 review loop; the
remaining deviations are deliberate and recorded on the issue (`toolCall?` optional where
the schema requires it, `AvailableCommand.input` flattened, `usage` wire-measured and
absent from the schema). The strict union also **rejects the official modeling** on one
point: the schema's `SessionUpdate` is an extensible union with a custom catch-all, and we
keep no catch-all so `assertNever` exhaustiveness keeps working. Accepted risk, priced:
a harness on a newer schema sending an unlisted variant or enum value falls to `default:`
and is silently dropped — the same class as M0-1's dropped-variant finding. Criteria when
M1a-5 starts: (1) one small untyped surface (`session/set_mode`) argues for
hand-extension; three or more (elicitation, `terminal/*`, v2) for SDK-types-only or
codegen; (2) wholesale adoption costs the zero-runtime-dependency trait (zod peer dep);
(3) adopting the official types surrenders the `assertNever` pattern. Re-checkpoint at
M2-2 (event log) if M1a-5 hand-extends.
**Landed 2026-08-31 (#10).** The union is hand-written, `_meta` sits on the base of the
message types in both directions, and `assertNever` makes an unhandled variant a `tsc`
error. `locations[]` is typed on `tool_call` and `tool_call_update`
(`protocol/types.ts:201`, `:218`) but nothing reads it — the probe that would decide
whether `render` shows it never ran, and the type costs nothing while it waits.
**The types-coverage decision fired at M1a-5 and the answer was hand-extend.**
`session/set_mode` was the only surface M1 needed outside this file, which is criterion (1)
as written — one small addition, not three. It is typed at `protocol/types.ts:582`, the SDK
was not adopted, the zero-runtime-dependency trait is intact, and `assertNever` still works.
Per the rule above, this hand-extension re-opens the checkpoint at **M2-2**, the event log
(written as M2-1 before the stories were renumbered; corrected at M2-1's pickup, #31).
**Checkpoint closed at M2-2 (2026-09-14, #32): keep the hand-written types.** All three
criteria say keep: the event log adds no ACP surface (its three new variants are
`_client_` events), the SDK would add `zod`, and the log needs `assertNever` most. The log
does not depend on the types either — `protocol/agent.ts` forwards every `session/update`
as it arrived, unlisted variants included. The next checkpoint is a story that adds three
or more untyped protocol surfaces.

**M1a-3 · Port `acp.mjs` → `protocol/agent.ts` · M · needs M1a-2**
Essentially intact. Both invariants preserved verbatim: the `toolCallId → {title, kind,
rawInput}` map (`protocol/agent.ts`) and `#guardPath` (`protocol/agent.ts`, historical;
now `guardPathOnDisk` in `protocol/path-guard.ts`). The single `onEvent`
callback becomes typed (`EventSink`, over an envelope wrapping the `AgentEvent` union)
rather than an
emitter — **amended 2026-08-31**: a multi-listener emitter has no consumer, and
the event bus proper is M1a-6's `core/events.ts`. Applies the registry's env
mutation (M1a-4).
**Gap** — `AcpAgent.request()` never times out, and `#failAll` fires only on process close.
A harness that spawns, accepts the pipe and never answers `initialize` hangs the task
forever. The watchdog's TTL rung covers *running* tasks, so it structurally cannot see a
task stuck before it started — and under a daemon there is no `^C` to fall back on.
**Decided 2026-08-23 (ratified, #62 B1): a per-request timeout on the handshake and
session-management methods, default 30s, explicitly not on `session/prompt`**, which is
legitimately long-running and is what the watchdog is for. M0-1 measured the slowest
handshake step at 3.0 s (copilot's `session/new`), so 30 s is an order of magnitude above
the worst observed. Extend it to `session/load` if that lands — same class of call.
**Decided 2026-08-31 (measured), the timeout's sibling** — the timeout catches a harness
that is *alive but silent*; nothing caught one that **dies mid-handshake**. `#failAll`
(`protocol/agent.ts`) reported a bare exit code, and the harness's own explanation went to a
stderr we discarded unless `--verbose`. AgentPool races every handshake RPC
against `process.wait()` and raises with the captured stderr
(`utils/subprocess_utils.py:126`, used at `acp_agent.py:278`). **We now retain stderr
unconditionally and attach all of it to the rejection.**

**The measurement moved this decision twice, and is why it is no longer a ring buffer.**
Run against all three harnesses on 2026-08-31 (raw captures on issue #11):

1. **The premise was wrong.** All three complete `initialize` with an *empty home
   directory* — credentials are not checked during the handshake, they are checked at turn
   time. "Dies mid-handshake because it is not authenticated" is not a reachable failure.
   The reproducible killers are a bad argv (copilot: exit 1, 3 lines) and a poisoned node
   environment (claude: exit 1, 22 lines) — the latter being the same class of problem as
   M0-2's `CLAUDE_PARENT_ENV` scrub. opencode survives both, being a native binary.
2. **`~20` and *tail* were both guesses, and tail was the wrong end.** claude's actionable
   line (`Error: Cannot find module …`) sits **17 lines from the end** of node's
   MODULE_NOT_FOUND banner; opencode answers a bad flag with an 18-line usage dump and *no
   error sentence at all*. A tail-10 window would have captured stack frames and
   `Node.js v24.20.0`. Nothing in the implementation prefers the tail.
3. **Bounding buys nothing today.** Through a complete turn, every harness in the
   registry's configuration emits **zero** stderr bytes. Only `opencode acp --print-logs
   --log-level DEBUG`, which we never pass, produces volume — 45 lines in 7.2 s, about
   11 MB per agent per four hours. So retention is unbounded for now and trimming it is on
   the backlog rather than in this story.

Note M0-2 retired the papercut that originally motivated this (the `-32603` does not
reproduce on 0.49.0), so the case rests on this gap alone, and on CI, where nobody is
watching a terminal.
*Done when* `npm run selftest` passes unchanged; a mock that accepts the pipe and never
answers `initialize` fails the task in ~30s instead of hanging; a mock that exits during
`initialize` fails with its own stderr in the message rather than an exit code; and
`node:test` covers `#guardPath` — in-root, escaping `../`, absolute-outside, symlink, and
the read/write asymmetry under `allowReadOutsideRoot`.
**On `#guardPath`'s tests, given R2** — M0-1 measured zero `fs/*` traffic, so the guard
binds nothing in production and the retro asks whether testing it is misplaced effort. Keep
them: the mock drives them for free, and the cost is minutes. What that same finding does
settle is that **no pluggable backend goes underneath it** — `docs/archive/PRIOR-ART-AGENTPOOL.md`
item 7 considered one and reversed itself, because an abstraction under dead code is R2
exactly.

**Decided 2026-08-23 (#62 B3): keep the whole `session/prompt` response, not just
`stopReason`.** **Landed.** The client returned `res.stopReason` and discarded the rest — including
`PromptResponse.usage`, which M0-5 found is the **only per-task token count present on all
three harnesses**. Returning the whole response is one line, and a count nobody recorded is
not recoverable afterwards; this is the same argument as `_meta` in M1a-2. **Capture only —
M1 renders no token figure from it.** It is `UNSTABLE` in schema 0.28.1, absent from the
published docs, and **cumulative on copilot where it is per-turn on the other two**, so
M1a-4 records the semantics per harness (`usage: "per-turn" | "cumulative" | "absent"`) and
M1b-4 renders only what the registry vouches for.

**Decided 2026-08-23 (#62 R4): emit a cancel-intent event where the cancel is sent.**
M1b-2's status keys on the triple (`stopReason`, did we cancel, did the watchdog fire)
because copilot answers `end_turn` for a turn it cancelled — so the supervisor's own record
is the authoritative term. `cancel()` emits `_client_cancel_requested` on the bus at the
moment it sends `session/cancel`, using the existing `_client_` convention
(`render.mjs`). Without it, M1b-2 retrofits an event into an already-typed bus.

**Decided 2026-08-23 (#62 R5): a second prompt is made impossible, not discouraged.**
`AcpAgent` carries an in-flight flag; `prompt()` **throws** when a turn is running rather
than sending. M0-4 measured why: all three harnesses accept a second `session/prompt`, kill
the running turn and answer `end_turn`; on opencode and copilot the text lands in the
running turn's context and reads as prompt injection; copilot aborts unconditionally even
when idle (`github/copilot-cli#4555`). AgentPool has no such guard, so there is no prior art
to copy. **The API half is part of this decision:** M2 exposes no endpoint that messages a
running task.
**Scope, measured 2026-09-15 (`docs/FINDINGS.md` §Multi-turn).** The guard refuses a
prompt *during* a live turn, and only then. A second prompt sent after `end_turn`
completed on the same session on opencode, claude-agent-acp, copilot and pi-acp, with the
first turn's context intact. The API half reads the same way: no endpoint messages a
*running* task. Copilot's #4555 still aborts background work on any prompt, so the retry
above stays struck.
*Done when* (in addition to the criteria below) a second `prompt()` during a live turn
throws without a byte reaching the subprocess, covered by `node:test`.
**Landed 2026-09-02 (#11).** All five behaviours are in and each has a subprocess-driven
test in `protocol/tests/agent.test.ts`: the 30s deadline on the handshake and session-management
calls but never on `session/prompt`, unbounded stderr attached to a mid-handshake death,
the in-flight guard, the whole `PromptResponse`, and `_client_cancel_requested`.
**One `#guardPath` case did not pass, deliberately.** A symlink pointing out of the root was
followed: `path.resolve` is string arithmetic and never touches the filesystem, so
`link.txt` looked in-root. The test recorded what the guard did rather than what it
should do, and M1b-6 closed it on 2026-09-08 — `realpath` on both root and target before
the prefix check, and the assertion is now `refused`. The other four cases — in-root,
escaping `../`, absolute-outside, and the read/write asymmetry under
`allowReadOutsideRoot` — passed all along.

**M1a-4 · `protocol/registry.ts` · M · needs M1a-3, M0-7**
**Re-sized S → M, 2026-08-23.** The decision was ratified unchanged; the estimate was not.
This entry now carries `env`, `defaultMode`, `maxMode`, `shell`, `asksPermission`,
`argvChannel`, `modeMap`, `measuredOn` and `usage` — eight fields across six revisions, and
Split the launch spec from the measured labels
if it grows again.
Today's `AGENTS` map plus `defaultMode`, `maxMode` and the containment label
(`shell: "terminal" | "internal" | "unknown"`, from M0-3). Mode ordering is the total order
`safe < ask < auto`.
**Gap** — `AcpAgent` passes `process.env` wholesale to every subprocess, and M0-2 needs
`env -u CLAUDECODE` baked into a registry entry that has nowhere to put it. This sharpens
under the daemon: M2-8 introduces a shared secret, and a daemon holding that token in its
environment would hand it to every harness it spawns. **Decided 2026-08-23 (ratified, #62 B1): add `env?: { unset?: string[]; set?: Record<string,string> }` to registry entries**; M2-8 also
strips `KAPELLE_*` unconditionally.
**Revised by M0-1** — the labels are measured, and one field turns out to be too few. All
three targets are `shell: "internal"`, but they differ on something `shell` cannot express:
whether the harness asks permission at all. opencode never does. **Add a second field,
`asksPermission: boolean`** (opencode `false`, the other two `true`), because the warning
text differs in kind: against opencode the policy has *no* jurisdiction rather than reduced
reach.
**Revised again by M0-3** — record per-harness `_meta` capability flags too: harnesses gate
behaviour on extensions we do not advertise (`terminal_output` for claude-agent-acp,
`terminal-auth` for opencode), and a probe that tests only standard fields under-reports.
And `shell` alone cannot express what we measured, so add
**`argvChannel: "terminal" | "notification" | "permission" | "none"`** beside it. `shell`
says where the command runs, `argvChannel` says whether the text reaches us and by which
route; the two are independent. Measured: opencode `internal`/`none`, claude-agent-acp
`internal`/`notification` (**late**, on `tool_call_update`), copilot
`internal`/`notification` (also on the permission request). `unknown` reads as
`internal`/`none`. **And add a third, `modeMap: { safe, ask, auto }`** — all three harnesses accept
`session/set_mode`, negotiating `plan` is what actually stops opencode writing, and the mode
vocabularies do not align (copilot uses spec URLs, claude-agent-acp vendor ids, opencode
`build`/`plan` discoverable only via `configOptions`). Note opencode advertises no `modes`
yet honours `session/set_mode`, so mode discovery must read both fields. Env list confirmed as `CLAUDECODE`, `CLAUDE_CODE_SSE_PORT`, `CLAUDE_CODE_ENTRYPOINT`
for claude-agent-acp. No harness M0-1 surveyed needs `unknown`; `omp`, `pi` and
`gemini` are uninstalled here and keep it. (`claude-code` was too; M0-2 removed the entry.)
**Decided 2026-08-23 (#62 B2 and B5), two additions from the AgentPool review.** First,
**`measuredOn: { version, date }` beside the labels**, compared at startup and **warning
only — never failing a run**. This is the retro's B2: every field here is a claim
about a *build*, and M0-7 watched three of them change in three days. AgentPool has no
equivalent — but it does resolve harnesses through the ACP registry with a **pinned**
distribution (`registry/model.py:126`, `registry/prepare.py:38`), and pinning is what would
turn a staleness *warning* into a property, since we would run the build we measured. The
auto-resolving half of that idea is explicitly **not** proposed — a launcher that silently
fetches "latest" from a CDN is the opposite of what a measured registry needs; it sits in the
backlog. Second, **name the `_meta` capability flags** the entries carry: AgentPool
catalogues `terminal_output` and `terminal-auth` on `ClientCapabilities`, with per-harness
consumers (`docs/archive/PRIOR-ART-AGENTPOOL.md`, §8c–8d). Carry the provenance caveat with them —
those are their citations into source we have not read, and `87cbfe3` already put the
`terminal_output` one on the wire (see §M0-3).
**Check first whether `measuredOn` is nearly free:** `initialize` returns `agentInfo` and
`protocol/agent.ts` already stores it. If all three harnesses populate `agentInfo.version`, the
staleness check is a string comparison at handshake and needs no probe; if not, it needs a
`--version` call per harness. M0-1 captured `initialize` in full, so the answer is in the
spike logs — read them before designing the field.
**B5, decided the same day: `omp`, `pi` and `gemini` stay, and the absence of `measuredOn`
is what marks them unverified.** One mechanism, no second flag to drift out of sync. Their
*command lines* are real knowledge (`gemini --acp`, the `pi-acp` package); only the
containment labels are guesses, and dropping the entries would discard the first to disown
the second. `run` prints one line — "no measured labels for this harness" — when the
selected entry has no `measuredOn`, and the `unknown` → `internal`/`none` rule below keeps
the claim conservative.
**Amended 2026-09-09: `pi` now has a measured half** (pi-acp 0.0.33 / pi v0.85.1). The
B5 mechanism is unchanged — `omp` and `gemini` still stay unverified by absence — but pi's
measurement added a new shape: a measured entry can omit `modeMap` when the harness's ACP
modes are not safety/behaviour modes (pi exposes thinking-effort levels). `modeMap` is now
optional in `MeasuredLabels`; `safe` skips negotiation when it is absent.
**Also carries the `usage` field decided in M1a-3 (#62 B3)**: `"per-turn" | "cumulative" |
"absent"`, measured — copilot is cumulative, opencode and claude-agent-acp are per-turn.
*Done when* `unknown` behaves as `internal` for warning purposes, so a harness M0-1 could
not verify produces the **conservative** claim rather than the optimistic one — and an
`asksPermission: false` harness warns even in `auto`, where the containment warning would
otherwise be silent but the silent-autonomy risk is highest.
**Done 2026-09-02 (#12).** Three notes for whoever reads this next.
**The entry is split in two**, per the re-size note above: `launch` (`command`, `args`,
`env?`) is a recipe we choose; `measured` is a lab report about one build. The split is what
makes B5 free rather than a rule to remember — an unverified harness simply has no
`measured`, so it cannot be filled with plausible-looking `unknown`s, and every consumer is
forced by the type to handle its absence. A `--cmd` spec has no measured half either, and
warns as unverified for the same reason.
**The `measuredOn` "check first" could not be run.** It sends the reader to M0-1's captured
`initialize` for `agentInfo.version`; those captures are not in the repo (the `spike/m0-*`
branches kept only their probes) and `docs/FINDINGS.md` records the handshake without
`agentInfo`. So the literal comes from the version rows in that note, and the check compares
against `agentInfo.version` when the harness sends one and stays silent when it does not —
warning only, never failing a run, as B2 decided.
**M2-8's `KAPELLE_*` strip collides with M0-2's identity return**, and secrecy wins:
`resolveEnv` returns `base` by identity only when the entry declares no `env` **and** no such
variable is set. Both properties are asserted in `protocol/tests/registry.test.ts`.
`terminal-auth` was deliberately **not** recorded. It is not one flag but two directions —
opencode gates on it as a *client* capability we would have to advertise (untested, and we
advertise `terminal: false`), while copilot *sends* it on its auth method with a real
`copilot login` command. The second arrives fresh at every handshake, so recording it would
only let it go stale. It belongs to M2-8 / M4-3, where a daemon with no TTY needs it.
**The startup notice ships here, not in M1a-7.** `run.mjs` prints `warningsFor`'s lines to
stderr after the handshake — unconditionally, `--quiet` included. M1a-7's remaining work is
the shape, not the decision to surface — and per M1a-5's ratified decision (2026-09-02) the
containment line stays `--quiet`-blind there too; only the unverified-harness and
version-staleness lines may be quieted.

**M1a-5 · `core/policy.ts` · S · needs M1a-3**
**Decision trigger (2026-08-30, #10): this story is where the types-coverage decision
fires** — `safe`'s negotiate half needs `session/set_mode`, the first surface outside
M1a-2's types. Hand-extend if `set_mode` is the only addition M1 needs; otherwise apply
the criteria recorded under M1a-2 (2026-08-30).
Small in lines, load-bearing. The signature changes from `async () => boolean` to a form an
external asynchronous decider can answer, so M2-3's `ask` works with no TTY.
`READ_ONLY_KINDS`, `safePolicy` and `autoPolicy` semantics are unchanged (`core/policy.ts`).
**Gap (raised 2026-09-02, Copilot review of PR #72) — `pickOption`'s zero-match tail
fails open.** When the policy denies but the harness's option list carries no reject kind,
the tail `options[0]?.optionId` returns whatever sits first, which can be an
`allow_once`/`allow_always` id, turning a denial into approval on the wire. The behaviour is
verbatim from `acp.mjs` — the M1a-3 port preserved it — so it is not introduced there, but
unlike `#guardPath` this code is live: claude and copilot both send
`session/request_permission` (M0-1).
**Decided 2026-09-02 (measured, raw captures on issue #13): return `cancelled` when no
option matches, and `selected` only when one does.** The option lists below are on old
builds; `docs/FINDINGS.md` §M12-4 owns them now (2026-11-25). Measured against
claude-agent-acp 0.49.0, copilot 1.0.80 and opencode 1.18.18, one `edit` request each plus
one `execute` request from copilot:

1. **The tail does not fire today.** Both asking harnesses sent exactly three options and
   always included `reject_once`. opencode sent none at all — zero permission requests, and
   it wrote the file over our denial, as M0-1 found.
2. **Its worst case is worse than "allow".** claude orders the list `allow_always`,
   `allow_once`, `reject_once`, so a zero-match denial would select *Always Allow all
   Write* — a persisted grant, not a single approval. copilot orders it `allow_once`,
   `allow_always`, `reject_once`. Nothing in the protocol makes reject-presence or ordering
   a guarantee, so the tail is one harness build away from live.
3. **`cancelled` is accepted by both.** Answering `{outcome:"cancelled"}` produced no file,
   no protocol error, and a clean `end_turn` on claude and copilot alike. Note the spec
   frames `cancelled` as the *turn-cancelled* response
   (`agentclientprotocol.com/protocol/tool-calls`), so this reuses it for a case the spec
   does not name; the measurement is what justifies it, and a matching reject option is
   still preferred whenever one exists.
4. **`stopReason` stayed `end_turn` in every arm** — deny, cancel and allow alike. It
   carries no signal about refusal, which is M1b-2's premise measured a second time.
**Gap** — `AcpAgent` takes `allowReadOutsideRoot` (`protocol/agent.ts`), which disables the
read half of the path guard, and the plan's entire safety discussion never mentions it: not
in the schema, not in the precedence chain, not under the harness ceiling. What lives
outside a workspace root is exactly `~/.aws/credentials`, `~/.ssh`, and the parent repo's
`.env`. **Decided 2026-08-23 (ratified, #62 B1): name it in the schema, resolve it through the same
`task > run > harness > default` chain, default `false`, and have `safe` force it `false`
regardless of what was asked for** — `safe` claiming read-only while reading an SSH key is
precisely the overclaim M0-6 exists to stop. (Worth knowing it binds nothing in production
today for the same reason `#guardPath` doesn't — no harness calls `fs/*` — and is correct
the day one does.)
**Decided 2026-08-23 (#62 R1): the mode keeps the name `safe`; the notice carries the
honesty.** R1's objection stands on the evidence — after negotiation and filtering, `safe`
is defence in depth with no enforcement guarantee: against opencode the filter never fires
because it never asks, and the one refusal we measured arrived as agent prose. Renaming it
(`restricted` was the candidate) was considered and **rejected in favour of familiarity**.
That choice has a consequence this story owns: **the containment notice is now the only
thing carrying the caveat, so it must be non-suppressible** — no `--quiet` suppression, no
"seen it once" memory (re-affirmed 2026-09-02 on #13, and now recorded in M1a-4 and M1a-7 so
the port cannot quietly drop it) — and the docs' per-harness wording from M0-6 is load-bearing rather
than explanatory. If the notice ever becomes optional, R1 is back.
**Revised by M0-1 — `safe` gains a second half: negotiate, then filter.** Setting the
harness's nearest restrictive mode via `session/set_mode` at session start is what gives
`safe` any effect at all on a harness that never asks (measured: opencode wrote the file
without negotiation, declined with it). Filtering by kind stays exactly as specified and
runs on whatever still arrives. Mode ids come from M1a-4's `modeMap`. Defence in depth, not
a sandbox — the refusal we measured was agent prose, so enforcement is not verifiable from
our side.
Two further measured facts bear directly on `READ_ONLY_KINDS`. First,
copilot shells out to *explore*, so `ls`/`find` arrive as `execute` kind and `safe` refuses
them, killing any task that has to look around — while a read of an already-known path goes
through a native `read` tool that `safe` allows. Safe mode does not make copilot cautious;
it cripples it, and the failure presents as a clean `end_turn` with no output.
**Re-verified 2026-08-23 and build-specific** — on 1.0.78 copilot shelled `cat` for reads
too and `safe` refused those as well (`FINDINGS.md` §M0-1, "What re-verification
changed"), which is the strongest available argument that `argvChannel` and the kind
mapping must be *measured per build*, not assumed. Second, opencode
asks nothing, so no policy value changes its behaviour at all. Keep `READ_ONLY_KINDS` as
it is — kind is the only thing the protocol gives us — and let M1a-4's `defaultMode` carry
the per-harness adjustment, but say plainly in the docs that mode is advisory against a
harness that never asks.
*Done when* a `node:test` truth table covers precedence `task > run > harness > default`, the
`maxMode` ceiling raising a **validation error naming both values** rather than downgrading
silently, and `safe` overriding a requested `allowReadOutsideRoot: true`.
**Landed 2026-09-02.** Three deviations worth knowing. (1) `autoPolicy` is *not* exported —
`policyFor(mode)` is the only map from a mode to a decider, and a second copy of that map in
each entry point is what the move was meant to remove. (2) `AcpAgent`'s default policy is
deny-all, not `safePolicy`: `core/` imports `protocol/` and never the reverse, and a client
with no decider attached should be the contained one. (3) No `--allow-read-outside-root`
flag — the run layer resolves it, but the surface that sets it is M1b-1's run file, and a
CLI flag now would be a second place to keep in step. Verified end to end: opencode 1.18.18
wrote the file under `safe` before this story and declines after it, still as agent prose.

**M1a-6 · `core/events.ts` · S · needs M1a-2**
Typed bus carrying agent events plus supervisor events (task started, worktree created,
permission pending, stall warning, task finished, containment warning). The `_client_`
prefix convention is retained for client-originated events (`render.mjs`).
**Decided 2026-08-23 (#62 B4): the bus carries the wire object, not a rendered form** — `_meta`
included, per M1a-2. Consumers render *from* it; nothing renders *into* it. Two things
depend on this that are cheap now and awkward later: M2's persisted event log can only
replay what it recorded, and `session/load` — which all three harnesses turn out to support
(`loadSession: true`, two adding `resume` and `fork`) — needs a faithful record to replay
*from*. When replay lands, it also needs its own collection buffer rather than pushing into
the live queue; AgentPool's `is_loading` / `finish_load` split
(`agents/acp_agent/session_state.py:58`, `:91`) is the shape.
*Done when* every consumer — CLI render, and later persistence and SSE — subscribes, and
nothing reads agent state directly. This is the invariant that makes M4 purely additive.
**Landed 2026-09-03 (#14).** At the time both entry points subscribed and neither read agent
state: `run.ts` attached `render`, and `fanout.mjs` attached its own buffering listener
(`fanout.mjs` was retired in M1b-8). **Not
`node:events`** — `EventEmitter.emit` propagates a listener's throw and skips the listeners
behind it, so one broken renderer would take the run down; a `Set` and a `try` is less code
than wrapping every handler.
**None of the six supervisor variants landed, because five have no producer.** Task started,
worktree created, permission pending, stall warning and task finished are sent by files that
do not exist yet (M1b-2, M1b-3, M1c-1); each story widens the union when it lands its own
producer.
**Amendment 2026-09-06 (#19): the union is widened once, by the first consumer — not by
each producer.** M1b-2 landed its two producers without adding a variant, and M1b-3 landed
`worktree created` the same way, so "each story widens the union" had already stopped being
true twice. Widening it costs a supervisor/agent discriminated union plus every listener
that destructures `update` — five call sites at the time (two in `run.ts`, one in
`fanout.mjs`, two in `core/run.ts`; `fanout.mjs` is gone since M1b-8) — and buys nothing
while no consumer subscribes.
Landing one of the three would not have stopped that backlog accumulating, only shortened
it by one. The first real consumer (`core/notify.ts` M1c-4, M2's persisted log, M4's SSE
stream) pays the cost once for all three. The sixth, the containment warning, deliberately stays on stderr: routing it
through the bus would put it behind a sink `--quiet` can switch off, and #13 says that line
is never silenced.
**Renamed 2026-09-06 (M1b-2 review): `subscribe` → `addListener`.** Not a correction —
`bus.subscribe(fn)` is RxJS's shape and reads fine on its own. It reads *backwards* in a
sentence: `taskBus.subscribe(runBus.emit)` sounds like the task bus subscribing to the run
bus, when the run bus is the one being added as a listener. `addListener` also matches this
file's own `BusListener` type, which `subscribe` did not. Done now because the cost only
grows: five production call sites today, and M2's persisted log, M4's SSE stream and
`core/notify.ts` each add one. Mechanical — 14 sites, no behaviour change.
**Landed 2026-09-14 (M2-2, #32):** the persisted log widened the union with three
`_client_` variants — task started, worktree created, task finished — emitted by
`core/run.ts`. They joined the existing `_client_` events in `AgentEvent`, so no listener's
destructuring changed. Permission pending had already landed with M1c-4.

**M1a-7 · Port `render.mjs` and `run.mjs` · S · needs M1a-6**
`run.ts` keeps driving in-process, TTY `ask` intact.
**Proposed (2026-08-23): give `mock-agent` a `--emit <variant,…>` flag** so every branch of
the renderer has an offline driver. This is what makes M1a-2's discriminated union provable
at runtime as well as at compile time, and M0-1 named the gap precisely: `plan` is emitted
by **no** harness, while `available_commands_update` (all three) and `config_option_update`
(copilot) arrive and are dropped. Three render paths, one flag. AgentPool ships the same
idea as a web panel that fires any notification type at a client under test
(`src/acp/agent/implementations/debug_server/`); we need the capability, not the panel.
*Done when* `npm run selftest` runs `run.ts` and passes — the plan's verification section
requires it stay green across the port, and it currently invokes `run.mjs` — and the
notice M1a-4 already prints at startup (multi-line, `--quiet`-blind) is refined to a
one-line notice when starting `safe`/`ask` against a `shell: "internal"` harness.
**Decided 2026-09-02 (#13): that containment line is never silenced.** #62 R1 kept the name
`safe` and paid for it by making the notice the only carrier of the caveat, so `--quiet` must
not suppress it — no flag, no "seen it once" memory. `--quiet` may drop the other two lines
`warningsFor` can emit (unverified harness, stale `measuredOn` version). If the containment
line ever becomes optional, R1 is back and the mode needs renaming.
**Landed 2026-09-03.** The split above needed a mechanism: `warningsFor` returned an
untagged `string[]`, so the printing side saw three indistinguishable lines and could only
choose all or none. It now returns `{kind, text}` with `kind` one of `containment` /
`unverified` / `version`, and `run.ts` drops everything but `containment` under `--quiet`.
Keeping the rule inside `warningsFor` rather than splitting it into two functions is what
keeps "which line is silenceable" in one place. Verified both directions end to end:
`--cmd "node mock-agent.mjs" --mode auto --quiet` prints nothing, opencode 1.18.18 under
`--mode safe --quiet` still prints its never-asks line.
**Follow-up, 2026-09-04 — thinking is streamed, not one prefixed line per chunk.**
Found by hand against opencode, which is the only way it could have been found: the
renderer gave every `agent_thought_chunk` its own `[agent] thinking:` line and trimmed each
chunk, and a real harness sends one thought as a dozen small chunks. The result was a stack
of prefixes each cut mid-sentence, with the joining spaces deleted. `mock-agent.mjs` sends a
thought as a single chunk, so `npm run selftest` showed nothing wrong — the same blind spot
`--emit` was proposed for, arriving from the other direction.
Thinking now streams like prose, dim, with the prefix printed **once per run of thinking**
rather than once per chunk; the prefix is kept, since it is what separates thinking from
what the agent is actually saying. The renderer tracks which of the two streams is open so
either can close the other's line.
**This is the first `tests/render.test.ts`.** Every other branch of the renderer is eyeballed
through `selftest`, which is exactly why this shipped, so the state machine gets a real
check: many chunks produce one prefix, switching between thinking and speaking closes the
open line, and a `line()` event never lands mid-sentence. Mutation-proven — restoring the
one-line-per-chunk form fails three of the four.

**`--emit` did not land; the coverage it was for did.** The proposal's premise was checked
against the code and is partly stale: `plan` *is* driven offline (`mock-agent.mjs` emits it),
and `available_commands_update` / `config_option_update` have no branch in `render.ts` at
all, so driving them would assert only silence. The branches genuinely undriven were three
others — `agent_thought_chunk`, `tool_call_update` with `status: "failed"`, and the `diff`
content the `±` line is drawn from. All three are now in `mock-agent.mjs`'s ordinary script:
a thought chunk, an unconditional failing `t4`, and a `diff` on the write's completion when
the write actually happened. `npm run selftest` alone reaches every branch of `render.ts`
except the refusal colours, which `--mode safe` reaches. **A flag was not needed** — the
fixture had room, and M1b-5 rewrites this file anyway. The `--emit` proposal is therefore
closed as answered, not deferred.

**M1a-8 · `core/ids.ts` · XS · needs M1a-1**
**Gap** — `kapelle merge <runId>` operates on branches, retention promises "the branch
always survives", and worktrees live at `.kapelle/wt/<runId>/<taskId>` — yet the plan
gives no format for `runId`, no charset constraint for `taskId`, and **no branch naming
convention at all**, so merge has no defined way to find the branches belonging to a run.
Three things depend on it: filesystem path safety, git ref legality, and branch discovery.
**Decided 2026-08-23 (ratified with amendment, #62 B1):** `runId` =
`YYYYMMDD-HHMMSS-<4 char base36>` (sorts chronologically, readable in a path, collision-safe
within a second); `taskId` validator-enforced **`^[a-z0-9][a-z0-9_-]{0,63}$`**; branch =
`kapelle/<runId>/<taskId>`. Merge discovers branches by reading the run's own persisted
record, **never** by reconstructing names.
**Amendment — `.` removed from the task-id charset.** The original `[a-z0-9._-]` admitted
ids that are illegal as git refs, which the *done when* below explicitly requires to survive
`git check-ref-format`: `plan..impl` (refs may not contain `..`), `impl.` (may not end in a
dot) and `build.lock` (no component may end in `.lock`) all passed the validator and would
have failed at branch creation — after the worktree existed. Dropping the dot closes all
three with one character and keeps ids readable; underscore remains available.
*Done when* an illegal task id is a validation error rather than a silently sanitised one —
the id in the run file is the id everywhere — and branch names round-trip through
`git check-ref-format`.
**Landed 2026-09-04 (#16).** `newRunId`, `assertTaskId` and `branchName` in `core/ids.ts`,
with the amended charset. An illegal id throws and is never sanitised, and minted branch
names are fed to real `git check-ref-format` in the test rather than to a regex that agrees
with the validator by construction (`core/tests/ids.test.ts:69`). The three ids the dropped dot
was removed for — `plan..impl`, `impl.`, `build.lock` — are cases in that suite.

---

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
same reason `docs/STORIES.md` already records `--mode ask` as untestable in CI. Measured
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
(`docs/STORIES.md`, the `Decided 2026-08-31` block under M1a-3), which covers a harness that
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

---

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
`CLAUDE.md`, `PROJECT-PLAN.md:47` and M4-1 above now say so. **`md4x` is dropped on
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
holding paths the result never claimed — has no check, and M1b-4 above enumerates four
warnings without ever ruling it out. A three-harness run cannot see this: the other three
touch only what they were asked to.
The version-drift warning fired for opencode and copilot and stayed silent for claude,
which is the one build whose `measuredOn` still matches. The ceiling rejection was observed
end-to-end by lowering opencode's `maxMode` to `safe` behind a PATH shim that records an
exec: the run printed `task "a": mode "auto" exceeds the ceiling for "opencode": maxMode is
"safe".` and the shim was never touched. Every shipped entry is `maxMode: "auto"`
(`protocol/registry.ts:103`), so the committed cover for it stays the injected-entry test
at `core/tests/runfile.test.ts:127`.

---

## M2 — Daemon

**M2-1 · Daemon skeleton · M · needs M1c-6**
`node:http`, no framework. `POST /runs`, `GET /runs`, `GET /runs/:id`, `DELETE /runs/:id`
(cancel). Objects only over the wire; the daemon never imports a path (M1b-1).
*Done when* `core/` still runs headless under `node --test` with no server booted. The
`core/` split guards against orchestration logic living in HTTP handlers: if `POST /runs` is
where worktree creation and stage sequencing happen, the scheduler becomes untestable
without booting a server and the CLI drifts into a second implementation.
**Amended at pickup 2026-09-11 (#31).** The *done when* above checks nothing — `core/`
already ran headless — so the issue's criteria replace it: `node:http` stays out of `core/`
and `protocol/`, and `daemon.ts` calls no `resolvePolicy`, `AcpAgent` or `acquire`.
**One daemon for all of the operator's repositories.** `POST /repos` adds one, checked once
by `stateDirRoot` (`core/worktree.ts`); the tracked/unignored 409 is gone with #129;
`POST /runs {cwd, run}` refuses a folder outside every added repository with a 403. One
port, one token, one dashboard; run state lives in each repository's own workspace under
`stateDirFor(root)`, and the repository list is in memory until M2-6. **M2-8's token ships here**, because every account
on the machine reaches `127.0.0.1` and a run file is a command line. It lives with the port
and pid in `$XDG_RUNTIME_DIR/kapelle/daemon.json` — a `0700` directory, a `0600` file,
outside every repository — and is published only once the port is open. That file is also
the **single-instance lock**: a second daemon finds a live pid and exits without touching
it, and a dead pid's file is replaced. **The sandboxing trigger fires with this story, and
sandboxing stays deferred** (see the backlog). **`ask` is refused with a 400 naming M2-3**:
with no decider `runRun` gives an `ask` task `safePolicy`, but `negotiateSafeMode` skips a
task that still says `ask` and `safe`'s `allowReadOutsideRoot` rule never runs, so on a
harness that never asks there is no containment at all. **The worktree preflight answers
before the 202**, as a 409; `openWorktrees` is read-only until `acquire`, and `runRun`
repeats it. `DELETE` is asynchronous — 202 with `cancelRequested`, the verdict on `GET` —
because `core/run.ts` already stops a harness 2 s after the abort.

**Amended (room model):** the daemon also serves `/rooms` (M6); the one-dashboard line now means one client surface, the TUI. Rooms are another execution surface behind the same loopback + token and the same sandboxing trigger.

**M2-2 · Event log and SSE replay · M · needs M2-1**
`GET /runs/:id/events`, SSE with replay-from-cursor, so a client attaching late still sees
history.
**Gap** — replay needs an ordered, durable, addressable event log, and the plan's only
persistence bullet describes "JSON per run, written on state transitions", which is a
different thing. No cursor semantics, no bound, and no statement of what happens to
per-token `agent_message_chunk` events, of which a single task produces thousands.
**Decision:** append-only `.kapelle/runs/<id>/events.jsonl`; monotonic per-run `seq` as
the cursor; `Last-Event-ID` honoured; in-memory ring (last ~1000) for hot replay and the
file for cold; **message chunks coalesced into the log per message rather than logged per
token** — live subscribers get the stream, the log gets the message, otherwise the log is
95% token fragments and replay is unusable. Settle this at M2 planning, not during M2-2:
the story's *size* depends on it.
*Done when* `curl -N` attached mid-run receives the history and then the live tail,
contiguously.
**Amended 2026-09-14 (pickup, #32): the Decision above is replaced.** (1) **The log is
raw**: every bus event, one line each as `{seq, agent, update}`, with `_meta`; chunks are
not coalesced, because joined text cannot be split again and a reader can join it. M0-4's
443 events per opencode turn makes a task tens of kilobytes, so (2) **no compression**;
M2-5's retention bounds the disk. (3) **The file is the only replay source**: each SSE
connection tails `events.jsonl` from its own offset, so history and live tail are one loop
and there is no ring-to-file hand-off. One open write stream; a caught-up reader takes the
line from the writer's in-process notification instead of the disk; no reader passes the
committed offset; memory is one byte offset per line. (4) The three supervisor variants
M1a-6 left for this consumer land here: `_client_task_started`, `_client_worktree_created`,
`_client_task_finished`. The log is `core/eventlog.ts`, subscribed by `core/run.ts`, so
`--file` runs write one too.

**Amended (room model):** room logs are `{seq, roomId, participantId, update}` (S10) and add `_client_user_message` / `_client_turn_ended`; the run log shape is unchanged.

**M2-3 · Permission over API · M · needs M2-1, M1a-5**
Pending decision list, `GET /permissions`, `POST /permissions/:id`, configurable timeout
(default ~120s) → **deny**, so an unattended run never wedges.
**Gap** — from M2 onward `ask` has two possible deciders (a TTY and the API), and from M4
three. The plan never says what happens when two clients answer the same pending decision.
**Decision: first writer wins; a second answer to a settled decision is a defined error, not
a silent overwrite.**
*Done when* a run submitted in `ask` mode with **no client attached** denies at timeout and
completes rather than hanging.
**Amended 2026-09-11 (M2-1, #31):** until this story lands the daemon refuses any task
resolving to `ask` with a 400 naming M2-3 (`refuseAsk`, `daemon.ts`). Lifting that refusal
is part of this story.
**Amended at pickup 2026-09-16 (#33): daemon only.** The CLI keeps its one-asker rule; M2-9's
`attach` is the next place a person answers, so it lifts that. The queue is
`core/permissions.ts`, handed to `runRun` as `RunOptions.askPolicy`. The answer is
`{"allow": boolean}`, not an option id, so `pickOption` stays the only place that picks. The
timeout is daemon-wide (M2-7's amendment): `--permission-timeout`, default 120 s. The queue
emits `_client_permission_queued` with the id, so M2-9 can answer from the stream. A second
answer is 409; cancelling a run denies what it has open.

**Amended (room model):** `PendingDecision` gains `roomId`, `participantId` and `turn` (S12); rooms reuse the same queue, first-writer-wins and timeout deny.

**M2-4 · Daemon lifecycle · S · needs M2-1**
Pidfile, single-instance guard, live-child registry, kill-all on shutdown, SIGTERM.
*Done when* a daemon crash leaves no harness subprocess alive holding write access.
**Amended 2026-09-11 (M2-1, #31):** the pidfile and single-instance guard landed with M2-1 —
`$XDG_RUNTIME_DIR/kapelle/daemon.json` holds the pid, a live one refuses a second daemon and
a dead one is replaced. What stays here: a strict lock for two daemons starting in the same
instant (it was marked `ponytail:` in `daemon.ts`; this story replaced it), the live-child
registry, kill-all, SIGTERM, and the `kapelle daemon start` and `kapelle daemon add <path>`
verbs.
**Amended at pickup 2026-09-15 (#34): stdin first, no process group.** Measured on all four
harnesses (`docs/FINDINGS.md` §M2-4): each runs its shell commands in a session of its
own, so a group kill never reaches them, and SIGTERM or SIGKILL left opencode's (and under
SIGKILL copilot's) running command alive. Closing stdin left nothing on all four, which is
also what a crash delivers. `AcpAgent.stop()` therefore closes stdin, waits, and SIGKILLs
only a survivor; `kapelle daemon start` runs in the foreground; live pids go to
`children.json` beside `daemon.json` for M2-5.
**A task now ends only once its harness has exited** (decided 2026-09-15, PR #109 review):
`runTask` awaits `stop()`, so the worktree is committed only after nothing can still write to
it. The cost is on purpose: `durationMs` includes the shutdown and the pool slot stays busy
for it — under 1 s measured, up to `stopGraceMs` + 250 ms for a harness that ignores end of file.

**Amended (room model):** `children.json` entries gain `kind`, `ownerId` and `unitId` (S14); the sweep reads the legacy `{runId, taskId}` shape as a run, and room harnesses register the same way.

**M2-5 · Crash-recovery sweep · M · needs M2-4, M1b-3**
The fuller version of "run `git worktree prune`". On boot: mark tasks left in `running` as
`errored`, kill or reap any registered child PIDs that survived, reconcile
`git worktree list` against persisted run records, and reap only those worktrees whose run
is terminal **and** past the retention window (default 7 days).
*Done when* `kill -9` then restart marks the task errored, reaps no worktree still within
retention, and leaves no harness subprocess alive.
**Amended 2026-09-11 (M2-1, #31):** one daemon serves every added repository, so the sweep
reconciles each of them — which needs the repository list M2-6 persists.
**Amended 2026-09-14 (M2-2, #32):** a task with `_client_task_started` and no
`_client_task_finished` in `events.jsonl` was cut off, which the sweep can read. The log is
uncompressed, so retention is its only disk bound; reaping a run removes its log with it.
**Amended 2026-09-16 (M2-6, #36):** the two inputs now exist — `repos.json` names every
repository to sweep, and each `run.json` carries run-level `startedAt`/`endedAt` (with the
task statuses) for the retention window. **The record left saying `running` is this story's
subject**: M2-6's boot scan deliberately restores terminal runs only, so a crashed one is
invisible to the API until the sweep marks it, rather than being listed as live with
nothing running it.
**Amended at pickup 2026-09-16 (#35).** Five decisions, in `core/sweep.ts`. (1) **`errored`
reads `failed`** — `TaskStatus` (`core/run.ts:72`) has no such rung; a task caught
`running` becomes `failed`, tasks still `queued` stay `queued`, and the record is rewritten
with `endedAt` = recovery time, which is what makes M2-6's boot scan restore it. (2)
**Retention is 30 days**, `DEFAULT_RETENTION_MS` in `core/sweep.ts` (the plan's 7 was
raised by the developer at implementation time); the constant stays until M2-7 carries the
knob. Reaping takes the whole footprint — worktree, branches, and the run directory
including `events.jsonl` and the stderr logs — and runs worktree-first: a checkout that
cannot be removed keeps its record for the next sweep. (3) **A worktree with no readable
record** loses a clean checkout but keeps its branch; a dirty one is kept and named in a
boot notice, and an unreadable record counts as absent. (4) **Surviving pids are
identity-checked**: `children.json` carries the `ps` start time recorded at spawn, and only
a still-matching pid is signalled (SIGTERM, then SIGKILL). (5) **Boot-only, in `core/`**,
awaited after the instance claim and before `restoreRuns`/`listen`; a per-repository
failure is a notice, never a refused boot.

**Amended by review 2026-09-17 (#35).** Six of the sweep's answers were wrong on the edge
that produced the debris in the first place. (1) **An orphan on a detached HEAD is kept**,
clean tree or not: `release` refuses the same shape for the same measured reason (#85), and
`kill -9` is exactly when an agent is most likely to have been interrupted after a
`git checkout <sha>`, where removing the checkout takes the reflog and the commits with it.
So decision (3) above now reads: clean **and still on a branch** loses the checkout, and
dirty **or detached** is kept and named. (2) **A pid that cannot be identified is named in
a notice** before `children.json` is deleted — it is still not signalled, because killing
blind is the worse failure, but the file was the last record of it and the skip was silent.
(3) **`processIdentity` is asynchronous**: `daemon.ts` records it from the
`_client_harness_spawned` listener, and a synchronous `ps` there blocked the event loop —
every run's SSE writes and permission answers — on each harness spawn; the field is filled
in once `ps` answers, since only the next boot reads it. (4) **The record temp file carries
the writer's pid** in both `core/sweep.ts` and `core/run.ts`: a `cli.ts --file` run in an
added repository writes the same `run.json`, and one shared `run.json.tmp` is how two
processes tear an atomic write. (5) **`git worktree list` failing is not an empty list** —
it now returns `null` and the repository's reap and orphan passes are skipped until the
next boot, rather than deleting checkouts behind git's back. (6) **Retention falls back to
`startedAt`** when a terminal record has no readable `endedAt`, which was otherwise
immortal — never past the window, and never an orphan either. Plus two smaller ones:
`markCrashed` isolates a failed record write, so one unwritable `run.json` no longer takes
its whole repository's sweep down on this and every later boot, and `daemon.ts` installs a
claim-file handler for the span of the sweep, which runs before the real signal handlers
exist. Retention is **30 days** in `docs/PROJECT-PLAN.md` too, which still said 7.

**Amended (room model):** the sweep also reconciles room participants' harnesses and room worktrees from the same registry.

**M2-6 · Persistence · S · needs M2-1**
JSON per run under `.kapelle/runs/<id>/`, written on state transitions. For completed-run
history, not live recovery.
**Revised by M0-1 — the stated reason was wrong.** "ACP has no resume" holds for the base
protocol but not for any harness we target: all three advertise
`agentCapabilities.loadSession: true`, and opencode and claude-agent-acp also advertise
`sessionCapabilities.resume` and `.fork`. History-only is therefore a scope choice, not a
protocol limit. **Persist the harness `sessionId` on the run record here** — it costs one
field, and without it the backlog's `session/load` item cannot be picked up later without a
migration. Actual reattachment stays out of scope and stays capability-gated. Single-process and single-writer, which is why this is JSON and not the SQLite
ensemble needs for concurrent plugin writers — and zero runtime dependencies stays with it.
**Amended 2026-09-11 (M2-1, #31):** persist the list of added repositories too. The daemon
keeps it in memory, so a restart forgets every `POST /repos`. It belongs to the daemon, not to
a repository, so it lives in a user-level location rather than in any one `.kapelle/`.
**Amended 2026-09-14 (M2-2, #32):** replay after a restart comes from M2-2's file. The
daemon keeps only a `seq → offset` index per run, so this story rebuilds it by reading
`events.jsonl` once; no second replay path. The run JSON stays separate from the log.
**Amended at pickup 2026-09-16 (#36).** Two decisions and one correction.
**(1) The repository list lives in a state directory, not the runtime one** —
`$XDG_STATE_HOME/kapelle/repos.json`, or `~/.local/state/kapelle` where that is unset.
`runtimeDir()` resolves to `/run/user/<uid>` on Linux, a tmpfs cleared at logout, so a list
kept beside `daemon.json` would survive a daemon restart and not a reboot; a list that is
sometimes there is worse than one that never was.
**(2) The daemon reads records back on boot**, so `GET /runs`, `GET /runs/:id` and
`GET /runs/:id/events` all answer for runs from before the restart — M2-2's amendment
already promised the SSE half, and M2-9's `kapelle attach <run-id>` needs the lookup. The
scan follows the repository list rather than a second index, and M2-5 reuses it. **Terminal
runs only**, per that story's amendment above.
**(3) "Rebuild the index by reading `events.jsonl` once" understated the change.** The
`seq → offset` index is `starts[]` inside a log `createEventLog` opens with `flags: "w"`,
which truncates. Replay needs a **read-only** open, `openEventLog` (`core/eventlog.ts`), and
it drops a trailing partial line the way the writer's "committed, not appended" rule does.
The record itself is now written at every task transition — `queued`, `running`, then the
verdict — atomically (temp file plus `rename`), and for **every** run with a log directory,
including the shared-cwd fallback that has no branches: `core/merge.ts` already refuses a
task with no branch by name, which beats "no run record. Run it first."
`sessionId` rides the task entry, set once `session/new` answers — the success
path, a cancel before the prompt, and a throw out of the harness.

**Amended 2026-10-27 (#321):** the index is now a dense `ends` `Float64Array`,
persisted as a versioned `events.idx` beside the JSONL. `openEventLog` still never changes
the JSONL, but it creates or refreshes that sidecar. A valid sidecar avoids the full scan;
a missing, stale, torn, accidentally corrupt or copied one is rebuilt or reconciled from
the JSONL. Live writes append full 256-entry chunks, and close flushes the partial tail.

**Amended (room model):** rooms persist under `stateDirFor(root)/rooms/<roomId>/` with `room.json`, participant records and the room event log; restore is no longer read-only — a restored room comes back `paused` and a participant revives on its next message with a fresh session (S3(b), R42) — and the participant record carries `sessionId` (S4). `session/load` reattachment (S3(c), Half B) stays capability-gated and deferred.

**M2-7 · Config · S · needs M2-1**
`.kapelle/config.json`, `KAPELLE_*` env override, layered env > project. Home for the
knobs that do not belong in a run file: watchdog thresholds, TTL, retention window, port,
permission timeout, `maxConcurrency` default.
**Gap** — the plan introduces the file but says nothing about validating it. A
silently-ignored `stallIdleMs` typo is a watchdog that never fires.
*Done when* unknown keys and type mismatches are rejected loudly at load.
**Amended 2026-09-11 (M2-1, #31):** one daemon serves every repository, so the daemon-wide
knobs — port, permission timeout — cannot come from one repository's `.kapelle/config.json`.
They need a user-level file or `KAPELLE_*`; per-run knobs keep the project layer.
**Amended 2026-09-14 (M2-2, #32):** no replay buffer size to configure — M2-2 has no ring.
**Amended at pickup 2026-09-17 (#37).** Three decisions. (1) **Unknown `KAPELLE_*` env
names warn and are ignored**, not refused: the prefix is also `SECRET_PREFIX`
(`protocol/registry.ts:96`), stripped from every harness, so an unknown name may be a
secret rather than a typo; a known name with a bad value still refuses the load. (2)
**Precedence is run file > env > project config > built-in**; for the daemon-wide knobs a
CLI flag sits above env, which sits above the user-level file. (3) **Retention is per
repository** in `.kapelle/config.json` (env above it), read by each repository's sweep
pass, rather than one daemon-wide number. Both files are strict — an unknown key or a
wrong type is refused naming file and key — and a bad project config refuses that
repository's run and skips its sweep, never the daemon's boot. Implemented in
`core/config.ts`.

**Amended (room model):** room knobs live here too: per-participant queue bound, room retention, idle eviction (off in v1).

**M2-8 · Auth · S · needs M2-1**
Localhost-only bind plus a shared-secret token file. Not optional: anything that can
`POST /runs` with `mode: auto` executes commands as the user, and once M4 can dispatch runs
*every* write endpoint is an execution surface, not just `POST /runs`. `EventSource` cannot
set custom headers, so the token must also be acceptable as a query parameter on the SSE
endpoint or exchangeable for a cookie by a login POST — decided here so M4 is not blocked;
the localhost-only bind is unchanged. Strips `KAPELLE_*` from child environments before
spawn (M1a-4).
**Amended 2026-09-11 (M2-1, #31): the token moved to M2-1.** `daemon.ts` writes a fresh
32-byte token to `$XDG_RUNTIME_DIR/kapelle/daemon.json` at each start and refuses any
request without it. What stays here is the browser half — the query parameter or cookie
exchange, and a `Host` check against DNS rebinding once a page the daemon serves holds the
token. The `KAPELLE_*` strip already landed with M1a-4.
**Amended at pickup 2026-09-17 (#38): this story is the `Host` check alone.** The browser
token moves to **M4-1**, and the cookie/`POST /login` half of the either-or is dropped
outright — when M4-1 builds it, it is `?token=` on the SSE route. A browser is the only
client that needs it: nothing serves `text/html` yet, and a **TUI is not the same case** —
it runs as the operator, reads `daemon.json` the way `kapelle daemon add` does
(`cli.ts:583-613`), and streams SSE with `fetch`, which can set headers. That is M2-9's
`attach`, not auth work. The `Host` check stays here because it guards the daemon now
rather than only once a page holds the token: `LOOPBACK_HOST` (`daemon/http.ts:38`) admits
`127.0.0.1`, `localhost`, `localhost.` and `[::1]`, with or without a port and in **any
case** — a hostname is case-insensitive (RFC 9110 §4.2.3) and `curl`, Python, Go and Java
all copy the caller's spelling into `Host`, so a case-sensitive match refuses a local
client with a security-shaped error. The regex takes `/i` and **not** `/u`, which would
fold `localhoſt` into a match. Anything else is `403` before the token is read. The
**port is deliberately not matched**: rebinding needs an attacker-chosen DNS name to gain
same-origin access. Direct cross-origin requests to a loopback URL still arrive with a
loopback `Host`, but without the bearer token they are refused; matching the port would
add no protection against those.

**The guard reads `authorityOf`, not `req.headers.host`,** because an HTTP/1.1 message
carries the authority in two places and the header is not always the one that counts.
An **absolute-form** target (`GET http://evil.example/repos`) is authoritative and `Host`
is ignored (RFC 9112 §3.2.2) — reading the header there added a repository through a
forged target, and refused a loopback target that carried a forged header. **Two `Host`
lines** are malformed (RFC 9110 §7.2) and Node keeps only the first, so a loopback line in
front of a forged one passed; `rawHeaders` is where both survive, and more than one is a
refusal. Neither shape is reachable from a browser — a page can emit neither — so this is
the allowlist being closed rather than a live rebinding path.

A request with **no** `Host` at all is refused by the same guard: on HTTP/1.1 because
`requireHostHeader: false` hands it here instead of letting Node answer `400`, and on
HTTP/1.0 — where that option has no say — because there is then no authority to match.
Master served the HTTP/1.0 shape; one rule ("a loopback authority, or `403`") is worth
more than the `nc` health probe it costs. All of it is asserted in `tests/daemon.test.ts`.

**Amended (room model):** the browser half is retired (A3); `?token=` and the cookie exchange return only with a browser client. The Host check and the bearer token stay.

**M2-9 · `--detach` and `attach` · M · needs M2-2, M2-3**
Submit a run file to the daemon, stream SSE, answer permissions interactively, print
results.
**Amendment 2026-09-06 — there is no second CLI. `runs.ts` is dropped.** The story read
"two front ends, one core: `run` drives in-process, `runs` talks to the daemon". Three
things are wrong with that, and none of them is the daemon.

1. **`runs` is not a word for what it does.** The `s` came from the HTTP path `POST /runs`,
   which is plumbing. Read as English it says "many runs", and the actual difference is
   *local versus detached* — a run file is N tasks on both sides.
2. **`run` and `runs` differ by one letter** for a difference that is not one letter big,
   and `core/run.ts` already collides with the front end's `run.ts` (M1c-5 owns the file
   names).
3. **A second CLI is a second place to keep the flags, the notice rules and the SIGINT
   grace in step.** That is the argument M1b-2 already used to put `--file` on `run.ts`
   rather than in a new file, and M1b-8 uses to retire `fanout.mjs`. It does not stop being
   true one milestone later. The CLI is already subcommand-shaped: M1c-3 adds
   `kapelle merge`, and M1c-5 adds the `bin` that makes subcommands the surface people
   type.

**Decision: one command, and a flag for the difference.**

```text
kapelle run tasks.json             # in-process; dies with the terminal
kapelle run tasks.json --detach    # hands it to the daemon, returns the run id
kapelle attach <run-id>            # stream a detached run, replay included
```

`attach` is its own verb rather than a flag on `run`, because reattaching starts no work —
it is a different job with a different argument, and M2-2's replay-from-cursor is the whole
of it. What is dropped is the *file and the name*, not the code: submitting over HTTP,
streaming SSE and answering permissions interactively are all still this story's
deliverable, reached through `--detach` and `attach` instead of a second binary.
*Done when* `kapelle run <file> --detach` returns a run id while the run continues
without the launching terminal, and `kapelle attach <run-id>` on a later terminal receives
the history and then the live tail.
**Amended 2026-09-11 (M2-1, #31):** `--detach` reads the port and token from
`$XDG_RUNTIME_DIR/kapelle/daemon.json` and sends `{cwd, run}`, with `cwd` the folder it was
started in; a repository not yet added answers 403.
**Amended 2026-09-14 (M2-2, #32):** the stream is raw — every bus event, text chunks
included, `id:` its `seq`, `Last-Event-ID` honoured — so `attach` can feed it to
`render.ts`. `render.ts` owns one stream at a time, so an N-task run needs the `--file`
path's shape: one task in full, or milestones for all; that choice is this story's. Task
boundaries arrive as `_client_task_started` / `_client_task_finished`.
**Amended at pickup 2026-09-18 (#39).** (1) **The run file is a verb's flag:** `kapelle run
--file <f> [--detach]`, and the bare `kapelle --file` is refused with a line naming the new
spelling, so every job is a verb like `merge`, `daemon` and `attach`. An unquoted prompt
starting with `run` now meets the verb. (2) **The in-process path keeps its one-asker rule**;
its notice names `--detach` plus `attach`. (3) **`attach` offers both shapes**: milestones for
all tasks by default, and `--task <id>` for that one task in full through `render.ts`, with
only its asks — the filter is client-side, since every event already names its task. Each
task card is built from the stream, because a run restored after a restart has no `report`. It asks one `_client_permission_queued` at a time, on a TTY only, and only while
`GET /permissions` still lists it; ^C leaves the run running. Found on the way: readline
swallowed ^C at a y/N prompt on a TTY and hung every `ask` path, so `makeAskPolicy`
re-raises it as a real SIGINT.

**Amended (room model):** `attach` is later refactored onto the shared `client/` module: M5-10a moved its HTTP calls there (#142), and M5-10b moves its parsing onto a run reducer; the room SSE shape is `{seq, roomId, participantId, update}`.

**M2-10 · List detached runs and their tasks · S · needs M2-9**
Added 2026-09-18 at M2-9's pickup (#39). A person who detached runs has no command that says
what is still going. `GET /runs` answers `{id, cwd, status}` only, and a live run's state in
`daemon.ts` carries no task list: the per-task state is in each repository's
`.kapelle/runs/<runId>/run.json`, written at every transition (M2-6). Add a verb — `kapelle
ps` is the working name — that lists runs and each task's id and status, reading
`daemon.json` through `daemonApi()` as `attach` does.
**Gap** — the daemon must report a live run's tasks: keep them in memory from the
`_client_task_*` events, or read the record back on `GET`. Decide at pickup.
*Done when* the verb lists every running run with each task's id and status, and a finished
run shows its verdict.
**Amended at pickup 2026-09-18 (#121): the gap is closed with a callback.** `core/run.ts`
hands `daemon.ts` the same task list it writes to `run.json`, through `RunOptions.onTasks`,
at every transition, and the first time before its first `await`, so a live run is never
listed without tasks. `GET /runs` carries `tasks: [{id, status}]` on each entry, so
`kapelle ps` makes one request. Rejected: reading `run.json` on each `GET` (a file read per
request), and rebuilding the list from `_client_task_*` events (a second copy of the status
rules, and no event exists for `queued`).

---

## M3 — Pipeline, DAG, terminals

**Runs only.** The dependency graph, worktree inheritance and handoff below are
run-file semantics. Rooms have no graph and no scheduler (M6); they never reuse these stories.
**Amended 2026-10-13 (#278): parked.** No story here is started, and each one is Deferred
on the board. Rooms need none of them.

**M3-1 · `core/scheduler.ts` · M · needs M1b-2**
Topological execution: parallel where no `needs`, sequential where there is. Lifts M1b-1's
rejection. Cycle detection is a validation error.
*Done when* `node:test` covers toposort, cycles, and the dependent-skipping rule from
M1b-2's `skipped` decision.
**Amended 2026-09-14 (M2-2, #32):** a skipped task never starts, so it emits
`_client_task_finished` with status `skipped`, as a task cancelled before it started already
does — otherwise the log and SSE viewers never learn it existed.

**M3-2 · Worktree inheritance · M · needs M3-1, M1b-3**
**Inherit if you are the only successor; fork from the predecessor's branch otherwise** —
two tasks that both `needs: [plan]` cannot share one checkout.
*Done when* a diamond DAG produces two forked worktrees and a linear chain produces one
inherited.

**M3-3 · Handoff · S · needs M3-2**
Predecessor's `TaskResult` injected into the successor's prompt; the successor also sees the
predecessor's changes on disk. An unreported predecessor is stated as unreported, never
presented as its own words (M1b-4).
**Gap** — nothing says in what order the result preamble, the injected summary and the
user's prose are assembled, with what separator, or whether run files can template
(`${needs.plan.summary}`). Decide it here, and note that the preamble's position relative to
user prose affects how reliably harnesses honour it.

**M3-4 · `merge --rebase` · S · needs M3-2, M1c-3**
Lands the task commits on the current branch with their stage boundaries and messages
intact — right for a pipeline, where one inherited worktree carries several stages' commits
on a single branch and flattening them discards which stage did what. Shares M1c-3's
preflight; the two modes differ only in what lands.

**M3-5 · Terminals · L · needs M0-3 · conditional — CUT by M0-3**
**M0-3 measured zero `terminal/*` calls from all three harnesses with `terminal: true`
advertised**, and confirmed why: opencode bundles the SDK's `createTerminal()` with no call
site, claude-agent-acp does not read `clientCapabilities.terminal` at all, copilot is
statically opaque and documents no terminal support. This story is now the documentation
alternative its own text names: an honest per-harness label, and `terminal: false` recorded
as a decision. Reopen only if a harness we add later actually calls `terminal/create`.
**Salvage:** under the vendor flag `_meta.terminal_output`, claude-agent-acp emits ACP
`type: "terminal"` tool-call content. If embedded-terminal *rendering* is ever wanted, that
is the path, and `render.mjs` drops that content type today.

`terminal/create | output | wait_for_exit | kill | release`, a Terminal class with a
ring-buffered output cap, and embedded-terminal rendering. **Only build for harnesses M0-3
showed actually call `terminal/create`.** If M0-3 shows they all ignore the capability, this
story becomes documentation per harness instead — an honest label beats a boundary with
holes in it.

**M3-6 · Command-level policy gating · M · ~~needs M3-5~~ · conditional — SURVIVES, rebased by M0-3**
The payoff: policy judges the actual argv rather than an agent-authored title string.
**M0-3 removes the dependency on M3-5.** We already hold real argv for claude-agent-acp and
copilot, from `rawInput` on `session/update` notifications rather than from `terminal/*`.
Two constraints M0-3 adds: claude-agent-acp's argv arrives **late**, on `tool_call_update`,
so the policy must not read at `tool_call` time; and opencode supplies no command text at
all, so it cannot be gated this way and needs the mode channel instead.

**M3-7 · M3 acceptance · S**
A three-stage pipeline (opencode plans `safe` → claude-agent-acp implements `auto` → copilot
reviews `safe`) in one inherited worktree, where stage B's prompt demonstrably contains
stage A's summary and stage C flags anything B got wrong.

---

## M4 — TUI

The first thing here that is not a CLI. `spike/chat-tui` proves the screen; these stories
move it onto the shared `client/` module and add the roster, permissions and the
multi-room surface. The browser dashboard stories are retired (A3, A7); `chat.ts` and
pi-tui are the direction.

**Closed 2026-10-15 (#278).** #278 chose to finish M4, not to move its tail, so it
closed when its last story landed: M4-13 (#249). Every story below is built, and the
`M4_done` milestone lists them. The exit in `docs/PROJECT-PLAN.md` *Verification* was
checked by hand on a room in #278. #198 moved to M7.

**M4-1 · pi-tui screen as the first shared-client consumer · M · needs M6-0, M5-10a**
`spike/chat-tui` is still one unlanded commit — M6-0 deliberately left it there (#144), so
this story rebases it onto master as its first step. The spike screen becomes a consumer
of `client/`: its `Daemon`, `api`, `follow`,
`RoomView` and `LogEvent` move into the module, and `chat.ts` keeps only the screen and
the commands. Ratify `@earendil-works/pi-tui` 0.85.1 under M1c-7's rule (presentation
only, worst failure cosmetic, pinned exactly), override the nested `marked` 18.0.5 pin
to 18.0.12, and record the optional `darwin-modifiers.node` helper: lazily
loaded, try/catch-guarded, Shift+Enter only on Apple Terminal, never on Linux.
*Done when* `chat.ts` imports `client/`, pi-tui and `core/runtime.ts` (for the
`daemon.json` path, M5-10a) and nothing else from the repository,
the import-boundary test says so, and the TTY test still leaves the transcript in
scrollback.
Decisions: S7, S8, S9, M6. (S8 settled as (a).)
**Built 2026-09-27 (#47).** The spike is rebased; its `daemon.ts` and `CLAUDE.md` hunks
were dropped, because master rewrote both. pi-tui 0.85.1 is ratified under M1c-7's rule
and pinned exactly. 0.87.1 was out, but the spike measured 0.85.1, and a bump is its own
change. It brings one transitive runtime package, `get-east-asian-width` 1.6.0 (MIT, no
dependencies). pi-tui pins `marked` 18.0.5 exactly, and `overrides` points it at ours
(`$marked`), so `npm ls marked` shows one copy. That is an override of a pin, not a
dedupe of a range: pi-tui's markdown runs on a `marked` its author did not test. It is
taken because the worst case is a badly drawn answer. Look here first when a pi-tui
render goes wrong. npm reads `overrides` only in the root project, so if kapelle were ever
installed as a dependency, pi-tui would get its own `marked` again. That is two copies,
and it still works. pi-tui ships two native helpers, both loaded lazily inside a
try/catch: `darwin-modifiers.node` (Shift+Enter in Apple Terminal only) and
`win32-console-mode.node` (Windows only). Linux loads neither. `chat.ts` now reads its
room with `followEvents`. It reconnects after a cut only while the daemon still
answers: a room does not survive a restart, so waiting for a new daemon would wait
forever.

**M4-2 · Room and roster sidebar, switching, unread badges · M · needs M4-1, M6-4, M6-10**
**Amended 2026-09-26:** the screen state comes from M6-10's room reducer; this story only
draws it. A room list from `GET /rooms`, a rooms → participants tree, switching between rooms and
participants without losing their streams, and unread/attention badges derived from
events (`_client_turn_ended`, permission queued, stall warning). This is the
"multiple chat rooms" requirement, one level richer because a room has a roster. **The
room opens on the timeline**, and the composer — not the row cursor — names the target
(R43): a leading `@name` resolves client-side to a participant id, and a message with no
mention goes to the orchestrator; the rules are `docs/CLIENT-API.md` § Addressing.
Opening a participant's thread pre-fills `@name` in an empty composer; the timeline
pre-fills nothing. The filtered streams and the nested `messages` route are M6-4's, which
is why this story needs M6-4. The resolver is its own module, `client/mention.ts`, never
an export on `client/contract.ts`, so `daemon.ts` never imports a message parser; piped
`chat.ts` uses the same module (S8). **Amended 2026-09-26:** M4-1 already widened the
`chat.ts` import rule to `client/`, so this story changes no rule; the test stays
transitive, and this module reaches nothing under `core/` or `protocol/` at runtime. The stall warning the badge reads is the one R38 creates: a
participant's watchdog warns, never cancels.
*Done when* the timeline is the landing view, switching rows changes the filtered thread
without losing a stream, a message starting `@name` reaches that participant, a message
with no mention reaches the orchestrator, opening a participant's thread pre-fills its
`@name`, and every refusal in § Addressing has a resolver test.
**Amended 2026-10-23 (R43, #333):** `/new` now adds its agent as a `developer`, so a
normal room has no orchestrator, and no copies wake an agent the message was not for
(M8-2). So a message with no mention goes to the orchestrator, or to the only
participant when there is no orchestrator; with two or more and no orchestrator it is
refused, as before. The rule is in the client only: the room-wide
`POST /rooms/:id/messages` still needs an orchestrator, and no kapelle client calls it.
Rooms made before keep their roles.
Decisions: R8, R19, R43, S11, R38. (S11 settled as (a) plus the additive `_client_room_closed`.)
**Decided at pickup 2026-09-30 (#48):** the sidebar lists every active room the daemon
holds, from all repositories; a filter for one repository comes later. A click,
`alt+↑↓` or `ctrl+p/n` picks a row, so `↑ ↓ Enter` stay with the composer and Tab stays
free for M4-4's completion. Two keys do one job: `alt+↑↓` is the easy one, and `ctrl+p/n`
works where a terminal sends no alt+arrow (macOS Terminal without "Option as Meta", some
tmux setups). A row's circle is `●` when something waits (unseen lines, a
question or a stall) and `○` when nothing does; the name is magenta for a question and
yellow for a stall. `«`/`»` and `ctrl+t` hide the sidebar, and it starts hidden below 70 (now 76, #332)
columns. **`kapelle chat` moves here from M6-9**, with S7a's name.
**Built 2026-09-30 (#48).** `client/mention.ts` resolves the target, and both screens
send through it: piped `chat.ts` no longer sends to the first participant. The screen
keeps one stream and one reducer per room, polls `GET /rooms` every 5 s for rooms made
elsewhere, and exits when every room it holds lost its stream (M4-5: with no room left,
it stays open, so the person can open one). What is on screen counts as
seen: the timeline marks its whole room, and a thread marks its participant. A
`@name` pre-fill the person did not touch follows the view, so it never names the
thread just left. In a thread, an empty composer always holds the thread's `@name`: after a
send, and after a delete by hand (R43, amended the same day).
**Amended 2026-10-28 (#355):** typed text stays only within its room. A room change keeps
it as that room's draft and puts back the next room's draft, or its pre-fill, so a message
can no longer reach a same-named agent, or the only agent, in another room. A dismissed
room loses its draft, and drafts live only while the screen runs.

**M4-3 · Answer per-participant permissions from the TUI · M · needs M4-2, M5-4, M6-5**
With a person at the keyboard, a participant can run `ask`: a queued permission names the
room, the participant and the turn, opens an overlay, the answer posts by id, and every
other observer sees the same decision through the answered event.
*Done when* answering in the TUI lets the turn proceed and a CLI observer on the same room
sees the same decision.
Decisions: R12, S2, S12, D1–D8. (S2 settled: per participant at add, default `auto`.)
**Decided at pickup 2026-10-01 (#49):** the box opens by itself when the composer holds
no typed text (an `@name` pre-fill counts as empty) and no pop-up is open; otherwise it
waits, and `ctrl+o` lists the open questions first. `deny` is selected first, so a stray
Enter says no, as a timeout does. One box at a time, oldest first, from any view. The
question carries `input`, the harness's `rawInput` as it sent it, capped, and the box
shows it as `key: value` lines. Control characters are removed before drawing. The piped
screen prints the question and how it closed: that is the CLI observer. The diff moves
to M4-6: a pop-up is no place for one.
**Built 2026-10-01 (#49).** `core/permissions.ts` cuts the input (`capInput`), and the
reducer removes control characters (`printable`, `client/room.ts`); the event and
`GET /permissions` carry `input` since 1.6. Four pty tests drive the box: one with a piped
observer on the same room, one for a thread's `@name` pre-fill and Esc, one for a question
closed elsewhere, and one whose fake daemon makes the `409` reply land, so the message
comes from `GET /permissions/:id`. **Review of #205:** Esc or `ctrl+o` on a question box
means away, so the next question waits too; only an answer, or a close from elsewhere,
opens the next. The box wraps the action and the input instead of cutting them.

**M4-4 · Notifications and transcript polish · S · needs M4-2**
Terminal bell and desktop notification for a participant waiting on a permission or
stalled, transcript search, and the block-splitting optimisation for the `Markdown`
component if the measured re-parse cost grows past the spike's ~5 ms at 53k chars. The
stall half needs R38; without it no room emits `_client_stall_warning` and there is
nothing to ring for. Mention autocomplete for the roster is the R43 polish this story
owns; M4-2 ships the resolver with plain text.
Decisions: R19, R43, R38. (F9 dropped by M5-6, #138.)
**Decided at pickup 2026-10-05 (#50):** the TUI owns the room's attention signal, and the
daemon does not ring. **No desktop pop-up**: it is too noisy. `core/notify.ts` stays as it
is, for `cli.ts` runs. In its place, a **banner** on top of the timeline: one row per
participant that waits off screen, magenta for a question and yellow for a stall, with who,
which room and why. A click opens the thread, and the question's box. The terminal bell
rings once when a participant starts to wait. **No plain search**: pi-tui already searches
the transcript (`ctrl+shift+f`). In its place, a **history list**: the person's own
messages in the view, in the side view, one row each, cut to its width. A click or Enter
scrolls the transcript there, and the row under the mouse lights up.
**Built 2026-10-05 (#50).** `chat/view.ts` says who waits (`waiting`), the banner's rows
(`banner`) and when the bell rings (`bell`); `chat/tui/banner.ts` draws the rows. A wait is
an open question, or a stall warning in the live turn: the reducer keeps the warning's
text on the turn, so `seen` hides it from the banner but not from the bell. The bell looks
after each chunk of lines, so a replay rings only for what is still open at its end.
`ctrl+r` opens the history list; the side view shows a list as well as a diff. `@` at the
start of the composer, or Tab after it, lists the room's names (`mentionsFor`,
`client/mention.ts`). The re-parse cost was 13 to 23 ms at 53k chars (§M4-4), past the
threshold, so an answer's finished blocks go into their own `Markdown` (`settled`).
**Amended 2026-10-09 (#242):** the banner sits under the timeline row, full width. On top
of the timeline it nested an `HStack` below another, and each frame then joined every
transcript line (§M4 · Chat layout).
**Amended 2026-10-26 (#362):** the list is no longer the person's own messages. It holds
every message someone meant to send in the view, the orchestrator's orders to its workers
included, and a row names both ends: `you → ana`, `po → ana`. A `reply` or a `copy` the
daemon wrote at the end of a turn carries a `kind` (M8-2), so neither is listed. `messages`
and `historyRow` in `chat/view.ts` are the rule, so M7-7's rail reads the same list.

**M4-5 · Room and roster commands in the TUI · M · needs M4-2, M6-3, M6-4, M6-5**
**Added 2026-09-26.** M6-2..M6-5 build the routes, and M4-2 only lists
and switches, so no story let a person drive a room from the screen. Today `chat.ts` has
only `new`, `attach`, `list` and `dismiss`, as shell verbs. This story adds, inside the
TUI: open a room (empty, or with an orchestrator) and dismiss it; add a participant
(harness, name, role, mode, and a `base` ref, so a reviewer can start from the developer's
branch — the field M6-3 adds), remove it, rename it and change its role; cancel a participant's current
turn; and change its mode. Each command calls one documented route. A refusal shows its
error code's message; the screen never guesses.
*Done when* every command above reaches its route against `mock-agent.mjs`, and each
refusal the route documents has a test that shows its message.
Decisions: R10, R12, R21, R35, R44, S5.
**Decided at pickup 2026-09-30 (#181):** each command has two ways in. `ctrl+o` opens a
menu in a box at the centre of the timeline, wide enough for a folder or a command (moved
there from the sidebar the same day); in a thread it lists that agent's commands at once.
A typed command
names its agent with a leading `@name`, as a message does, and is refused without one;
`/new` or `/add` alone opens its form in the same box. A refusal stays in the form; a success is one
status line. With no room, the screen stays open; it exits when the daemon is gone for
30 s (M6-7d). While a pop-up is open, the row keys do nothing: Esc first.
The menu has a `help` row.
**Built 2026-09-30 (#181).** `client/command.ts` parses the typed commands and calls
the routes; both screens and the pop-up forms go through it. `--base @name` sends that
participant's `branch`. The piped screen takes the same commands and has no forms.
`shutting_down` has no test of its own: every refusal goes through one path.
**Added 2026-10-01 (#181):** in the new-room form, Tab completes the folder (folders
only, `client/folder.ts`); the harness row lists the measured harnesses from a new
Experimental `GET /harnesses`, then `other…`; and a `/new` refused with `repo_not_added`
asks to add the folder, then opens the room. The piped screen prints
`kapelle daemon add <path>` instead.
**Added 2026-10-01 (#201):** while a pop-up is open the status line swaps its key hint
for `esc back · ctrl+o close`; the composer's hint returns when the box closes.

**M4-6 · Diff view in the TUI · L · needs M4-3, M4-12**
**Added 2026-10-01 (#49 pickup).** A question about an edit shows its diff in a view of
its own, never in the answer box. The box gets one line, `± <path> +a −d`, and a
`view diff` row. The view replaces the transcript, keeps the sidebar, scrolls, and
answers with `y` or `n`; Esc goes back to the box. The view reads `git diff` text, so
M6-11a and M6-11b hand it their own diff before a move or a land. Where a question's diff
comes from: the harness's `diff` content block, when the tool call has one before the
ask; else the daemon builds one from the new text (copilot's `rawInput.file_text`, or our
own `fs/write_text_file`) against the file on disk, after the path guard, with
`git diff --no-index`. A shell command has no diff. `_client_permission_queued` and
`GET /permissions` gain `diff`, capped, and control characters are removed before
drawing, as for M4-3's `input`.
*Done when* a mock-agent `ask` write shows its diff in the view and is answered from it,
a `file_text` ask gets a built diff, a path outside the checkout gets none, and the view
draws a diff text a caller passes in.
Decisions: R12, R45, R47. **Open at pickup:** the cap, and how a new or deleted file
shows.
**Amended 2026-10-02:** it also needs M4-12, so its diff holds only the new view and no
code that moved.
**Decided at pickup 2026-10-05 (#204), size now L:** the view is a **side pane** right of
the timeline, not in its place; below 120 columns it replaces the timeline, as first
written. It takes any `git diff` text, so M4-13 reuses it. **An agent's own changes, in
any mode:** `auto` asks nothing, so a question diff misses the common case. `/diff @name`,
or `view changes` in the agent's `ctrl+o` menu, opens them from a new
`GET /rooms/:id/agents/:agentId/diff?against=head|base`: uncommitted by default
(`git diff HEAD` and the untracked files, read without `git add`), and `b` switches to
the whole branch, from `baseSha`. It is a snapshot; `r` reloads. **Many files are one
scroll:** the title names the file (`2 of 20`), and `]` and `[` jump. A question's
`AcpAgent` names the edit after the path guard, and `core/` builds the diff only for a
queued question, so `auto` and `safe` pay nothing. **The cap:** 32 KB for a question,
which the daemon keeps; 512 KB for the route, which it does not. Both cut at a line end,
and `+a −d` is counted before the cut. **New and deleted files** show `(new)` and
`(deleted)`, from git's header. Several files make one box line:
`± cli.ts and 19 more files +120 −30`.
**Built 2026-10-05 (#204).** `core/diff.ts` builds both diffs; `client/diff.ts` reads
one for a screen; `chat/tui/pane.ts` is the pane. The piped screen prints `/diff` as text.
Four things the build found. pi-tui 0.85.1 gives the first of two `grow` entries about
two thirds of the space, so the pane gets a set width and the timeline the one `grow`.
Every size in that row is set, because an `auto` size makes pi-tui measure each line on
every frame: half a second for a 10,000-line diff, and about 10 ms per key after. pi-tui's
screen reads keys before the chat and took the page keys for the timeline, so the chat
turns its page keys off and routes them itself (#228). The pane's wheel stops at its ends
instead of scrolling the timeline. A diff that fits the pane cannot scroll, so `]` and `[`
remember the file they picked.
**Added 2026-10-05 (#204): a view, not a box.** The side view is a second view beside the
timeline, as the sidebar is: `ctrl+x` shows and hides it, and what it shows stays while it
is hidden. Before anything is put in it, it says how to fill it. It has the keys when shown,
and `ctrl+]` gives them to the composer and back, so a message goes out while the diff
stays in view; its single-letter keys (`y`, `n`, `b`, `r`) would otherwise type into both.
Esc gives the keys back without hiding it; for a question it also brings the box back.
`ctrl+o` opens the menu as everywhere. An answered question's diff stays, and its title
says how it closed. M4-13's terminal uses the same view and the same keys.

**M4-13 · A terminal in the side pane · L · needs M4-6**
**Added 2026-10-05 (#204 pickup).** The side pane M4-6 builds also holds a real
terminal: a shell in the agent's checkout, beside the timeline, where full-screen
programs such as `vim` and `less` work. M4-6's `ctrl+]` moves the keys between the
composer and the terminal. It needs a pseudo-terminal (a pty) and a screen emulator. The
likely pair is `node-pty` (native, starts the shell) and `@xterm/headless` (no dependencies); a pty
starts a process, which M1c-7's rule forbids today, so this story first amends that rule
and compares the options: `node-pty`, a prebuilt fork of it, or `script(1)`, which needs
no native code but cannot resize. Not ACP `terminal/*`: that stays off (§M0-3).
*Done when* a shell in the pane runs `vim` in the agent's checkout, resizes with the
screen, and its exit leaves the chat running.
Decisions: M1c-7 (amended here).
**Decided at pickup 2026-10-13 (#249).** The shell is the person's, not an agent's:
one per chat, which `/term` starts in the open room's `cwd` and shows again later. So
*done when* reads "in the room's `cwd`", not "in the agent's checkout", and a leading
`@name` changes nothing, as for the other room commands. It
lives until it exits or the chat ends, in the chat process, never in the daemon. **The
pty is `script(1)`.** `node-pty` 1.1.0 ships prebuilds for darwin and win32 only, so
Linux needs a compiler; its forks are beta-only (`@lydell/node-pty`) or download at
install (`@homebridge/…`); and each loads native code into the chat, where a crash
cannot be caught. `script` *can* resize, unlike what this story first said: measured
2026-10-13 on Linux, `stty -F /dev/pts/N rows 40 cols 100` from outside changes the
size and sends SIGWINCH. **The screen is `@xterm/headless` 6.0.0**, pure JS with no
dependency. **Keys:** the shell takes every key but `ctrl+]`, not "the same keys" as the
diff: vim needs Esc and `ctrl+o`, and bash `ctrl+r` and `ctrl+x`. M1c-7 is amended in
`AGENTS.md`.
**Built 2026-10-13 (#249).** `chat/tui/term.ts` starts the shell and draws its screen;
the side pane takes it as a third content. Three things the build found. The inner
command writes the pty's path to fd 3, so the chat can resize it. `script` outlives a
chat killed by a signal, so a watcher on fd 3 hangs up the shell when the chat's end of
it closes, however the chat died. pi-tui asks for the kitty keyboard protocol, so a key
such as `ctrl+c` comes as `\x1b[99;5u`; `keyBytes` turns it back into the bytes a shell
knows. macOS (`script -q /dev/null cmd`, `stty -f`) is written but not measured.

**M4-7..M4-12: take the logic out of the screen.** **Added 2026-10-02.** `chat.ts` is
2000 lines, and `chatTui` is one function of about 1280 of them. It draws and reads keys,
and it also decides things: which question opens next, what the composer pre-fills,
which rooms it follows and when the screen ends. That logic has no unit test; only the
pty tests reach it, and the bugs fixed in #205 were all there. The piped screen also
repeats the TUI's send flow. These six stories move the logic out, one piece at a time,
before M4-6 adds a view. The shape at the end:

```text
client/   any front end: no pi-tui, no stdout, unit tests (S8 already holds this)
  daemon.ts  stream.ts  contract.ts          talk to the daemon
  room.ts  roomset.ts (M4-11)                room data
  mention.ts  command.ts  folder.ts          rules
  submit.ts (M4-8)  questions.ts (M4-9)
chat/     this command's screens: draw and read keys
  view.ts (M4-10)                            screen-only rules, pure, unit tests
  tui.ts  tui/*.ts (M4-12)  piped.ts  common.ts
chat.ts   the entry: arguments, the daemon, which screen
```

**Decided 2026-10-02:** rules any front end needs go in `client/`, where a bridge to
another chat app can use them. Rules only this screen has (rows, the `@name` pre-fill,
seen marks) go in `chat/`, still pure and still unit-tested. The folder is named after
the command, as `daemon.ts` and `daemon/` are. Each story moves code and changes no
behaviour: every existing test passes unchanged, except the import-boundary test, which
M4-7 and M4-12 widen to the new folders. A bug found during a move is reported, not
fixed in the same story. Each story that adds a file also adds its row to the table in
`AGENTS.md`, and the file opens with a comment that says what it holds and why. In order: M4-7, M4-8, M4-9, M4-10, M4-11, M4-12, then M4-6.

**M4-7 · One file per screen · S · needs M4-3**
Move code only. `chat.ts` keeps the entry: the usage, the arguments, the `new`,
`attach`, `list` and `dismiss` verbs, and the choice of screen. `chatPiped` and
`makePrinter` go to `chat/piped.ts`. `chatTui`, with its types and themes, goes to
`chat/tui.ts`. What both use (`address`, `readRoom`, `reconcile`, the colours, `unpad`,
`rosterOf`) goes to `chat/common.ts`. The comment at the top of `chat.ts` is split, so
each file keeps the part about itself.
*Done when* `git diff --color-moved` marks every moved line as moved, apart from the
import blocks, every other test passes
unchanged, and the import-boundary test in `tests/daemon.test.ts` holds every file in
`chat/` to the same rule as `chat.ts`. The test reads the files directly in `chat/`,
not `chat/tests/`: a test may import anything. In `AGENTS.md`, the `chat.ts` row says
it is the entry only, `chat/` gets a row, and the dependency sentence under "Where things
are" gains the arrow `chat.ts` → `chat/` → `client/`.
Decisions: S8, M1c-7.

**M4-8 · One send flow for both screens · S · needs M4-7**
Both screens read a typed line the same way: `parseCommand`, then a refusal, `/leave`,
`/help`, a form or a command; else `resolveTarget` and a message. Today each screen has
its own copy. `client/submit.ts` decides, from the text and the roster, which of those
the line is, and does no I/O. Each screen then does its own part: the TUI opens a form
or asks to add a folder, and the piped screen prints the command to run or waits for the
turn to end. A refusal that names a key, such as `ctrl+o`, keeps its words in the
screen. **Decided 2026-10-02:** the TUI's "no room" and "no agents" checks stay in the
TUI. Both name `ctrl+o`, and the piped screen has neither today, so moving them would
change what a piped user sees. They run when `client/submit.ts` says the line is a
message, before the target's refusal is shown. Run before the call, they would refuse
`/new` with no room open (#214).
*Done when* neither screen calls `parseCommand` or `resolveTarget` itself, and
`client/tests/submit.test.ts` covers each outcome.
Decisions: R43, S8.

**M4-9 · Question queue out of the screen · S · needs M4-7**
`chatTui` keeps the queue of open questions itself: `waiting`, `aside`, `asking`,
`questions()`, `syncBox` and `offer`. `client/questions.ts` takes the rules M4-3 decided:
one queue over every room, oldest first; a question put aside (Esc, `ctrl+o`, or
answered here before the close came back) never opens by itself again; a question
closed elsewhere leaves the queue; nothing opens while something is in the way; and the
box's place, `n of m`. The screen says whether something is in the way (a pop-up, or
typed text) as one boolean, and keeps the timer that opens the next box. **Decided
2026-10-02 (#206 review):** the queue goes in `client/`, though only the TUI uses it
today. A bridge to another chat app would want the same rules: oldest first, a question
put aside stays aside, and `n of m`.
*Done when* `chat/tui.ts` holds none of that state, and `client/tests/questions.test.ts`
covers each rule above.
Decisions: R12, S8.

**M4-10 · View and pre-fill out of the screen · S · needs M4-9**
`chatTui` decides what the person looks at: `view`, `prefill`, `rows()`, `open`,
`markSeen`, the row keys, and the branches of `onLine` that follow a rename or a removed
participant. `chat/view.ts` takes those rules, pure: from the rooms, the view and the
composer's text, it gives the next view, the pre-fill and what is seen. The screen sets
the text and draws. It needs M4-9 because both change `onLine`.
*Done when* `chat/tests/view.test.ts` covers: the row order and the row keys; an
untouched pre-fill follows the view, and typed text stays; a rename moves an untouched
pre-fill; a thread whose participant left goes back to the timeline; a dismissed room
goes to the first row; the timeline marks its whole room seen, and a thread marks its
participant.
Decisions: R43.

**M4-11 · The room set out of the screen · M · needs M4-10**
`chatTui` follows the rooms itself: the `rooms` map, `follow`, `loadDto`, `closed`, the
5 s poll of `GET /rooms` and `gone`. `client/roomset.ts` takes them: one stream and one
reducer per room; a room made elsewhere joins on the next poll; a dismissed room
leaves; and when the screen must end (every room lost its stream, or no room is left
and the daemon is gone or answers `401`). `readRoom` and `reconcile` move with them,
and the piped screen uses them from there. `reconcile` returns what happened, not a
line: its lines name `kapelle chat attach`, so each screen writes the words, as M4-8's
refusals do. `client/` may not import `core/runtime.ts`
(S8), so the module takes a function that reads the daemon's address. The poll period
is a parameter, so a test does not wait 5 s. Riding out a daemon restart stays M6-7a's.
The two may land in either order: after M4-11, M6-7a's chat half changes
`client/roomset.ts`; before it, M4-11 moves the reconnect with the rest.
*Done when* `chat/tui.ts` has no poll, no map of rooms and no `reconcile` call, and
`client/tests/roomset.test.ts` covers each rule above against a fake daemon. The name
is not `rooms.ts`, so it does not read as `client/room.ts`.
Decisions: S8, M4-2's and M4-5's rules for when the screen ends.

**M4-12 · TUI parts in their own files · S · needs M4-11**
Move code only. The pop-up frame, the pick list, the text box and the forms go to
`chat/tui/panel.ts`; the question box and its answer call to `chat/tui/question.ts`;
the sidebar, the strip and the marks to `chat/tui/sidebar.ts`; drawing the transcript
to `chat/tui/transcript.ts`. After M4-9..M4-11 most of the state they share lives in
`client/` and `chat/view.ts`, so each file takes little from `chat/tui.ts`.
*Done when* `chat/tui.ts` defines none of the pop-up, question box, sidebar or transcript
parts and imports each from `chat/tui/`; `git diff --color-moved` marks every moved line
as moved, apart from the import blocks; every other test passes unchanged; and the
import-boundary test also reads the files in `chat/tui/`.
Decisions: M1c-7.

---

## M5 — Client contract

The contract work that makes `attach`, the TUI and a future bridge speak one documented
API. Decisions live in `docs/CONTRACT-PLAN.md` (A, B, C, D, E, F, G, H, I, J, K, M);
this section is the work breakdown once they are settled. Every story below was
**Proposed** when it was written. **Amended 2026-10-13 (#278):** the decisions are
settled, so the title no longer says "proposed". The `M5_done` milestone shows which
stories landed.

**M5-1 · Contract artifact and version handshake · M · needs M2-10**
`docs/CLIENT-API.md`, `client/contract.ts`, a `GET /version` and a capability list; the
compatibility policy written down.
**Added 2026-09-21 (#145):** it also folds in M6-1's room vocabulary and record sketch
(`docs/CONTRACT-PLAN.md`) and marks that section superseded — the sketch is planning,
`CLIENT-API.md` is the promise, and two documents cannot both be normative.
*Done when* a reader who has never opened `daemon.ts` can implement a client from the
document, and a contract test asserts the version/capability response.
Decisions: A1–A7, B1–B10. **Closed for M5-1 (#133):** all now follow
`docs/CONTRACT-PLAN.md` — A2 was decided 2026-09-20 and A3/A7 were settled by the
`spike/chat-tui` spike, the rest on 2026-09-22 — except B2, which is `major.minor`
rather than one integer, so B5 reads "warn on a minor difference, refuse a major one". No
client checks the version in this story; M5-10a adds that.

**M5-2 · Curated run DTOs · M · needs M5-1**
`RunDto` and `TaskDto`, one shape for live and restored runs, mapped at the daemon edge.
*Done when* a test asserts a live run and a boot-restored run produce the same DTO shape.
Decisions: C1–C12.

**M5-3 · Error envelopes, body limits, request validation · S · needs M5-1**
Stable `{error:{code,message}}`, a body-size cap with 413, optional 415, a read timeout.
Decisions: C7, C8, J1–J5.

**M5-4 · Permission resolution and settled decisions · M · needs M2-3, M5-1**
An answered event with the queued id, outcome and reason (`client`, `timeout`, `cancel`,
`task_end`, `run_end`), every settle path covered, settled decisions queryable.
*Done when* two clients on one room or run attribute a decision to the same id and reason.
Decisions: D1–D8. **Decided 2026-09-24 (#136):** a new `_client_permission_answered`
`{id, allow, reason}` from `core/permissions.ts`, all five reasons, and
`GET /permissions/:id` for a closed decision; the `409` body is unchanged. Runs only —
no room asks anything until M6-5, which emits the same event.

**M5-5 · Run terminal event and event timestamps · S · needs M5-1**
`_client_run_finished` before the log closes, plus `at` timestamps on events.
Decisions: E1–E6, C5, C6. **Decided 2026-09-24 (#137):** the plan's E1–E4 and E6; E5
amended — a crashed run gets no event, and the sweep marks it and its running tasks
`killed`, a new status, rather than `failed`.

**M5-6 · SSE liveness, reconnect and backpressure · M · needs M5-1**
Heartbeat, `retry:`, a reconnect consumer with `Last-Event-ID`, and a `follow` seam that
pauses on a full socket; a slow-client policy.
Decisions: F1–F9. **Decided 2026-09-24 (#138):** a 15 s ping and no `retry:`; `follow`
pauses on a full socket and never disconnects; `attach` reconnects through
`client/stream.ts` until `daemon.json` is gone; F9 dropped.

**M5-7 · Idempotent dispatch · S · needs M5-1, M2-6**
`Idempotency-Key` on `POST /runs`; a replay and a conflict response.
Decisions: G1–G6. **Decided 2026-09-25 (#139):** a header, one key space for the daemon,
kept in memory until the daemon stops; `409 idempotency_conflict` for a different body,
`409 idempotency_in_progress` while the first request has not answered; runs only.

**M5-8 · Task-level cancel · S · needs M2-3, M2-9**
`DELETE /runs/:id/tasks/:taskId`; status vocabulary, worktree outcome, permission deny.
Decisions: H1–H7.

**M5-9 · Run filtering and repository removal · S · needs M5-2**
`DELETE /repos`, `GET /runs` filters, ordering and cursor pagination.
Decisions: I1–I5.

**Split 2026-09-26.** M5-10 was one story with two halves, and only one
half is on the TUI's path. The transport serves runs and rooms. The reducer it described —
task status, cards, the final result — is a **run** reducer, and a room has no task. The
room reducer is M6-10.

**M5-10a · Shared client transport · S · needs M5-1, M5-3, M5-6**
`client/` gains what every client needs before it reads one event: read `daemon.json`, an
HTTP client that returns the typed reply or the `{error: {code, message}}` envelope, and
the version check B5 asks for — refuse a different `major` of `GET /version`, warn on a
different `minor`. `client/stream.ts` (M5-6) is the SSE reader it pairs with. **The caller
passes the `daemon.json` path.** `cli.ts` and `chat.ts` get it from `core/runtime.ts`, as
today, so the folder rule and its ownership check (`ours()`, which `stateDirFor` shares)
keep one copy, and `client/` still imports nothing under `core/`. `attach` moves its HTTP
calls onto it. M4-1 moves `chat.ts`'s `Daemon` and `api` onto it.
*Done when* `attach` reads `daemon.json` and makes every HTTP call through `client/`, a
different `major` is refused and a different `minor` warns, and the module reaches nothing
under `core/` or `protocol/` at runtime.
Decisions: B5, B6, F3, K6. (B6 settled as (a). F3 settled by M5-6.)
**Decided 2026-09-26 (#142):** K6 is (a), no client id. `attach` checks the version
again when `daemon.json` names a new token, since a restart is when a new version arrives.
Every daemon verb moves onto `client/daemon.ts`, not only `attach`.

**M5-10b · Run reducer and `attach` on it · M · needs M5-10a, M5-2, M5-4, M5-5**
A pure run reducer in `client/`: task status, joined prose, pending permission, final
result, notices. `attach` is refactored onto it with no visible change. Not on the TUI's
path: the TUI never shows a run (M5-7, R16).
*Done when* `attach` contains no protocol parsing of its own and the reducer is tested
from recorded streams for live, restored, cancelled and replay cases.
Decisions: B7.

**M5-11 · Conformance suite · M · needs M5-1..M5-6**
Contract tests that treat the daemon as an external process: mock client, golden DTO
fixtures, replay, permission race, idempotency; CI with no credentials.
**Amended 2026-09-26: no freeze.** The project is private and has one operator, so no
story freezes the contract. The suite still fails when a DTO field is renamed, so a
rename is always a choice and never an accident. A freeze is decided when a second
client needs a promise.
Decisions: B8, M1–M6.

---

## M6 — Rooms

A room is a long-lived container of independent agents on one repository: empty, or with a
starter agent acting as the orchestrator. Each named agent has its own harness, mode,
settings and long-lived multi-turn session; there is no dependency graph and no scheduler
(R24–R30 retired). Decisions R1–R44 and S1–S14 live in `docs/CONTRACT-PLAN.md`. Every
story below was **Proposed** when it was written. **Amended 2026-09-20 (plan review):**
the spike port moves from last to **first, as M6-0** — it needs nothing, and it is the
only story that gets more expensive the longer it waits. R37–R42 close six decisions the
stories below were reading without an answer. **Amended 2026-10-13 (#278):** the
decisions are settled, so the title no longer says "proposed". The `M6_done` milestone
shows which stories landed.

**M6-0 · Land the spike on master · M · needs nothing · landed 2026-09-21 (#144)**
Rebase `chat-mvp` onto current master (S1a) and reconcile with what
landed since: the M2-3 permission queue, the M2-5 sweep, M2-6 persistence, M2-7 config,
the M2-8 Host guard, M2-9 `attach`, M2-10 `ps`. Two corrections the spike predates: room
state moves out of `.kapelle/rooms/` to `stateDirFor(root)` (#129), and `children.json`
takes S14's `{pid, kind, ownerId, unitId}` shape with the legacy entry read as a run.
**Only `chat-mvp` lands, and `spike/chat-tui` is left where it is** — not rebased here
either, because M4-1 rebases it anyway and doing it twice buys nothing. M4-1 is where
`@earendil-works/pi-tui` is ratified and its nested `marked` pin overridden, and it needs M5-10a
first; `package.json` keeps `marked` as its only runtime dependency.
**No new features** — one participant per room, `auto` only, no roster and no permission
answering — and `chat.ts` ships marked **experimental**, so the room API is not a
promise until M5-1 documents it. The `kapelle chat` verb stays with M6-9 (S7a); M4-2 built it (#48). R37
applies from here. The spike's `close()` releases as
`done`, which commits the work and removes the checkout; both must stop. `release` already
behaves as R37 wants under a non-releasing status, but every such label (`failed`,
`cancelled`, `timed_out`) misdescribes a room that was simply dismissed. **Settled: `release`
takes a `ReleaseAction` (`"commit" | "keep"`)**, `RELEASES` moves to `core/run.ts` beside
`TaskStatus` and converts at its one call site, and a room always passes `"keep"` — so
`core/worktree.ts` imports no run word at all. Add R40's `ponytail:` comment where the
room runtime spawns a harness. **S9 lands here too:** `newRoomId()`
(`room-YYYYMMDD-HHMMSS-xxxx`) plus a private `assertOwnerId` that `branchName` validates
with, since `core/worktree.ts` serves runs and rooms alike; `assertRunId` still rejects a
room id. `assertRoomId` and `roomBranchName` wait for a caller — `npm run knip` fails on
an unused export.
*Done when* the spike's seven `tests/daemon.test.ts` cases pass on master, `npm run check`
and `npm run fmt:check` are clean, room state is under `stateDirFor(root)`, and
`node chat.ts` drives a room end to end against `mock-agent.mjs`.
Decisions: S1, S9, S13, S14, R37, R40.

**M6-1 · Design the room container · S · needs M6-0**
With the runtime on master, design what the spike does not have: the roster, the
empty/starter choice, per-participant settings, streams, persistence, queue, base choice
and title. No code lands; the R/S decisions are recorded and the API shapes sketched for
the rest.
**R42 answered 2026-09-21 (#145): (c) — a shutdown is a pause, not a close.** The owner
wants a reboot to be resumable, and it now is: shutdown stops each harness and leaves the
room `paused`, with roster, branch, checkout and history intact; a participant revives on
its next message. `session/load` where the harness advertises it, otherwise a fresh session
with the loss reported as `resumed: "fresh"`. **Half A** — revive with a fresh session — is
M6-7 and needs no probe; **Half B** — `session/load` — stays deferred with S3(c). R37's
`keep` is what made either answer possible: the checkout never left.
**Amended 2026-09-26:** Half A is M6-7a, and Half B is no longer deferred: it is M6-7b,
after the M0-9 probe (R42).

**One word per idea, decided with it.** `dismiss` is a person ending a room
(`POST /rooms/:id/dismiss`); `delete` throws it away (`DELETE /rooms/:id`, R18's own
meaning, which the MVP had borrowed); `pause` is the machine stopping; `resume` brings a
room back. The status set is `idle`/`busy`/`exited`/`paused`/`dismissed` — `closed` is
renamed. M6-2 does the rename while `chat.ts` is still the only client and experimental.
*Done when* every R decision that shapes an API has an answer and M6-2..M6-9 can be
picked up without re-opening the model.
Decisions: R1–R23, R31–R44, S10, S12, S13.

**M6-2 · Room container: roster, empty/starter, DTOs · M · needs M6-1, M5-1, M5-10a**
The room record (repo, roster, title, created/updated); `POST /rooms` accepts an empty
room or a starter participant and answers 201 once the session exists (S13); `RoomDto`
and `ParticipantDto` in `client/contract.ts`; `assertRoomId` and `roomBranchName` once
something imports them (`newRoomId()` landed in M6-0, #144), opaque participant ids.
No dependency field and no scheduler.
**Added 2026-09-21 (#145):** `GET /rooms` carries the roster inline and summarised,
`participants: [{id, name, role?, status}]` — the shape `GET /runs` already gives its tasks
(`daemon/dto.ts:188`) — so M4-2's sidebar costs one call, not one per room; the full
`ParticipantDto` is on `GET /rooms/:id`. The participant record carries the harness
`sessionId` from this first version (the M2-6 precedent), even though nothing
loads it until Half B (`session/load`) lands.
**Added 2026-09-23 (R44):** the participant record carries `role` from this first
version, and the starter gets `role: "orchestrator"` (R21), so M4-2 can find the default
target before M6-3 lets a person set or change a role.
**And the rename lands here**, while `chat.ts` is the only client and
marked experimental: status `closed` becomes `dismissed`, `Room.close()` becomes
`dismiss()`, its inner closure — confusingly named `shutdown` today, one import from
`daemon.ts`'s process `shutdown` — becomes `teardown()`, and dismiss moves to
`POST /rooms/:id/dismiss` so `DELETE /rooms/:id` can mean what R18 says it means: remove
the room's worktrees, branches, record and log at once, refused with `409` naming the files
while any checkout has uncommitted work. The
rename also splits today's single `RoomStatus` (`core/room.ts:43`: `idle`/`busy`/`exited`/
`closed`) into a room status — `active`/`paused`/`dismissed`, what `GET /rooms` and
`GET /rooms/:id` publish — and a participant status — `idle`/`busy`/`exited`/`paused`/
`dismissed`, the sketch's record. A mechanical `closed`→`dismissed` rename alone would
publish participant-shaped values as the room status, which `daemon.ts`'s `roomView` reads
from `room.status()` today.
**Amended 2026-09-27 (#146 pickup).** The body is
`{cwd, title?, agents?: [{agent | cmd, name?, role?}]}`, not R21's `orchestrator?` field:
R44 made the orchestrator a label on any participant, so the body names none. An agent has
only the role it is sent; nothing is promoted. A room holds **at most one** agent until
M6-3, because a second needs its own checkout (M6-6a) and a route to reach it (M6-4).
`POST /rooms/:id/messages` goes to the orchestrator and answers `409 no_orchestrator`
without one. `DELETE /rooms/:id` is freed, not built: it answers `404` until M6-7a builds
R18's delete. `room_closed` splits into `room_dismissed` and `agent_exited`.
*Done when* empty and starter rooms round-trip through `GET /rooms/:id`, the list carries
each roster inline, ids are tested, no file says `closed` of a dismissed room, and the
DTOs are covered by contract tests.
Decisions: R1, R3, R9, R17, R21, R22, R33, R36, R44, S4, S13. (R22 settled: a new `roomId`.)

**M6-3 · Participant lifecycle: add/remove/list, settings, names · M · needs M6-2, M6-6a**
**Amended 2026-09-26:** a second participant needs a checkout of its own, and today a room
has one (`core/room.ts`, `ROOM_TASK`). M6-6a gives each participant one, so this story
needs it. The add body also takes `base`: a ref, or another participant's branch, which
M6-6a's runtime already accepts. This story documents `base` as a request field in
`docs/CLIENT-API.md`.
`POST /rooms/:id/agents` with `{name, agent or cmd, mode, settings, base?}`; list, get, remove,
and rename — R10 grants it, so the story carries it: the display name is mutable, the
opaque id and the branch name are not. Names match `^[A-Za-z0-9_-]{1,32}$` and are unique
under ASCII lowercase folding (R22); harness fixed at add; mode mutable and default
`auto`; an optional, mutable `role` (`orchestrator`, `developer`, `tester`, `architect`),
a label only, with a second `orchestrator` refused `409` `orchestrator_exists` at add and
at a role change (R44). One route changes a participant:
`PATCH /rooms/:id/agents/:agentId` with any of `{name, mode, role}`; this story adds its
row to the CLIENT-API route table and drops `orchestrator_exists`'s "Not built yet" note.
Removal cancels the session and applies the worktree policy. Settings reuse run-file
`Task` fields plus a purpose/instructions field.
*Done when* a room holds several named participants added through the route, each with
its own harness and mode; list, get, rename and `PATCH` of `name`, `mode` and `role` work;
a second `orchestrator` is refused `409` `orchestrator_exists` at add and at a role change;
removing one leaves the others untouched; two participants work in parallel without
touching each other's files; and one added with the other's branch as `base` starts from
that branch's head.
**Amended 2026-09-28 (#147 pickup).** No purpose field: R15 is amended, and instructions
are the first message. `settings` is `allowReadOutsideRoot` only. `mode` accepts only
`auto`; M6-5 owns `ask` and `safe`. The HTTP proof of parallel turns moves the orchestrator
role from a busy participant to another, because a message reaches only the orchestrator
until M6-4.
Decisions: R4, R9, R10, R12, R15, R18, R22, R33, R44. (R33 settled as (a).)

**M6-4 · Routing, room timeline, participant streams and cancel-turn · M · needs M6-3**
A message names its target participant, orchestrator by default (R7a). One room log and
one sequence; every line `{seq, roomId, participantId, update}` (S10); a thread is a
client-side filter (R8c over R13a). Nested participant event route for the filtered view.
A busy participant queues FIFO (R32a), bound 16 and `429` when full, in memory and lost at
restart (R41); cancel-current-turn keeps the session (S5a); cross-agent context is
human-composed in v1 (R34a), `contextFrom` next (R34b). A room turn carries no result
contract (R39) and a watchdog that only warns (R38). The daemon never parses message
text: the target is the nested route, and `@name` resolution lives in `client/` (R43).
*Done when* one participant's thread and the room timeline replay from one log, a second
message to a busy participant is queued and answered in order, and the seventeenth is
refused with `429`.
**Amended 2026-09-28 (#148 pickup).** A room line is `{seq, at, roomId, participantId,
update}` with no `agent`: a harness name is not unique in a room, and a rename would make
a name stale. A queued message is two events, `_client_message_queued` on arrival and
`_client_user_message` when its turn starts, so a turn stays one span and a queue lost at
restart reads as never sent. A cancel drops the queue first and logs
`_client_queue_cleared {count}`; removing a participant and a harness exit do the same.
The bound is 16 waiting behind the live turn. No turn id: S12's `turn` is M6-5's.
**Amended 2026-11-01 (#318):** a cancel is live only until the harness prompt settles.
After that, while the checkout read still runs, it is `409 no_turn`: the queue and session
stay, no harness cancel is sent, and no cut is recorded. A shutdown in that window also
records no cut. A cancel or shutdown before settlement keeps the old behaviour.
Decisions: R6, R7, R8, R13, R32, R34, R38, R39, R41, R43, S5, S10, S11.

**M6-5 · Per-participant modes and permissions · M · needs M6-4, M5-4**
Per-participant mode at add, default `auto`; `ask`/`safe` selectable (S2). The permission
queue gains `roomId`, `participantId`, `turn` (S12); first-writer-wins and timeout deny;
the answered event from M5-4. `auto` still warns about silent autonomy.
**Amended 2026-09-28 (#149 pickup).** A room sets the harness's own mode: `modeMap.safe`
for `safe`, `modeMap.ask` for `ask` and `auto`, never `modeMap.auto`; at session start
and before the first turn after a change. No start mode is kept. A room decision names
`roomId`, `participantId` and `turn` in place of `runId`/`taskId`, and `turn` is also on
`_client_user_message`. Every room path that closes a decision without an answer or the
timeout reads `cancel`. The TUI answer is M4-3's; this story proves it over HTTP. Runs keep
`safe`-only negotiation (#193). **2026-09-29:** a mode does not survive `session/load`
reliably (`docs/FINDINGS.md` §Mode after load), so M6-7b sends it again after a load.
**Amended 2026-09-29 (#194 review).** A mode that leaves `ask` answers what waits, as the
new reason `mode_change`: yes for `auto`, no for `safe`. A mode send that failed is tried
again before the next turn. The notices that name a mode are replaced on a change.
Decisions: R12, S2, S12.

**Split 2026-09-26.** M6-6 held two jobs. The worktree for each
participant is on the TUI's path: M6-3 needs it. The merge rework is size `L` and is not.

**M6-6a · Per-participant worktrees and base choice · M · needs M6-2**
Each participant owns one worktree and branch, `kapelle/<roomId>/<participantId>`, forked
from the base named at add, room base by default. The base may be **another participant's
branch** (R35c), so a reviewer can start from the developer's work. The runtime call that
adds a participant takes that base; M6-3 exposes it as the route's `base` field. Nothing is inherited
and no checkout is shared (R24–R30 retired). This replaces the room's one checkout
(`core/room.ts`, `ROOM_TASK`). Parallel turns are safe; nothing caps the live harness count
in v1 (R40). Under R37 the participant commits its own branch, so the supervisor adds no
commits of its own. Removing a participant keeps its branch and checkout, as dismiss does.
No merge here: until M6-6b lands, a person lands a participant's branch with git by hand.
*Done when* tests drive the room runtime (`core/room.ts`) directly, with no route: two
participants work in parallel without touching each other's files, one given another's
branch as its base starts from that branch's head, and a dismiss leaves every participant
branch. The add route and its `base` field are M6-3's, and M6-3 proves the same through
HTTP.
Decisions: R6, R14, R35, R37.

**M6-6b · Merge rework for per-participant bases · L · needs M6-6a**
**Sized `L` because R35(c) forces a merge rework** (decided 2026-09-20): `core/merge.ts`
assumes one base per run — it measures each branch's diff from that branch's own `baseSha`
(`core/merge.ts:83`), refuses when two branches touch one file (`:86`), then squashes every
branch at once (`:126`) — so two participants on different bases can pass the overlap check
while the squash replays the parent's work. The `done`/`warned` gate (`:65`) also names a
task status a participant never reaches (R37).
Deliverables: a preflight correct for per-participant bases; a test proving the
multi-branch squash is right when one branch's history contains another's; `kapelle room
merge <roomId>` as the surface (R31b), scoped in v1 to one participant at a time
(`--participant`) with whole-room merge as the additive follow-up, merging in creation
order and aborting atomically; and the participant states a room merge accepts. The merge
logic lives in `core/`, so M6-11b's daemon route calls the same code.
*Done when* a chained-base pair merges without replaying the parent's commits, and a real
conflict is refused by name with nothing half-landed.
*Risk* — the only new, untested git logic in the room model. Fallback: R35(a) for v1,
chained bases with R35(d).
Decisions: R14, R31, R35, R37.

**Split 2026-09-26.** M6-7 held Half A and Half B. **Half B is no longer
deferred** (R42, amended): a shutdown must leave a participant's memory as a cancel does,
and only `session/load` keeps memory across a stopped process. M0-9 measures it first.

**M6-7a · Persistence, restart, fresh revive and `killed` · M · needs M6-2, M2-6**
`stateDirFor(root)/rooms/<roomId>/` with `room.json`, participant records and the event
log; retention and idle eviction use owner config. **Rewritten 2026-09-21 (#145) by
R42(c):** a shutdown is a pause, so this story splits the two verbs — shutdown persists the
room and stops each harness, and no longer calls the dismiss path. A restart restores the
roster, and a participant revives on its next message: respawn the harness in its existing
worktree with a fresh session and `resumed: "fresh"` on the DTO. That is **Half A**, and it
needs no new protocol method and no probe. Pause never releases the worktree, resume
reattaches it rather than creating one, and the log is reopened for appending with `seq`
carried on — the sketch in `docs/CONTRACT-PLAN.md` names the code each one replaces.
`room.json` is written with a temp file and `rename`, as `run.json` is.
**Amended 2026-09-26 — a shutdown is a cancel, and a kill is `killed` (R33, R46).** A
shutdown cancels each busy turn first (the 2 s grace of §M0-4), so the log gets its
`_client_turn_ended`; then it stops the harness and writes `paused`. A participant that
stops **during a turn without a clean end** reads `killed`: its memory may not match the
files. Three things set it. The boot sweep sets it for a participant that `room.json`
still shows `busy`, because the daemon crashed; the sweep also rewrites the room and every
`idle` participant to `paused`, and adds no line to the log, as for runs (M5-5). The room
sets it when the harness dies during a turn (one that dies while idle reads `exited`). The
shutdown sets it when a cancel outlives the grace and the harness is killed.
`killed` revives on the next message by the same path as `paused` and `exited`. **Order:**
pick it up after M6-4, which changes the log line this story saves. **Answered at pickup
(2026-10-08):** the sweep reports a stale `.git/index.lock` in a `killed` participant's
checkout as a notice on that participant, and keeps the file: a git the harness's shell
started may still run.
**Split 2026-10-08 (#151 pickup).** R18's delete and the room's retention moved to M6-7c
(#235). The chat screen across a restart moved to M6-7d (#236). Both need this story
first. **Decided the same day:** the participant records live inside `room.json`, so one
`rename` saves the whole roster. Rooms leave Experimental: every `/rooms` part is Stable
at contract 1.8. The TUI marks `paused` and `killed` in its sidebar, and a revive draws
one line, from a new `_client_participant_revived` event. The room reads `active` again
at its first revive or add. A dismissed room is restored read-only. Idle eviction is not
built (R18).
*Done when* a restart lists the room `paused` and every participant `paused`, a shutdown
during a turn ends that turn in the log and leaves the participant `paused`, a `kill -9`
during a turn leaves that participant `killed` after the next boot, its history replays, a
message to one revives it and is answered, the DTO reports `resumed: "fresh"`, and a
dismissed room is not revived by the same path.
**Added 2026-09-29 (#180):** after a restart, the room reducer (`client/room.ts`) shows the
`paused` or `killed` state that `GET /rooms/:id` reports, and a turn the crash cut reads
as cut, tested from a recorded stream. M6-10 moved this case here.
**Recovered from an unresolvable saved agent (#312, 2026-11-11):** decisions 1A, 2A and
3A. When `readRoomRecord` succeeds but `resolveAgent` rejects a saved agent, the room
removes that participant from its active roster and keeps its full record in
`room.json`'s `tombstones`. A tombstone is permanent: later restores do not retry the
agent, even if the harness is installed again, and deleting the room is the supported way
to remove it. A paused room's log gets `_client_participant_removed` so a replay drops it
from the active roster; a dismissed room's log stays read-only. The rest of the room
restores, remains listable and can be deleted; the daemon logs the room, agent and record
path when it first tombstones the participant. Other restore failures still skip the room
with a `404`, and every `buildRoom` failure closes its log and watchdog. A custom `cmd`
participant is unaffected.
Decisions: R17, R33, R42, R46, S3, S4.

**M6-7c · Room delete and retention · S · needs M6-7a**
Split from M6-7a on 2026-10-08 (#151). **R18's delete** (added 2026-09-27, #146): M6-2
freed `DELETE /rooms/:id` and left it unrouted. Delete removes the room's worktrees,
branches, record and log at once, refused with `409` naming the files while any checkout
has uncommitted work. It removes one checkout per participant (M6-6a). **Amended
2026-09-27 (#187 review):** delete finds the checkouts on disk, under
`stateDirFor(root)/wt/<roomId>/`, as `managedWorktrees` in `core/sweep.ts` does, and not
from the roster. A failed add whose harness wrote into its checkout keeps that checkout
and its branch. No participant owns them, and only a room notice names them. A delete
that walked the roster would answer `200` and leave that work on disk. A paused room can
be deleted without a revive first (R18). **Retention:** the boot sweep reaps a dismissed
room older than `retentionMs` by the same path, and keeps a dirty one with a notice. A
paused room is never reaped.
*Done when* `DELETE /rooms/:id` removes a clean room's checkouts, branches, record and log,
and refuses a dirty one with `409` naming the files; a dismissed room past `retentionMs`
is gone after the next boot, and a paused one is not. The route is Stable from the start,
so it takes a contract `minor` step.
**Decided at pickup (2026-10-09):** an active room is refused with `409 room_active`, so
no harness writes while the checkouts are read; dismiss it first. Retention dates a
dismissed room from `updatedAt`, which the dismiss moves. Uncommitted work refuses with a
new code, `uncommitted_work`: `dirty_worktree` leaves untracked files out.
Decisions: R18.

**M6-7d · The chat screen rides out a daemon restart · S · needs M6-7a, M4-11**
Split from M6-7a on 2026-10-08 (#151). **Added 2026-10-01 (#200 review):** the chat
screen rides out a restart as `attach` does: it reads `daemon.json` again, reconnects its
streams, and checks the version again. This replaces M4-5's exit with no room open
(`chat.ts`, the 5 s poll), and the "riding out a restart" note in `client/roomset.ts`.
*Done when* a `kapelle chat` screen open during a daemon restart stays open, shows each
room and participant `paused` after the restart, and a message from it is answered; a
daemon that does not come back still ends the screen as today; a new daemon with a
different `major` ends the screen with the version message. Both screens: the pi-tui
screen and the piped lines.
Decisions: R42, S8.
**Decided at pickup 2026-10-09 (#236):** a clean stop removes `daemon.json`, so "as
`attach` does" would still end the screen. Both a clean stop and a crash get a 30 s wait
instead. The poll reads `daemon.json` on every tick. A restart still writes no line (E5),
so the screen reads each room again from a new daemon.
**Built 2026-10-09 (#236).** `followDaemon` in `client/roomset.ts` checks a new token's
version once and changes the screen's one address in place. `readRoom` waits for a
daemon. After a clean end it waits only when no daemon answers: `shutdown` closes the
listener before it pauses the rooms, so that order is now a rule. A new reader drops a line
at or below the last one seen (F4). The poll says once per outage that the daemon is away.
A request that fails in the TUI shows a line and no longer ends the screen.

**M6-7b · `session/load` for a paused participant · M · needs M6-7a, M0-9**
**Half B.** A participant revives with `session/load` where the harness advertises
`loadSession: true` **and** M0-9 measured the load working; the DTO then reports
`resumed: "loaded"`. Any other harness revives fresh, as in M6-7a. What a `killed`
participant loads follows M0-9's kill-case finding: if the memory can be behind the files,
the revive says so. `AGENTS.md` drops `session/load` from "Deliberately unimplemented" in
the same change.
**Amended 2026-09-27 (M0-9, #176):** the load works on all four harnesses. Two findings
change this story. First, the warning is not for `killed` alone: a participant cancelled
during a turn, which reads `paused`, can also come back with memory behind the files (R46).
Second, the load replays the old conversation as ordinary `session/update`
notifications. They must not reach the room log or the screen a second time. Also, after
a SIGKILL, claude said it had been told "continue", which nobody sent; the replay does not
carry it, so the revive cannot filter it out.
*Done when* after a shutdown and a restart, a participant on each harness M0-9 marked
working answers a question about a turn before the restart, and the DTO says `loaded`. A
participant stopped during a turn gets the warning, and the replay adds no line to the
room log and draws nothing on either `chat.ts` surface (the pi-tui screen and the piped
lines).
Decisions: R42, S3.

**M6-8 · Orchestrator and delegation · M · needs M6-4 · deferred by R2 · superseded by M8 (2026-10-12)**
R2 is decided for v1: the orchestrator is a normal participant and the default recipient,
with no delegation powers. Kept for the later coordinator choice (R34c); the charter's
agent-to-agent non-goal still applies. **Named deferred option (R43):** scanning the
orchestrator's responses for mentions — an experimental, supervisor-mediated
agent-to-agent step — is one candidate shape for when the delegation choice is taken up.
It is not v1 and needs its own decision first: it reopens `PROJECT-BRIEF.md`'s non-goal
and R2/R34c, and the daemon stays free of chat-platform code.
*Done when* the chosen behaviour is implemented or explicitly deferred behind a `Decided`
note; a direct agent-to-agent channel is not built without re-opening the brief. The
orchestrator-response scan is recorded as the deferred option, not built.
Decisions: R2, R23, R34, R43.
**Decided 2026-10-12: superseded by M8.** The delegation choice was taken up after three
spikes (`docs/ORCHESTRATOR-SPIKES.md`), and the brief is amended. The chosen shape is not
the mention scan: a message carries its sender, a reply goes back to the sender, and the
orchestrator gets a copy of what the person tells a worker (M8-1, M8-2). The daemon still
parses no message text. The mention scan stays unbuilt.

**M6-9 · Room CLI and bridge readiness · S · needs M6-5, M4-2**
Keep `chat.ts` standalone and add `kapelle chat` that runs it (S7a; built by M4-2, #48); document the bridge
pattern in `CLIENT-API.md` — a local process subscribes to a room or participant stream
and answers permissions; no chat SDK enters the daemon.
**Decided 2026-10-10 (#153):** K5 (a), one operator token and a bridge on the same
machine. A token per bridge is deferred to #255. The bridge pattern is the "Bridges"
section of `CLIENT-API.md`.
**Amended 2026-11-29 (#482):** M11-8 implements K5 (b); see M11-8 below.
Decisions: S7, K5, R19.

**M6-10 · Room reducer · M · needs M6-4, M5-10a**
**Added 2026-09-26.** M5-10's reducer is a run reducer, and a room has no
task. A pure reducer in `client/` turns room lines `{seq, roomId, participantId, update}`
into screen state: the roster and each participant's status, the room timeline, the
per-participant thread (a filter, R8c), each turn (open, ended, or cut — a user message
with no `_client_turn_ended`), the queue, and unread and attention marks. It skips a `seq`
it has seen, so a reconnect adds no duplicate. Pending permissions join it as an addition
when M6-5 lands. It does no I/O, so the TUI and a bridge share it. `chat.ts`'s `RoomView`
and `LogEvent` logic ends here.
*Done when* the reducer is tested from recorded room streams for live, replay, reconnect,
restart (`paused` and `killed`) and a cut turn, and M4-2 draws from it with no event
parsing of its own.
Decisions: R8, R13, S10, S11. **Decided 2026-09-29 (#180):** the roster is on the log.
The room writes `_client_participant_added`, `_changed` and `_removed`, starters included,
and the reducer (`client/room.ts`) reads the stream only; `GET /rooms/:id` stays for the
reconcile after the stream ends. Rooms are Experimental, so no version step. `chat.ts`
moves onto the reducer in this story, and M6-5's questions are in it. The restart case
moves to M6-7a: the boot sweep adds no line to the log, and nothing sets `paused` or
`killed` yet. "M4-2 draws from it" is M4-2's to check.

**M6-11a · Fast-forward one participant to another, from the TUI · S · needs M6-6a, M4-5, M4-6**
**Added 2026-09-26, R45.** A reviewer starts from the developer's branch
(M6-6a) and commits on top; the person then moves the developer's branch up to the
reviewer's commit. **Fast-forward only**: it works when the developer made no commits
since, and it can never conflict. A daemon route does the move in the target's checkout,
and a TUI command calls it. It refuses, by code, when the target is `busy` and when a
fast-forward is not possible. **The move runs `git merge --ff-only` inside the target's
checkout**, never `git update-ref`: the branch is checked out there, and moving only the
ref leaves the index and files at the old commit, which the agent would then commit on
top of. It writes a `_client_` event to the room log, so every observer sees the move.
**Accepted consequence:** an `idle` target's harness is still alive, and its memory
describes the files before the move. The daemon tells it nothing; the person does, in a
message. **Open at pickup:** the route's path and name, and whether uncommitted work in
the target's checkout is refused. **Answered 2026-10-07 (#182 pickup):** 1a and 2c — see
*Scoped* below.
*Done when* after the move the target's branch and checkout are at the source's commit, a
busy target and a diverged target are both refused with nothing changed, and a second
client sees the event.
Decisions: R37, R45.
**Scoped 2026-10-07 (#182 pickup).** (1a) `POST /rooms/:id/agents/:agentId/fast-forward`
with `{from}`, `200` target `ParticipantDto`, event
`_client_participant_fast_forwarded {from, branch, sha}`, plus read-only
`GET .../fast-forward?from=…` for the preview. A move to the commit the target
already has succeeds and writes no event. (2c) only tracked changes in the target
checkout refuse (`dirty_worktree`); untracked files do not. (3b)
`@target /ff --from @source` and the target's `ctrl+o` entry open the preview in M4-6's
side pane; Enter confirms. (4a) a bar under the composer shows the open view's
`worktree · branch` for an agent and `cwd` for a room, because a room owns no branch.
The route refuses `agent_busy`, `not_fast_forward`, `dirty_worktree` and `no_branch`, and
never moves the source. The piped screen refuses `/ff`: its preview is a TUI pane, and a
pipe cannot show it before the move.

**M6-11b · Land a participant into the main checkout, from the TUI · S · needs M6-6b, M4-5, M4-6**
**Added 2026-09-26, R47.** R31 made `kapelle room merge` the surface.
This story adds a daemon route that runs the same M6-6b code for one participant, and a
TUI command that calls it. It is the first time the **daemon**, not the CLI, writes to the
operator's own checkout, so the route keeps every M6-6b preflight and refuses by code.
That includes the check `core/merge.ts` already runs on the operator's checkout —
uncommitted changes, or new commits, where a branch writes — which M6-6b keeps.
*Done when* a participant's work lands in the main checkout from the TUI with the same
result as `kapelle room merge --participant`, and a refused merge leaves nothing
half-landed.
Decisions: R31, R47.

---

## M7 — TUI look and feel

**Amended 2026-10-13 (#278):** the title no longer says "proposed". The stories are
decided, and the `M7_done` milestone shows which ones landed.

**Added 2026-10-09.** The chat TUI works, but it is plain next to Claude Code, Codex CLI,
opencode and Toad. In a room with many agents the timeline is hard to read: every name is
the same green, a tool call is one grey line with no result, and a busy agent shows only
`…` in the sidebar. A design page compared the screens and proposed seven ideas, each with
a sketch of today and after (<https://claude.ai/artifact/3G7sFoF53r7HF2n83mswv8>). The
page is private to its author, so the stories below stand alone. The five stories from
that page take all seven ideas, in the page's order: agent colours, activity rows and the
footer as one story, then the tool rows, then the sidebar, the question box and the menu.

**Added 2026-10-21.** Two more M7 stories add a transcript gutter: M7-6 uses pi-tui's
built-in proportional bar, and M7-7 adds a rail of clickable marks and a hover preview
for the person's messages. They are not from the design page above.

Three rules hold for every M7 story:

- **Presentation only (M1c-7).** Each story changes what is drawn. None of them changes a
  permission, the path guard, the policy or a mode. No new runtime dependency: pi-tui
  0.85.1 already exports `fuzzyFilter`, `SelectList` (with `setFilter`), `Loader` and
  `Text` (with a background function) from its index. Checked in the installed package
  on 2026-10-10.
- **The layout stays flat (#242).** No `HStack` inside another, and no `auto` size inside
  an `HStack`: each of its parts has a numeric `basis`. The rows under it (the banner, the
  status line, the editor) may stay `auto` in the `VStack`, as they are today.
- **Colour is never the only signal.** Each state also has a mark (`?`, `!`, `◐`, `⏸`,
  `✕`, `◌`), so the screen works without colour. M7-1 makes the TUI obey `NO_COLOR`, so a
  test can prove it.

All seven are TUI only: the piped screen does not change. They can start beside M6.

**Found while planning (2026-10-09).** The room log already carries every
`session/update` (`core/room.ts`), so `tool_call_update`, `usage_update` and
`agent_thought_chunk` reach the client; `client/room.ts` drops all three. The reducer
already starts a new `answer` entry after any other entry, so the notes Claude writes
between its tool calls are separate rows, in order. Room logs from October 2026 show
that **claude and pi send `agent_thought_chunk`**, one pi agent about 82,000 in one room;
§M0-1 says only opencode does, and M7-1 corrects it.

**M7-1 · Agent colours, activity rows and the footer · M · needs nothing**
Three of the design page's ideas, in one story, because they need almost no new data
and change the feel the most.
**Colours.** Each participant gets a colour by the order it joined the room, from six. The palette leaves out magenta, yellow, red and green: they mean question, stall,
failed and done. That leaves only cyan and blue of the 16 basic colours, and cyan already
colours headings and links, so the palette is six fixed 256-colour codes (`38;5;n`), listed in `chat/view.ts`. The
codes are picked by eye at build time, because a test cannot judge a colour; none of them
is a basic red, green, yellow or magenta. An agent
keeps its colour after another agent leaves; a seventh agent reuses the first colour.
The rule is pure, in `chat/view.ts`. Each agent's lines in the transcript get a `▎` bar
in its colour, and its heading shows the name, the harness, the role and the time (`at`,
as `HH:MM`). The person's own messages get a grey bar and a light background.
**No colour.** With `NO_COLOR` set, the colour codes go: the foreground colours,
`38;5;n`, and the backgrounds. Bold, dim, italic, underline and inverse stay, because
the history list's cursor is inverse (`chat/tui/pane.ts`). `render.ts` reads `NO_COLOR`
for one thing only: it skips the Markdown repaint (`canRepaint`). Its own paint (`dim`,
`green`, `red`, `cyan`) still colours. So after M7-1 the chat TUI obeys `NO_COLOR` and a
`cli.ts` run does not; the backlog names that gap.
**Activity rows.** The banner (`chat/tui/banner.ts`, under the row since #242) grows into
the activity rows. A busy agent's row shows a spinner, then the last tool title or
`thinking`, then a timer from the turn's start, and it names the M4-5 command that
cancels the turn. Until #240 lands, the last tool title is often a plain label such as
`Terminal` or `Read File`; that is expected. A busy agent gets a row only when it is in
the open room. A question or a stall gets a row from any room, and a click opens it, as
the banner does today. At most four rows, then `+n more`.
**The tick.** The spinner and timer redraw once a second while an activity row shows a
busy agent, or while a harness-start note shows (#591). With neither, no tick.
**Reducer.** `client/room.ts` also keeps, per participant: the turn's start (the `at` of
its `_client_user_message`), a `thinking` flag (set by `agent_thought_chunk`, with no
text kept), and its last `usage_update`. The flag clears on an `agent_message_chunk`, a
`tool_call` or the turn's end, not on any other event: claude sends about 23
`usage_update`s in a long turn (§M0-5), and each would make the row flicker. Each entry
also keeps its line's `at`, for the heading's time.
**Footer.** On the left, `→ name` and its mode. The key hints drop from the right as the
screen gets narrower. On the right, the target agent's `ctx N%` (`used / size`) and its
cost, each only when the harness sends it. One agent's numbers, never a total: the cost
in `usage_update` is a running total for the session (§M0-5), so two agents' costs do
not add up to anything true. The fit rule is pure, in `chat/view.ts`. §M0-5 sets four
limits on these numbers:

- On claude, `used: 0` means "unknown". The footer then shows no `ctx`, never `ctx 0%`.
- On claude, `size` is 200,000 during the first turn and the model's real size after it,
  so the percent can drop at the first turn's end.
- copilot's `size` is not the size its own `/context` shows. The footer shows `ctx ~N%`
  for every harness: it is a guide, not a measure.
- A cost of `0` (opencode) means "not billed"; the footer shows no cost then. claude's
  cost is a list price, not a bill, under a subscription; the footer shows it as `~$N`.

*Done when* unit tests cover six distinct colour codes, the join order, a seventh agent
reusing the first colour, and a colour kept after a remove; no colour code with
`NO_COLOR`, and inverse kept; the activity rules (busy for the open room only, waits from
any room, four rows then `+n more`); a tick while an agent is busy or a harness-start
note shows; the footer at 60, 100 and 160 columns, with no `ctx` for `used: 0` and no
cost for `0`; and the reducer's turn start, thinking flag (a `usage_update` does not
clear it), usage and each entry's `at`. Thinking text is never drawn. The #242 layout
test still passes. §M0-1 gets a dated note that claude and pi send
`agent_thought_chunk`; its old measurement stays.
**Decided 2026-10-09:** colour by join order, not by a hash (two agents in a small room
could share one) and not by harness (two claude agents would look the same). A busy row
only for the open room, so many busy rooms do not fill the screen; a wait from anywhere,
as the banner does today. Thinking shows only as the word `thinking`: the text is large
(pi), and drawing it costs frames. No new `esc` key to cancel; the row names the command.

**M7-2 · Tool runs fold between notes · S · needs #240, M7-1**
Issue #240 makes one tool call one row that changes in place, with its status and a detail
line. This story builds on it. Each tool row ends with a mark: `✓` completed, `✗`
failed, and a spinner while it is pending or running. An edit whose update carries a diff
shows `+a −d`. ACP sends that diff as `oldText` and `newText`, not as counts, so the
counts are cheap, not a real diff: drop the lines both texts share at the start and at
the end, and count what is left of each. With no `oldText` (a new file), every line of
`newText` counts as added. That is exact for one change in one place, and too high for
an edit in several places. It needs no dependency.
**A run folds when the next note comes.** A turn often reads note → tools → note → tools
→ answer. A run is one agent's tool rows between two of its notes; another agent's rows
in between do not end it. When the agent's next note arrives, the run before it folds into
one line, at the run's first place: `▸ 6 tool calls · 4 read · 2 edit`, and `1 failed` in
red when one failed. The end of the turn folds a run that is still open. The live run
stays open. A click on the line opens it, and a second click folds it again. The counts
come from the tool's `kind`; a call with no kind counts as `other`.
**A question never folds.** A permission question, and its answer, stay their own row. A
question ends the run before it, so a deny is always on the screen.
**The view does not jump.** When a run folds above the rows the person is reading, the
scroll keeps those rows where they are.
*Done when* unit tests cover a fold when a note arrives, a fold at the turn's end, the
live run staying open, the failed count, another agent's rows not ending a run, a
question ending a run and never folding, and the `+a −d` count, a new file included; and a pty test shows a
click opening and folding a run, and a fold above the view not moving it.
**Decided 2026-10-09:** each run folds alone, so the agent's notes stay open and readable
without a click. A failed call does not stay open under its fold: the fold line says so,
in red.
**Amended 2026-10-29 (#391):** an open tool call has a neutral background, a completed
call pi's dark-green background and a failed call a dark-red background. Coloured empty
rows pad each block; uncoloured rows separate blocks and follow the last one. A bold `$`
starts every title, while `✓`, `✗` and the spinner keep status readable without colour.
The success colour has a 256-colour fallback. The piped screen is unchanged.
**Amended 2026-11-01 (#407):** behind an open pop-up, every background turns one dark
gray, so a block keeps its shape. The rest loses its colour and is dim, as before. With
`NO_COLOR` there is no background.

**M7-3 · Sidebar: harness, state mark, timer, changed files · M · needs M7-1**
An agent's row shows its colour, a state mark (`◐` busy, `?` asks, `!` stall, `⏸`
paused, `✕` killed, `◌` exited, `●` unread, `○` nothing new), the harness in dim text,
and the timer of a busy agent on the right. `★` stays for the orchestrator. `exited` and
`killed` stay apart (R46): a clean exit left its files and its memory together.
**A room row and the strip say why, too.** Today `roomMark` says why a room waits with
colour only: magenta for a question, yellow for a stall. A room row now shows its most
urgent agent's mark, `?` before `!`. Below 76 columns the sidebar is hidden, so the `»`
strip shows the same mark.
**Changed files.** Under the rooms, a block lists the files that the open thread's agent
changed. It reads `GET /rooms/:id/agents/:agentId/diff?against=base` (M4-6). `filesOf` in
`client/diff.ts` already finds each file, its path and a `new` or `deleted` tag; the tag
maps to `A` or `D`, and no tag maps to `M`. The route's `added` and `removed` count the
whole diff, so **the counts per file are new work** in `client/diff.ts`: the same rule as
`capDiff`, a `+` or `-` line inside a hunk, kept per file. `base`, not `head`:
`head` is only what is not committed, so the list would go empty when the agent commits.
It loads when the thread opens, after a file-related tool call completes or
`_client_wrote_file` arrives, and after each of that agent's turns ends or its harness
exits. In-turn signals share a 250 ms trailing debounce capped at 1 s from the first
signal, with one request in flight and at most one queued reload; message chunks never
load it. An agent that edits through its own shell with no file metadata produces no
in-turn signal; its turn-end load remains the reconciliation. Each line shows `M`, `A` or
`D`, the path and `+a −d`, and the block ends with
`+n more` when the rows run out. The route cuts its text at 512 KB, so a large diff can
lose files at its end; `n` comes from the route's `files` count, which is counted before
the cut, so the block never looks complete when it is not. The file the cut goes through
shows no counts, only its letter and path, because its counts would be too low. A click opens that file in the
side view (M4-6). A `409 no_diff` (no branch to compare with) shows no block.
*Done when* unit tests cover the row text at 26 columns, `exited` apart from `killed`, a
room row's mark and the strip's mark, the counts per file and the letter for each tag,
and `+n more` from `files` and no counts for the cut file when the text was cut; a fake-daemon test shows one diff call per turn end, an in-turn refresh from a file-related
tool completion and from `_client_wrote_file`, a 250 ms burst makes one request, a
continuous burst refreshes within its 1 s cap, none comes per chunk, and `against=base`;
and a pty test shows a click opening the file in the side view.
**Decided 2026-10-09:** the list reuses the diff route, so the daemon and the contract do
not change. A light route that returns only names and counts is the follow-up, if a large
diff makes the list slow.
**Decided at pickup 2026-11-01 (#406):** the in-turn trigger is a completed file-related
tool call (`edit`, `delete` or `move`, a diff, or a location on a call whose kind is
unlabelled) plus `_client_wrote_file`. Both feed one 250 ms trailing debounce capped at
1 s from the first signal, with one diff request in flight and at most one queued reload.
The open, turn-end and exit loads stay as final reconciliation.
**Amended 2026-10-22 (#332):** at 26 columns the harness on an agent's row was often cut,
and only the orchestrator's role showed, as `★`. The sidebar is now 32 columns, and an
agent takes two rows: the mark, name, `★` and timer, then `harness · role` dim under the
name. Two rows double the roster's height, so they hold only while the header, the rooms
and the agents' rows stay under 2/3 of the sidebar's height; past that, every agent takes
one row with the harness after the name, as before, and the last third stays for the
changed files. `NARROW` moves from 70 to 76, so the timeline keeps its 44 columns at the
edge. The row tests run at 32 columns. The two titles were dim and easy to miss: each is
now bold cyan inside a dim line, `── rooms ── «` and `── changed files ──`, the way the
transcript draws a heading, and an empty row comes before the changed files.

**M7-4 · Question box: short diff and number keys · S · needs nothing**
The title says who wants to do what, with `n of m` on the right (`client/questions.ts`).
The box shows up to six lines of the question's diff (M4-6), in colour, then
`… n more lines`; the `view diff` row opens the rest. A question with no diff shows no
preview. Each row gets a number: `1` deny, `2` allow, then `3` view diff. **A key only
moves the cursor; Enter answers.** `1` and `n` move to deny, `2` and `y` move to allow.
Deny stays first, so a stray Enter still says no (M4-3).
**Why no key answers alone.** The box opens by itself when the composer is empty
(`chat/tui/question.ts`). A person who starts to type "yes, and…" just as it opens
would allow a write with `y`. A stray `n` is no better: a denial is sticky. M4-3's
"letters do nothing" stays true for answers. There is no "always allow": an approval
covers one write.
**The side view keeps `y` and `n`.** In the diff view that `3 view diff` opens, `y` and `n`
answer at once today (`chat/tui/question.ts`, M4-6), and they stay. The race above needs
a box that opens by itself. The side view never does: it opens only from a deliberate
`view diff`, and it holds the keys until Esc or `ctrl+]`.
*Done when* tests cover `1` and `n` moving to deny, `2` and `y` moving to allow, any
other typed character moving to deny, no answer sent by any key but Enter in the box,
and `y` and `n` still answering in the side view.
**Decided at pickup 2026-10-13 (#247):** **no diff preview.** Six lines of a large change
can make it look safe. The `± <path> +a −d` line already gives the size, and `3 view diff`
opens the whole change in the side view. **Any other typed character moves the cursor
back to deny.** The race above has a second half: the person's Enter at the end of the
sentence answers, so `try it⏎` would allow, as `y` moved the cursor. Now the sentence
ends on deny, as it did before this story.

**M7-5 · Type to filter the `ctrl+o` menu · S · needs nothing**
The menu grows with each story. Typed letters filter it, with pi-tui's `fuzzyFilter` or
`SelectList.setFilter`. Each row shows its slash command on the right, so the person
learns it. The menu also lists an `open @name` row for each agent and an `open` row for
each room, because the sidebar can be hidden. Esc first clears the filter, then goes back.
`ctrl+o` stays the key: `ctrl+p` moves the row cursor (M4-2).
*Done when* tests cover the filter narrowing the rows, Enter running the top row, the Esc
order, and the slash command on each row.
**Decided at pickup 2026-10-29 (#248):** every pick list in the pop-up filters, with
`fuzzyFilter` over the label and the command. `setFilter` matches only the start of a
row's hidden value, so it is not used. The `open` rows mirror the sidebar, without the
view the person is on. An agent's rows show `/mode`, not `@name /mode`: in a
40-column box a long name pushed the command out (decided 2026-10-29).

**M7-6 · Plain transcript scrollbar · XS · needs nothing**
**Added 2026-10-21.** The transcript's `ScrollView` hides its built-in scrollbar today.
Set `scrollbar: "auto"` on the timeline, with a dim track and an inverse thumb. Leave
`scrollbarHideDelayMs` at pi-tui's default. `auto` paints over the last cell and hides
after the scroll, so the transcript's width and wrapping do not change. `always` would
take a column from every line and rewrap the transcript; it is not used. The built-in
bar already handles hover, thumb dragging and track-click jumping in `TuiAltScreen`, so
this story adds no drawing, mouse code or layout part.
**Verified 2026-10-21 against pi-tui 1.1.0:** the options are in
`dist/components/scroll-view.d.ts`; `auto` keeps the full width and the default hide delay
is 1000 ms (`getContentWidth()` and `scrollbarHideDelayMs` in
`dist/components/scroll-view.js`); the bar paints over the last cell (`paintScrollbar()`
in `dist/layout.js`); hover, drag and track click are in `dist/tui-alt-screen.js`
(`handleScrollbarMouseEvent()`).
*Done when* a pty test shows a page key or wheel paints the bar column. No test reaches
into pi-tui's option object or re-tests its drag, track click or hide timer; those belong
to the package and the version note above is what a bump must re-check. The #242 layout
test still passes.
**Decided 2026-10-21:** use pi-tui's bar as it is. A hand-drawn bar would duplicate
hover, drag and track-click behaviour that the package already tests.

**M7-7 · History rail with hover preview · M · needs M7-6, #323**
**Added 2026-10-21.** A two-column rail beside the timeline shows one mark per message
in the view: the same entries `ctrl+r` lists. Hovering a mark shows a short preview of
that message. The rail is not proportional; a long answer must not push a turn's mark
out of place. With more messages than rows, the marks window around the active one, and
at the bottom the window pins to the tail unless that would leave the active mark out.
The active mark is the last message whose model top is at or above the viewport top, so
it follows what the person is reading. It is a bold `●` in the terminal's default
foreground, while the other marks stay dim; there is no background highlight. M7-6's
proportional bar stays.
**The rows come from the virtual model.** `VirtualTranscriptModel` keeps the ordered
message items and a Fenwick tree of their heights (#323). A rail query reads that index
and `markTop()`; it does not build a `drawn` list, re-render children, sum rows per mark,
or walk `sent()` every frame. `jump()` uses the same top offsets. The index grows as
entries arrive, so a streamed answer or a width change moves the marks without a
timeline walk.
**Drawing and input.** Add the rail as a direct `HStack` sibling between the timeline and
the side view. Give it `basis: 2`, `shrink: 0` and a `visible` callback; no nested stack
and no `auto`. `placeSide()` keeps the pane last, so the order is sidebar/strip, timeline,
rail, pane. Click a mark to call the existing `jump(entry)`, and click `▲` or `▼` to jump
to the nearest message above or below the viewport. The rail is mouse-only because
`ctrl+r` already gives the same actions from the keyboard.
**Width is stable.** The two columns are reserved as soon as the view has two
messages, not when content outgrows the viewport, so a growing answer never changes the
transcript width. It is absent when the side view takes the timeline's place, when there
are fewer than two messages, below `NARROW` (76 columns, the repo's existing
threshold), or under three viewport rows (two chevrons and one mark are the minimum).
**Hover preview.** After about 150 ms of rest on a mark, show a non-capturing overlay
card to the left of the rail, clamped to the screen: up to two wrapped lines of the same
row the history list shows, with `…` when cut. `historyRow()` formats the row for both,
and `historyPreview()` wraps and cuts the card. Moving to another mark replaces the card;
leaving the rail, scrolling, switching views or hiding the rail closes it. The card never
takes focus or keys, and the rail still receives click and wheel events. pi-tui already
delivers `move` events to the side list's cursor (`chat/tui/pane.ts`), so a terminal that
sends none is a graceful fallback: no card, with the side history still available.
*Done when* unit tests cover mark order (the virtual model), the active mark, the sliding
window, tail preference with active-mark precedence when they conflict, the active mark's
bold-versus-dim style with and without `NO_COLOR`, hit mapping, the hide rules, the shared
history text cut to two lines, the card's screen clamp, and reserving the two columns
before content overflows; a component test shows a mark click and a chevron click calling
the right jump target, and shows the
preview only after the hover delay, replacing it on a mark change and hiding it on leave
or scroll without taking focus; the #242 layout test shows a numeric `basis`, `shrink: 0`
and a `visible` callback, and no nested `HStack`; and a pty test clicks a mark, sees that
message at the top, and sees the active mark move.
**Decided 2026-10-21:** marks are messages, not every transcript row, because
`ctrl+r` already defines the history the person can pick and a mark stays put while an
answer streams. The hover preview is part of this story, not a follow-up: a mark the
person cannot identify is not useful enough to justify the rail. The side history list
stays: it is the keyboard and narrow-screen route, and the rail is an overview.
**Amended 2026-10-26 (#362):** marks are the history's messages, not only the person's
own: the orchestrator's orders are in the list too. `messages(entries)` in `chat/view.ts`
is the selector, and `historyRow` formats the row — the rail reuses both, so the rail
and the list can never disagree. `historyPreview` wraps that row to two lines.
**Amended 2026-11-01 (#323):** the virtual transcript landed in #401. The old
`drawn`/`Transcript.rows` rail paragraph is replaced above; the rail must use the
virtual model's ordered message items and top offsets.
**Amended 2026-11-01:** the active mark wins when the tail-pinned window would omit it.
The active pip is bold in the terminal's default foreground; the other pips are dim.
No inverse background is used.

## M8 — Orchestrator

**Amended 2026-10-13 (#278):** the title no longer says "proposed". The stories were
decided on 2026-10-12, and the `M8_done` milestone tracks them.

**Added 2026-10-12.** People who run a room for each task tend to drive the same loop by
hand each time. This repository's own loop is: pick up an issue, build, commit, review
with a second agent, land the review, open the PR, answer two or three bot reviews,
merge. Most of the person's messages are one word. M8 adds an **orchestrator** that
drives such a loop by giving the work to other agents in the room, while the person only
decides. The loop is not kapelle's: **the person describes it in a loop recipe**, so the
same orchestrator serves any repository. Three spikes ran this repository's loop with a
throwaway skill and two scripts over the room API, and changed nothing in kapelle:
`docs/ORCHESTRATOR-SPIKES.md` has what they measured.

**Decided 2026-10-12** (a brainstorm with the person, after the spikes):

- **D1. The roles.** The person is the decision maker. The orchestrator is the team lead:
  it plans, gives work, reads reports and decides the next step. It never edits, builds,
  tests, commits, pushes or comments on a forge. It runs in `auto`, so this is the
  skill's promise, not a wall: accepted, like every rule in an agent's prompt. `dev` is
  the main engineer. There are
  one or more reviewers; the recipe says how many. In M8 they review one after the other,
  each from the last one's commits, because a fast-forward only moves in a straight line
  (M6-11a). Reviewers side by side need a merge (M6-6b, the backlog).
- **D2. Two drivers.** A worker follows an order from the person or from the
  orchestrator. The person may talk to any agent at any time. **No other agent sends
  orders:** a worker never messages another worker, and the daemon refuses a `from` that
  is not the orchestrator (M8-1). **A decision alone is not a
  "go":** a worker that hears "pick A" records it and waits for an order.
- **D3. The step board.** The orchestrator gives `dev` the plan of steps in its first
  message. `dev` ends every report with the board, each step marked done, running or not
  started, with the decisions it holds. The orchestrator reads the state from the board
  and never guesses. `dev` skips an order for a step its board shows done.
- **D4. A reply goes to the sender; the orchestrator gets a copy.** When a turn ends, its
  answer goes back to the participant that sent the message. When the person messages a
  worker, the orchestrator gets a labelled copy of the message and the answer. The
  daemon builds both from events; it still parses no message text (R43).
- **D5. The sender is information, not a control.** Each message records who sent it,
  and the timeline shows it. A turn the person starts runs in the worker's normal mode:
  a forced `safe` mode was rejected, because a worker could still obey the person, and
  `safe` holds neither pi nor opencode. The labels in the text (`[from …]`, `[reply …]`,
  `[copy]`) are information only: an agent could write a false one, and no fence depends
  on them.
- **D6. The orchestrator asks the person every choice.** It decides none alone, not even
  one inside the scope. Later it may learn the person's answers and decide more, one
  kind of choice at a time, with proof (M8-9 and the backlog).
- **D7. A light fence.** A stop button, a cap on the worker turns the orchestrator
  starts, and a bell when it waits for the person. The daemon writes an event and the
  chat screen rings its bell, as for a question; no desktop pop-up, as #50 decided for
  every room wait (`chat/tui.ts`). A room-scoped token, cost caps and a
  separate forge account for agents wait in the backlog, each with a trigger.
- **D8. An outside review, if the recipe has one.** A recipe may add a review by a
  service, such as a bot that answers a PR comment. The recipe names its trigger, the
  skill or words that answer it, and the most rounds (3 if it does not say). A round
  whose findings are all nits ends the review loop with no answer. An item the reviewer
  itself marks optional counts as a nit. A finding still open after the last round goes
  into the final report, with the offer "fix it without another review" (the path spike 3
  took).
- **D9. Protected paths need the person's yes.** The recipe may list paths or globs. The
  orchestrator stops when a plan names one, or when a worker's branch changes one the
  person has not approved yet. A recipe with no list has no such stop. This gate is not
  covered by D6: in spike 2 a change to permission code passed because `dev` did not
  call it a choice.
- **D10. Loop recipes.** A recipe is a Markdown file the person writes in their own words:
  the team and each worker's harness, the steps and the skill or words each one uses, the
  outside review (D8), the protected paths (D9), and rules for every worker. **Only the
  orchestrator reads it**, so kapelle has no recipe format and no validator. Recipes live
  in `<repo>/.kapelle/loops/<name>.md`, shared with the repository's team, and in
  `$XDG_CONFIG_HOME/kapelle/loops/<name>.md` (`~/.config` when it is unset, as for
  `docs/CONFIG.md`), the person's own for every repository. With the
  same name in both, the repository's wins. A **note** in the start command changes one
  run, and the note wins over the recipe; the file does not change.
  **Amended 2026-11-15 (M10-4, #464):** a third and last folder, the package's own
  `assets/loops/`, ships `starter`, so a repository with no recipe still has one. A
  recipe of the same name in either other folder wins.
- **D11. The plan, then "go".** The orchestrator's first turn joins the recipe and the
  note into one plan: the team, the steps, the review and the protected paths. It shows
  the plan and waits for the person's "go", so a wrong recipe or note costs no work.
- **D12. kapelle ships the orchestrator skill.** How to drive any recipe is kapelle's: one
  skill file in the package, generic and free of any repository's names. The start
  command sends it, the recipe, the task and the note as the orchestrator's first
  message, so every client sees what it was told (R23).

Four rules hold for every M8 story:

- **Through the daemon, in the timeline.** Agents never talk to each other directly.
  Every order, reply and copy is a line in the room's log, and the person sees it.
- **The daemon parses no message text** (R43). A reply and a copy are built from events:
  who sent the message, and the turn's own text. No kapelle code reads a recipe either.
- **The policy is still a filter, not a sandbox.** Nothing in M8 bounds a shell. An agent
  runs as the person's user, with the person's forge login, and can read the daemon's
  token file. The docs keep saying so.
- **No new runtime dependency.**

**The contract.** Everything under `/rooms` is stable since 1.8 (`docs/CLIENT-API.md`), so
each story that adds to it takes the next minor version, as M5 and M6 did: M8-1 (`from`),
M8-2 (`kind`, the reply and the copy), M8-3 (the `reviewer` role, R44), M8-6
(`POST /rooms/:id/stop`), M8-7 (`PATCH /rooms/:id`, `turn_cap`), M8-8
(`_client_orchestrator_waiting`) and M8-9 (`POST /rooms/:id/decisions`). Each one updates
`API_VERSION` and `docs/CLIENT-API.md` together.

**M8-1 · Who sent a message · S · needs nothing**
`POST /rooms/:id/agents/:agentId/messages` takes an optional `from`: the id of the room's
orchestrator (R44). `POST /rooms/:id/messages` takes none: it goes to the orchestrator,
and the orchestrator never sends to itself, so it keeps refusing `from` as an unknown
field (M5-3). No `from` means the person. There is
one operator and one token (K6), so the daemon trusts `from` as it trusts the rest of the
body. It refuses, with `400`, a `from` that is not the room's orchestrator, and a message
from the orchestrator to itself. Only the daemon sends a message from a worker: its
reply (M8-2).
`_client_user_message` and `_client_message_queued` carry `from` when a participant sent
the message. The harness gets one extra first line, `[from <name>]`, only when a
participant sent it, so a message with no such line is the person's. The log keeps the
text without that line. Both screens draw `po → dev` for a participant's message, and
`you → dev` as today. The contract gets a minor version.
*Done when* tests cover `from` on the nested route, both refusals, `from` refused as an
unknown field on the room-wide route, the log fields, the first line the harness gets (a
`mock-agent.mjs` path that echoes its prompt), and both screens' labels.
**Decided 2026-10-13 (#265):** a bad `from` is the new code `invalid_sender`, not
`invalid_request`, so a client can tell "a worker cannot give orders" from a bad body.
The `[from <name>]` line stays: the daemon does not need it, but the agent does (D2), and
M8-2's `[reply …]` and `[copy]` lines reuse it. The `remember` scenario is the path that
echoes a prompt.

**M8-2 · A reply to the sender, a copy to the orchestrator · M · needs M8-1**
When a turn ends and its message came `from` a participant, the daemon sends the turn's
answer to that participant as a new message. Its first line is `[reply from <name>]`,
with how the turn ended and its number of tool calls. The rest is the turn's answer: the
text after its last tool call, or the last text before it when that is empty. This is
the daemon's first text kept per turn for a room, so it is small on purpose: the text
since the last tool call and the last block before it, each cut at 64 KiB, and dropped
when the turn ends, is cancelled, or its harness exits or is killed. A run task already
keeps its text from the same events (`transcript` and `prose` in `core/run.ts`). When
the person messaged a worker, and the room has an orchestrator that is not that worker,
the orchestrator gets one copy when the turn ends: `[copy] you → <name>`, the person's
message, then the answer. **Amended 2026-10-23 (#333):** only when the orchestrator gave
that worker work: a message from it started one of the worker's turns. The room keeps
the sender's id as `orderedBy` in `room.json`, so a restart keeps it, and a new
orchestrator does not take over the old one's. So an orchestrator a person set by hand,
with no loop, wakes only for its own workers. **A reply or a copy never causes another
one:**
`_client_user_message` marks it with `kind: "reply"` or `kind: "copy"`, and a turn that
starts from one sends nothing when it ends. A reply and a copy carry `from` (the
worker), and their own first line takes the place of M8-1's. A turn that ends with an
error still sends its reply, with the error. A reply to a participant that was removed
is dropped, and the daemon's log says so. A cut answer says it was cut. Each queued
message gets its own reply, in order. **A reply or a copy is never refused for a full
queue:** it does not count toward R41's 16, because a dropped reply would stall the loop
with nobody waiting on anything. It cannot pile up: each one comes from one finished
turn. This replaces the spikes' `relay.sh`.
*Done when* tests with `mock-agent.mjs` cover a reply to the sender, a copy for a person's
message and nothing else, no reply from a reply's or a copy's turn, an error turn, a
removed sender, the cut, the buffer dropped on a cancel and an exit, a reply delivered
to a participant with 16 messages waiting, and the replies to three queued messages in
order.
**Decided 2026-10-15 (#266):** a cancelled turn still replies, with its first line only:
the orchestrator learns that its order was cut. A harness that exits during a turn
replies with its error, also with no text. M8-6's stop stays the one cut that sends
nothing. The log keeps a reply's and a copy's whole text, first line included: that line
holds the end, the tool calls and the cut, which no field carries, and the screens need
no change.
**Amended 2026-10-28 (#377):** the orchestrator read `cancelled` as "my order was cut"
and sent it again. Only the person cancels a turn that replies, so the reply and the
copy now say `cancelled by the person`. The orchestrator skill says: do not send the
order again, wait for the person.

**M8-3 · `kapelle room` for an orchestrator · S · needs M8-1**
`kapelle room info | add | send | ff | diff | remove`, from the spikes' `room.sh`; `add` and
`remove` match the screens' `/add` and `/remove`. **Each verb finds its room and its
sender from the folder it runs in.** The CLI does it, with no new route: git's common
directory of the checkout gives the main repository, `stateDirFor` gives its state
folder, and a checkout under `<state>/wt/<roomId>/<participantId>` names both ids. `GET
/rooms/:id` then confirms that the participant exists and owns that checkout. So `send`
sets `from` by itself, and no new environment variable is needed: the daemon strips every
`KAPELLE_*` variable from a harness (M2-8), because one could hold the token, and that
rule stays whole. `--room` and `--as` override. `send` takes the text from stdin or an
argument and returns at once.
`send`, `add`, `ff` and `remove` are the orchestrator's: from a worker's checkout, `send`
gets the daemon's `400` (D2), and the others give orders the loop never asks a worker
for. `info` and `diff` only read, so any participant may run them.
There is no `wait`, and no verb reads the stream: M8-2's reply is the answer. `info` shows,
for each busy worker, who sent the message it works on. The verbs use `client/daemon.ts`,
like every other daemon verb. R44's role list gains `reviewer`, a label like the others.
*Done when* CLI tests against a daemon with mock agents cover each verb, the room and the
sender found from a participant's checkout, a folder that is no checkout, `--room` and
`--as`, the `reviewer` role, and each refusal by its code.
**Decided 2026-10-22 (#267):** `info` reads who sent a busy worker's message from a new
participant field, `turnFrom`, not from the stream. The CLI refuses `add`, `ff` and
`remove` from a worker with `not_orchestrator`; the routes get no sender, because `from`
already names the source on a fast-forward. The folder check derives the room and
participant from the checkout path, requires the participant's recorded workspace inside
that checkout and the real cwd inside the same checkout, so the checkout root, the
workspace, and subfolders work; a renamed, moved, copied, or non-git folder is refused,
never guessed. `--room` from a participant's checkout must name that checkout's own room,
and the participant still sends; only from a folder that is no checkout does `--room`
send as the person (#334). `not_orchestrator` is the CLI's own code, not the daemon's.

**M8-4 · The orchestrator skill · M · needs M8-2, M8-3**
One Markdown file in the package, generic, from the spikes' skill and D1–D12. It says how
to drive any recipe:

- the plan from the recipe and the note, shown before any work, and the wait for "go"
  (D11);
- short turns: one order, one status line, then the turn ends; a worker waits for an
  outside reviewer inside its own turn, with a loop that checks first and sleeps inside
  (Claude Code refuses a command that starts with `sleep`);
- the step board (D3), and what to do with a reply, a copy and a message from the person;
- the stops: every choice (D6), a protected path (D9), a step that fails twice, a
  disagreement between `dev` and a reviewer, a worker that is `exited` or `killed`, an
  outside review that does not finish in its time, a refusal it cannot fix itself (a
  fast-forward's `agent_busy`, `not_fast_forward`, `dirty_worktree` or `no_branch`, and
  M8-7's `turn_cap`), and the hand-over;
- landing each reviewer's commits with `kapelle room ff`, one reviewer after the other
  (D1), then telling `dev` which commits moved in: its memory predates the move, and the
  daemon tells it nothing (M6-11a);
- the outside review rounds and the nit rule (D8);
- the final report: what each step did, the open findings, the number of commits;
- what every worker hears first: stay in your checkout, end each report with the board,
  then the recipe's own rules.

The file names no repository, harness, forge or skill of its own; every such name comes
from the recipe.
*Done when* the file has no name from this repository (a test greps for the list), and two
recorded runs with this repository's recipe pass, added to
`docs/ORCHESTRATOR-SPIKES.md`: one with no choice reaches the hand-over with only "go" from
the person, and one with a choice stops and goes on after the person answers `dev`
directly.
**Decided 2026-10-24 (#268):** the two runs need this repository's recipe before M8-5
exists, so this story writes `.kapelle/loops/fix-issue.md` too; #276 keeps only its two
skill changes. The runs start by hand, as the spikes did: `/add` the orchestrator in
`auto`, then one message that points it at the skill and the recipe. M8-5 only automates
that start. The skill is `assets/orchestrator.md`. A disagreement between `dev` and a reviewer is no
longer a stop: the reviewer is gone once its commits land, so `dev` decides each finding
alone. It rejects one that is not valid, reverts a wrong fix, and improves a weak one,
and it raises a point as a choice only when the person must decide. The skill calls
`dev` "the main developer", because the recipe names it.
**Decided 2026-10-25 (#268):** the first run passes when the orchestrator stops only for a
real choice. An outside review can raise a choice in any task, so no task can promise
none (`docs/ORCHESTRATOR-SPIKES.md`, run 1). No test checks the skill's prose: a grep
for a list of names cannot show that the skill is generic. **Amended 2026-11-03
(#422):** two tests do read the file, `tests/package.test.ts` and
`tests/loop-cli.test.ts`, so `AGENTS.md` runs the full gate for a change to it. The review of the skill checks that it names nothing from this
repository.

**M8-5 · `kapelle loop`: recipes and the start · S · needs M8-4**
`kapelle loop <recipe> <task> ["<note>"] [--agent <harness>] [--cwd dir]`, and `/loop`
in both screens. It finds the recipe (D10), opens a room titled `<recipe>-<task>`, adds
the orchestrator in `auto` (`--agent`, claude by default; the recipe is not read by
kapelle, so its harness is a flag), and sends the first message: the skill, the recipe,
the task and the note (D12). `kapelle loop list` shows each recipe, where it lives, and
which one wins a name. A missing recipe is refused by name, with the folders it looked
in.
*Done when* tests cover the lookup order, the list, a missing recipe, the room's title, the
first message's four parts in order, `--agent`, and `/loop` in both screens.

**M8-6 · Stop a room's work · S · needs M8-2**
`POST /rooms/:id/stop` drops every queue and cancels every live turn in the room in one
call, like the cancel for one participant. The turns it cuts send no reply and no copy,
or the orchestrator would wake up and go on. The room stays `active`. Both screens get
`/stop`.
*Done when* tests cover the dropped queues, the cancelled turns, no reply or copy from a
cut turn, the room still `active`, and the command in both screens.

**M8-7 · A cap on the orchestrator's worker turns · S · needs M8-2**
A project config key, `orchestratorTurnCap`, 40 by default; spike 3 used 12. `POST
/rooms` already reads the project config for the room's watchdog limits (`stallLimits`),
so the key joins that read. Like every project key, it gets a `KAPELLE_*` twin and a row
in `docs/CONFIG.md`, and the unknown-key message lists it. The daemon counts each message
`from` the orchestrator. At the cap it refuses the next one with `429` `turn_cap` and
writes `_client_turn_cap_reached`, and the chat screen rings its bell (D7). The person
raises the cap for one room with a new route, `PATCH /rooms/:id {"turnCap": n}`, or `/cap
<n>` in a screen. The count is saved with the room, so a restart keeps it. A message from
the person never counts.
*Done when* tests cover the key and its twin, the count, the refusal, the event, the
screen's bell, the new route, a raised cap, the count after a restart, and a person's
message not counted.

**M8-8 · A bell when the orchestrator waits for the person · S · needs M8-2**
The orchestrator waits for the person when its turn has ended, no worker is busy with a
message from it, and no reply or copy is queued for it. Then the daemon writes
`_client_orchestrator_waiting`. The chat screen rings its bell, as for a question (M4-4),
with no desktop pop-up (D7), and the sidebar marks the room as waiting for the person
(M7-3). The daemon rings nothing itself: it has no terminal.
*Done when* tests cover each of the three conditions, the event, no event while a worker
works on the orchestrator's order, the screen's bell, and the room's mark.

**M8-9 · The decision log · S · needs M8-3, M8-4**
At each stop for a choice, the orchestrator records the question, the options, the
person's answer and who it came from, also when the answer came in a copy. It writes
nothing itself: `kapelle room decide`, a verb this story adds to M8-3's, sends the entry
to a new route, `POST /rooms/:id/decisions`, and the daemon appends one line to
`decisions.jsonl` in the repository's state folder (`stateDirFor`). Each entry has a
`kind` from a short list in the skill: scope, behaviour, protected path, review, other.
In M8 the log is only written, never acted on: the backlog holds the step where the
orchestrator learns from it (D6).
*Done when* tests cover the verb, the route and the file's format, and the skill records
each stop.

**Found by the spikes, outside M8.** Three changes the spikes asked for are not about the
orchestrator, so each is its own issue:

- **Linked paths in a new worktree.** A project config list, such as `["node_modules"]`,
  that the daemon links from the main checkout into each new worktree, for rooms and
  runs. No command runs: `.kapelle/config.json` is the one file kapelle reads from a
  repository, and a cloned repository must not start a process through it. Every worker
  in the spikes linked `node_modules` by hand.
- **This repository's full suite from a long path.** A pty test in
  the `tests/chat-tui*.test.ts` files clips the mock agent's command at 100 or 120 columns, so the
  suite fails from a room worktree.
- **This repository's own loop.** Its recipe, `.kapelle/loops/fix-issue.md`, with a
  worker rule to run the full suite once per code change (it ran three times on
  unchanged code in spike 1). **Amended 2026-10-24:** M8-4 writes the recipe (#268),
  because its runs need it first. Two changes to its skills stay here: `review-local`
  asks the person nothing the loop decides, and names the branch's commit, not its
  snapshot's; `pickup-issue` posts its scope comment before the build starts.

---

## M9 — First release

**Added 2026-10-15.** M9 holds the work that prepares the first release. Its end point is
that release. It is a placeholder: only the stories below are planned now, and more join
it later. The `M9_done` milestone tracks them.

The first stories make the first start easy. A person installs kapelle and types
`kapelle`. Kapelle starts its daemon, finds the agents that are installed, says what is
missing, and learns each agent's models. After that first start, the person is not asked
again.

**Decided 2026-10-15** (with the person, after the measurement in `FINDINGS.md` §Models
and login):

- **D1. One command.** `kapelle` alone opens the chat, and starts the daemon first when
  none runs. Leaving the chat leaves the daemon running.
- **D2. Only tested agents.** The registry keeps only harnesses with a `measured` half.
  Any other ACP agent still starts with `--cmd`, with today's "not verified" notice.
- **D3. No model list in the code.** Each harness sends its own list in `session/new`.
  pi's list is the person's own pi setup.
- **D4. A full check once, a saved result after.** The first start runs a check session
  for each agent found, and saves the result. Later starts read the saved result, and
  each real session keeps it fresh at no cost.
- **D5. The person picks the model when an agent joins, and can change it during a
  chat.**
- **D6. Kapelle never installs and never logs in.** It shows the command; the person runs
  it. This is the rule that kapelle never touches a key. For the same reason, no story
  calls `providers/set` (`FINDINGS.md` §Models and login).
  **Amended 2026-10-22 (#298):** kapelle may install an agent's ACP wrapper, and only the
  ones the person checks (M9-3b). It still never installs a main program, and never logs
  in.

**The user state folder.** M9-2, M9-3 and M9-4 each keep a file in
`$XDG_STATE_HOME/kapelle`. `stateDir()` in `core/runtime.ts` is private today. The first
of them to land exports it, so no story copies its XDG rules.

**M9-1 · More tested agents · M · needs nothing**
Add more ACP agents and measure each one. Candidates are on the ACP site's list of
agents, such as Codex (through an adapter), Qwen Code, goose and Kimi CLI. The pickup
picks the list with the person. For each new agent, fill the fields `MeasuredLabels`
names (`protocol/registry.ts`) as §pi-acp did, with a `modeMap` only where the harness
has real safety modes: pi has none, and its entry has no `modeMap`. Add its row to
§Models and login, and record its main program, its ACP program and its install command.
**Measure the four entries again too** (opencode, pi, claude, copilot) on the versions
installed now, and update their `measuredOn`. All four are older than the versions
§Models and login ran on, so without this, M9-3 warns about every agent at the first
start. Remove each entry that is still not measured at the end, `omp` today. `gemini`
goes too, unless this story measures Gemini CLI as one of its new agents. Update the docs
and tests that name a removed entry.
The person installs and logs in to each agent: a measurement needs a real login.
*Done when* every registry entry has a `measured` half on the version installed here,
`FINDINGS.md` has a section for each new agent, and `npm run test` passes.

**M9-2 · `kapelle` alone starts everything · M · needs nothing**
`kapelle` with no arguments opens the chat, as `kapelle chat` does. Today it prints the
help and exits 1 (`cli.ts`); after this story, `kapelle --help` is the way to the help.
When no daemon answers, `kapelle` first starts one in the background and waits until
`daemon.json` is ready. The daemon runs in its own session, cut off from the terminal, so
closing the terminal does not stop it. Its output goes to a log file in the user state
folder, and the last log is kept beside it. A second `kapelle` that starts at the same
time waits for the first one's daemon; it does not fail on the daemon's lock
(`daemon.ts`). `/leave` and ctrl+c end the chat only, as today. A new verb, `kapelle
daemon stop`, sends SIGTERM to the pid in `daemon.json` and waits until the daemon is
gone; the daemon already pauses its rooms on SIGTERM. When the daemon's API version does
not match, the message names `kapelle daemon stop`. `kapelle "<prompt>"` does not change.
The help in `cli.ts` and the commands in `AGENTS.md` get the bare `kapelle` and `daemon
stop`.
*Done when* tests cover: no daemon, so one starts and the chat opens; a running daemon, so
no second one; two `kapelle` at the same time, so one daemon; the daemon in its own
session; the log file, and the last one kept; `/leave` with the daemon still running;
`daemon stop`; and the version message.

**M9-3 · Find the installed agents · M · needs M9-1, M9-2**
For each registry entry, look for its main program on `PATH` first, then its ACP program,
and read both versions without starting a session. Each agent gets one state: ready
(both found); main program only, with the install command for the ACP program (for
example `npm i -g @agentclientprotocol/claude-agent-acp`); or not installed (anything
else). opencode, copilot and kimi are their own ACP program. An ACP program whose
version is not `measuredOn.version` gets a warning line. `measuredOn` describes the ACP
program, so the main program's version is shown and never compared. The ACP version
comes from `--version`; pi-acp has no such flag, so its version comes from its own
`package.json`. The registry entry gains the main program's name and the install
command. The result is saved in the user state folder.
A new verb, `kapelle setup`, runs it again, and M9-4's check after it. It also runs at the
first start, and when the saved result is missing. The chat screen shows it at the first
start, with each command to run. The help in `cli.ts` and the commands in `AGENTS.md` get
`kapelle setup`.
**Decided 2026-10-15:** the daemon finds the agents, not the CLI. The daemon's `PATH` is
the one that counts, because the daemon starts the agents. The result goes on the
existing experimental route `GET /harnesses` (M4-5), so it needs no version step;
`docs/CLIENT-API.md` names this story in that route's row.
**Decided 2026-10-22 (#298):** the daemon owns the state. The saved result has
`checkedAt` and a `done` flag. Only the person sets `done`, with "done" in the chat's
setup list (`POST /harnesses/done`); closing the chat does not. The chat shows the list
at start until `done`, and always when no agent is ready. A not-installed agent shows in
grey, with no install command. A new chat command, `/setup`, opens the list at any time.
The list finds again each time it opens (`POST /harnesses`), so it has no "check again".
`kapelle setup` prints the list and does not set `done`. The routes stay experimental;
M9-8 makes them stable. No install here: M9-3b adds it.
*Done when* tests with a fake `PATH` cover each state, the version warning (pi-acp's from
`package.json` too), the saved result and its `done` flag, both new routes, `/setup` in
both screens, the list at start (shown before `done`, hidden after, shown with no agent
ready), `kapelle setup`, and the routes' new fields in `docs/CLIENT-API.md`.

**M9-3b · Install the ACP wrappers from the chat · M · needs M9-3**
Added 2026-10-22 (#298). In the setup list, each "main program only" agent gets a check
box, and the list gets a "setup" button. The chat sends the checked agent ids to a new
route, `POST /harnesses/install`, and never a command. The daemon takes each command from
its registry, runs it, and streams the output to the chat. The daemon runs it, not the
chat, so a chat on another machine than the daemon installs in the right place. The
command pins the measured version (for example `npm i -g pi-acp@0.0.34`), so no version
warning follows the install. When the install fails, for example because it needs
`sudo`, the chat shows the error and the command for the person to run. After the
install, the daemon finds the agents again. `AGENTS.md` gets the rule for this new
subprocess: npm, with a command from the registry only.
*Done when* tests cover the check boxes, the route (ids only: a command string or an
unknown id is refused), the streamed output, a failed install, the pinned version, and
the find after the install.

**M9-4 · Check the login and save the models · M · needs M9-3**
For each agent M9-3 found ready, and only those, start a check session: `initialize` and
`session/new` in a new temporary folder, with no prompt, so no tokens. All agents start at
the same time, each with a time limit. Save, for each agent: its model list and current
model (the `configOptions` entry with `category: "model"`), its login state and its
version. Then delete the session when the agent can (`sessionCapabilities.delete`).
The login state comes from each agent's own signal (§Models and login): pi's `-32000` on
`session/new`; claude's `_auth/status_update` with `kind: "none"`; none needed for
opencode. A logged-out agent gets the agent's own login hint. Never keep claude's account
fields (e-mail, organisation).
**claude's signal needs a new path in `protocol/agent.ts`.** `#onNotification` drops every
notification that is not `session/update`, and `#handleRequest` refuses every other
request. `AcpAgent` gains a path for this one vendor notification, and hands the auth
status to its caller directly. It is not a `_client_*` event and never reaches the room
log or `render.ts`.
The check runs at the first start, when an agent's version changed, when a ready agent has
no saved list, and on `kapelle setup`. Each real `session/new` in a room also updates that
agent's saved list. The check runs in a temporary folder, so a project's own settings (pi
and opencode read them) show only when a real session starts there.
**Decided 2026-10-15:** copilot gives no login signal, so its state is `unknown`, with the
hint `copilot login`.
**M9-4b (#379, 2026-10-30):** a room's `session/load` gave no login state, because a load
logged out was not measured. It is now (§Models and login): only codex and kimi refuse it,
with `-32000`, so a load that works is `ok` for those two only (`loadNeedsLogin`).
*Done when* tests with `mock-agent.mjs` scenarios cover a model list, a `-32000`, an auth
status of `none` through the new `AcpAgent` path, a time-out, the delete, the saved file,
each trigger, and the update from a real session.

**M9-5 · Pick the model when an agent joins · M · needs M9-4**
`POST /rooms` and `POST /rooms/:id/agents` take an optional `model`. `/new` and `/add`
take `--model <id>`, and the form shows the saved list for the chosen agent, or a text
field when there is none. `protocol/types.ts` gains the request and reply types of
`session/set_config_option`, and `AcpAgent` a method that sends it; nothing sends it
today. After `session/new`, the room (`core/room.ts`) sends it for the model option,
before the first turn, in the same place it sends the mode. The participant keeps its
model. A model the agent refuses gets kapelle's own message, because pi and claude answer
only `Internal error`. First measure whether the model stays after `session/load`; if it
does not, send it again after a load, as for the mode. The contract gets a minor version.
*Done when* tests cover the field on both routes, the form's list and its text field, the
set before the first turn, a refused model, the model after a revive, and the new field
in `docs/CLIENT-API.md`.
**Decided 2026-10-29 (#300):** a refused model, or an agent with no model option, never
fails the join or a revive. The agent keeps its session on the model it chose, a notice
says so, and the status line shows the model in use; M9-6 then changes it. The model is
not measured after `session/load`: the room sends it again after every start, as the mode,
so the answer does not matter. `kapelle room add` gets no `--model` here: a later story
adds it, and its CLI must fail loudly on a refused model, since an orchestrator may give
the worker its work at once.

**M9-5b · `kapelle room add --model` fails loudly · S · needs M9-5**
`kapelle room add` takes `--model <id>` and sends it as `model`. When the participant in
the reply is not on that model, for any reason, the CLI prints an error and exits 1. The
agent stays in the room, as M9-5 decided. The error names the agent, the model asked for,
the model in use or none, and `kapelle room remove <name>`. A `--model` with no value, or
an empty one, is a usage error. `assets/orchestrator.md` says: when `room add` exits
nonzero, send the worker no work.
*Done when* tests through the real CLI against `mock-agent.mjs` cover an accepted model, a
refused one, a set with no answer, a swapped one, an agent with no model option, and a
missing or empty value.
**Decided 2026-10-30 (#392):** the CLI uses the same check as the screens (`notOn`); the
next step names only `kapelle room remove`. M9-6 adds no CLI verb to change a model
(decided 2026-10-30, #301), so that stays the next step.

**M9-5c · `kapelle loop --model` and `/loop --model` · S · needs M9-5b**
`kapelle loop` and `/loop` take `--model <id>` for the orchestrator, and `loopCommand`
puts it on its entry in `POST /rooms`. A loop sends its start at once, so after
`POST /rooms`, `runCommand` checks the model with `modelConfirmed`. When the orchestrator
is not on that model, for any reason, it sends no start and refuses: the error names the
room, the model asked for, the model in use or none, and `kapelle chat dismiss <roomId>`.
`kapelle loop` exits 1. A `--model` with no value, or an empty one, is a usage error, and
no room opens.
*Done when* tests through the real CLI against `mock-agent.mjs` cover an accepted model, a
refused one, a set with no answer, a swapped one, an agent with no model option, and a
missing or empty value; and a unit test covers `/loop … --model`.
**Decided 2026-11-11 (#432):** the room stays when the model does not land, as M9-5b
keeps the agent, so the person can read its notice. The CLI does not check the saved model
list before `POST /rooms`, as M9's D3 says: only the harness can confirm a model.

**M9-5d · Add a pop-up form for `/loop` · S · needs M9-5c**
Added 2026-11-11 (#458). The ctrl+o menu gets "loop …", and bare `/loop` opens the
same form as bare `/new` and `/add`. Its form reuses the new-room folder, harness,
command and model rows. The recipe row reads `listRecipes` for the
folder in the form each time it opens. Submission builds `loopCommand`, so the form, typed
`/loop` and `kapelle loop` send the same command. A refusal keeps the form and its values,
including the model refusal from M9-5c.
*Done when* bare `/loop` opens the form; the recipe list follows a changed folder; a
blank task is refused without a request; a folder with no recipes shows "no recipes" and
cannot start; a unit test compares
the filled form with typed `/loop`; and the model reaches the orchestrator's entry.
**Decided at pickup 2026-11-11 (#458):** the rows are folder, recipe, task, note, harness,
command, model, start. With no recipes, the refusal names the searched recipe folders as
plain text; there are no folder links. Bare `/loop` opens the form, as bare `/new` and
`/add` do. Writing or editing a recipe and choosing workers' models stay out of scope.
**Amended 2026-11-15 (M10-4, #464):** the package now ships `starter` in the last recipe
folder (D10, as amended), so the recipe list is never empty. The "no recipes"
state and its refusal stay as a guard, for an install that lost `assets/loops/`; no
test reaches them now.

**M9-6 · Change the model during a chat · S · needs M9-5**
`PATCH /rooms/:id/agents/:agentId` takes `model`, as it takes `mode` today. `@name /model`
shows the running agent's live list and `@name /model <id>` picks one, in both screens.
The room sends the change before the participant's next turn, never during a turn. The
reply to `session/set_config_option` updates the saved current model only. It must not
replace the saved options: copilot's reply left out one of the options its `session/new`
sent (§Models and login). The contract gets a minor version.
*Done when* tests cover the route, the command in both screens, a change while the agent
is busy (sent before its next turn), a refused model, and a reply with fewer options that
leaves the saved options as they were.
**Decided 2026-10-30 (#301):** a change is the same `session/set_config_option` and the
same reply as at a join (M9-5), so it needs no new measurement. The #387 review asked
whether a harness reports the switch only in `config_option_update`; such a harness
would already show a false notice at a join, and none did. codex and kimi were never
measured on a set, at a join either. An idle harness gets the change at once, and the
`PATCH` reply shows the model in use; a busy one gets it before its next turn. A change
the harness took leaves no notice, since notices are warnings; the status line shows it.
Only a model the harness took is sent again at a revive. `room.json` keeps a change not
yet sent, so a pause or a restart does not drop it (#398 review). The live list is the
participant's `models`. No `kapelle room` verb changes a model.

**M9-9 · Pick the thinking level · L · needs M9-6**
(#487) Added 2026-11-15. All six agents offer a thinking level on the models measured: a
`configOptions` entry with `category: "thought_level"` (`FINDINGS.md` §Thinking level).
The person picks it as they pick the model. An agent takes an optional `thoughtLevel`,
in `POST /rooms/:id/agents` and in each entry of `POST /rooms`'s `agents`, and
`PATCH /rooms/:id/agents/:agentId` takes it too. `@name /level` shows the running agent's
live list, and `@name /level <id>` picks one, in both screens. Their lines copy the shape
of `/model`: `modelLines` for the list, `modelChanged` for a change's outcome
(`client/command.ts`). The room sends it with
`session/set_config_option`, before the participant's next turn, never during a turn, as
M9-6 does for the model. The contract gets a minor version.

The screens read the level as they read the model, so these change too:

- **The participant DTO** gets the level in use and the live level list, beside `model`
  and `models` (`client/contract.ts`). Unlike `models`, the level list changes on every
  model change (rule 2).
- **`_client_participant_changed`** carries the level in use, as it carries the model.
- **`ParticipantRecord` in `room.json`** keeps the level asked for and a pending one, as
  `model` and `pendingModel`, so a change while the agent is busy survives a restart.

Seven rules come from the measurement:

1. **Send only a level from the participant's current list.** The daemon checks it, not
   only the screens, so every client of the contract is covered: pi and copilot take a bad
   value with no error and change the level. This is the opposite of `model`, which "the
   harness checks, not the daemon" (`docs/CLIENT-API.md`). With a live session, `PATCH`
   refuses an unlisted level with `400` `invalid_request` and sends nothing. With no
   session yet (a join, or a participant with no harness), the daemon checks once the
   session is up and the model is set: an unlisted level is then not sent, and a notice
   says so, as rule 4. A join never fails for it. The list was flat on all six; a grouped
   one is made flat, as `modelsOf` does for models.
2. **The list belongs to the model.** After a model change, take the level and its list
   from the reply, and keep neither old one. A reply with no level option means the new
   model has none, and rule 7 applies. This differs from M9-6, where the model list stays
   as `session/new` sent it, because a reply can leave an option out: here the measured
   replies left the level out only on a model with none. A level the new model does not
   allow moves to another level, or is kept by kimi though the model does not offer it.
3. **Send the level after the model**, at every start, every load, and in a `PATCH` that
   carries both. opencode resets the level on every change to a different model, so a
   level sent first is lost. The "model goes last" sentence of `PATCH` (`daemon.ts`,
   `docs/CLIENT-API.md`) becomes "the model, then the level, go last".
4. **A refused level is a notice, not a failure**, as M9-6 does for a refused model. The
   harness stays on the level it had. A listed level can still be refused: copilot refused
   `xhigh` on its start model once, and kimi refuses a level its own reply listed.
5. **Send the level again after every load**, in the order of rule 3, as the model and the
   mode. The load was not measured on four agents, so the answer must not matter. Two
   cases, as for the model (`core/room.ts`): the level asked at the join is sent again at
   every revive, also after a refusal, since another model may allow it. A change during
   a chat replaces it only when the harness took it; a refused change is not sent again.
6. **On pi, a level is not a mode.** A level set also sends `current_mode_update`, but pi
   has no `modeMap` on purpose. The level leaves the saved mode and the status line's mode
   alone, and does not quiet the no-safety-mode or never-asks notices.
7. **An agent or a model with no level option** never fails a join or a revive. A notice
   says so, as M9-5 does for the model. Measured: claude's `claude-haiku-4-5-20251001`,
   and copilot's `auto` and `claude-haiku-4.5`.

**Gap:** the join form. `checks.json` saves no level today (`AgentCheck` in
`core/check.ts`), so a form has no list to show before the session starts. Decide at
pickup: the check saves the start model's level list as M9-4 saves the models (this adds
`AgentCheck`, its merge, the real-session save, `GET /harnesses` and `client/setup.ts`
to the story), or the form shows a text field, or the level is picked only during a chat.
**Gap:** a level lost on a model change. opencode resets the level on every change to a
different model, and others move a level the new model does not allow. Decide at pickup:
the room sends the person's level again when the new list holds it, or a notice says the
level moved.
*Done when* tests cover the field on both routes and in `PATCH`, `/level` in both screens,
the DTO's level and list, the level on `_client_participant_changed`, a change while the
agent is busy that survives a restart, an unlisted level refused by `PATCH` with `400`
`invalid_request` and no request to the harness, an unlisted level at a join that is not
sent and leaves a notice, a listed level the harness refuses, the list and level read
again after a model change, a reply with no level option, the level sent after the model
at a start, a load and a `PATCH` with both, the decision on a level lost on a model
change, a join level sent again at a revive after a refusal, a refused change during a
chat not sent again, a pi level that changes no mode, an agent with no level option, and
the new fields and the refusal in `docs/CLIENT-API.md`.
**Decided at pickup 2026-11-17 (#501):** the join form has no level row, and `/new` and
`/add` take no `--level`. The API still takes `thoughtLevel` at a join; on screen, the
person uses `@name /level`, which shows the true list. A model change during a chat
sends no level: once the harness took the model, the level asked for becomes the one in
use, moved or not, so a revive does not bring an old one back, and when it moved the
level, a notice says so (#508 review 2: first only a moved level was saved). A `PATCH` with
both still sends the level after the model. A model change that waits for a start is
part of that start. Rule 5 is narrowed: after a start or a load, and after the model,
the room sends the level asked for only when the harness reports another. A load can
lose it: pi's level is its mode, and §Mode after load saw that change. The load was not
measured again. No `kapelle room` verb takes a level; `kapelle room add --level` may
follow, as M9-5b did for the model.

**M9-9b · `kapelle room add --level` fails loudly · S · needs M9-9**
(#509) Added 2026-11-19. `kapelle room add` takes `--level <id>` and sends it as
`thoughtLevel`. The CLI checks no list: the daemon checks it against the model's list.
After the add, the CLI compares the requested level with the participant's
`thoughtLevel`; with `--model` too, the model check comes first. A mismatch prints an
error and exits 1, but the agent stays in the room. The error names the agent, the level
asked for, the level in use or none, and `kapelle room remove <name>`. Without `--level`,
nothing changes. A missing or empty value is a usage error, and no request is sent.
*Done when* tests through the real CLI against `mock-agent.mjs --scenario levels` cover
`thoughtLevel` alone and with `model`; the recorded model-then-level order before the
first turn; an unlisted level, a listed level the harness refuses, and a model with no
level option; model-error precedence; and missing or empty values that add nobody. The
`room` usage, `AGENTS.md`, and `assets/orchestrator.md` name the flag and the stop rule.
**Decided at pickup 2026-11-19 (#509):** no `kapelle room` verb changes a level during a
chat; the person uses `@name /level`, as M9-6 decided for the model.

**M9-7 · kapelle runs after an npm install · M · needs nothing**
A person installs kapelle with `npm install -g kapelle` and types `kapelle`. The name is
free on npm today (`npm view kapelle` answers 404, 2026-10-15). This story makes the
package; M9-8 publishes it.
**The blocker: Node does not run a `.ts` file inside `node_modules`.** Measured
2026-10-15 on Node v24.18.0: a `.ts` file under a `node_modules` folder stops with
`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`. A global install puts every kapelle file
under `node_modules`, so `kapelle` fails at start, even though it works in a checkout.
**Decided 2026-10-15: build `.js` files only when the package is made.** A `prepack`
script runs `tsc -p tsconfig.build.json`. npm runs `prepack` before each `npm pack`
(`--dry-run` too) and `npm publish`. Work in a checkout does not change: it still runs
the `.ts` files with no build step.
Measured 2026-10-15 with `tsc` 7.0.2: the build passes; `cli.js` keeps its `#!` line;
the dynamic `import("./chat.ts")` and `import("./daemon.ts")` become `.js`; and
`node node_modules/kapelle/cli.js --help` runs.
**How other TypeScript CLIs ship** (their npm packages, read 2026-10-15). None ships
`.ts`. Three ways:

- A program file per system type, picked by `optionalDependencies`, with no Node needed:
  opencode, claude-code, codex, copilot, TypeScript 7. Their `curl | sh` installs fetch
  that file.
- A bundle: gemini-cli and qwen-code, with no runtime dependencies; the new pi
  (`@earendil-works/pi-coding-agent`), whose `bin` is `dist/bundle/cli.js`.
- Plain `tsc` output, one `.js` per `.ts`: the old pi (`@mariozechner/pi-coding-agent`,
  `bin` `dist/cli.js`) and claude-agent-acp.

**Why `tsc`:** it is already a dev dependency, so no new tool; a stack trace names the
same file and line as the source; and kapelle has three runtime dependencies, so a bundle
gains little. A program file per system type is about 100 MB each and needs a build per
system, and kapelle's users run Node already (claude-agent-acp, pi and gemini are npm
packages). "Run from a git clone" is not a release.
**Change to a bundle if `kapelle` starts too slowly after an npm install**, as pi did.
The bundler then replaces `tsc` in `prepack`.
**Decided 2026-10-15: the build goes to `dist/`, not beside the sources.** One named line
in `.gitignore` (`dist/`), as that file's comment asks, and no glob that could hide a
real `.js` file. `bin` becomes `./dist/cli.js`.
**The checkout's own install** (decided at pickup, 2026-10-31: A). Before this
change, `README.md` said `npm install`, then `npm link`. npm runs `prepack` on `npm pack`
and `npm publish` only, not on `npm install`. So after this story, a fresh clone has no `dist/`, and `npm link` puts a
`kapelle` on `PATH` that points at a file that does not exist. Three answers:

- A. `README.md` drops `npm link` for `node cli.ts`, with a shell alias for the short
  name. No build step, and the live code runs. **Chosen 2026-10-31.**
- B. A `build` script, and `README.md` says `npm install && npm run build && npm link`.
  The linked `kapelle` then runs `dist/`, which is out of date after each edit until the
  next build. `AGENTS.md`'s commands get `npm run build`.
- C. `prepare` in place of `prepack`. It builds on every `npm install`, which breaks
  `AGENTS.md`'s "no build step" for a checkout.

**What changes:**

1. `tsconfig.build.json` extends `tsconfig.json`. It sets `outDir: "dist"`,
   `rewriteRelativeImportExtensions: true` and `noEmit: false`, and keeps the inherited
   `allowImportingTsExtensions`. It excludes `**/tests/**`, `integration/**`, `dist/**`
   and `node_modules`. `tsconfig.json`'s `include` takes every `.ts`, and `node --test`
   runs any `*.test.js` it finds, so a test built into `dist/` would run twice.
   Measured 2026-10-16 with this file: the build exits 0, and `dist/` holds no
   `*.test.js`.
2. `package.json`: remove `"private": true`; `bin` is `./dist/cli.js`; `files` is
   `["dist"]` (npm adds `README.md`, `LICENSE` and `package.json` by itself); add
   `repository` and the `prepack` script.
   **`files` wins over `.gitignore` when npm packs.** That is why the ignored `dist/` is
   in the package. It is also why a wrong `files` list ships the wrong files with no
   warning, so the test below checks the list. `prepack` also copies
   `assets/orchestrator.md` to `dist/assets/`, where the compiled loop code reads it.
3. `.gitignore` gets `dist/`. `cli.ts` also chooses `daemon.js` when it runs from
   `dist/`; the bare command starts that file, while a checkout still starts `daemon.ts`.
   `biome.json`'s `files.includes` gets `!dist`: biome does
   not read `.gitignore` here (no `vcs` block), so without it `npx biome check --write .`
   formats and lints the build. Measured 2026-10-16: with `!dist`, a badly formatted
   `dist/bad.js` gives no finding, and biome names `!dist` as its own form for a folder
   (it warns on `!dist/**`). `tsc` reads `.ts` only. knip needs no change: measured
   2026-10-16 with `bin` at `./dist/cli.js` and no `dist/`, `npm run knip` exits 0,
   because `cli.ts!` stays its entry.
4. `kapelle --version` prints the version from `package.json`, for bug reports. Today
   nothing reads `package.json` at run time. The path differs: `./package.json` from
   `cli.ts` in a checkout, `../package.json` from `dist/cli.js`. **Decided 2026-10-16:**
   read `package.json` beside the running file, and if it is not there, one folder up.
   npm always packs `package.json`, so the second path is there in the package.
   **Amended 2026-11-01 (review, #306):** `--version` prints only when there is no
   prompt, verb, or `--file`. A version token beside a prompt or verb is a usage
   error, so a stray token cannot start a harness. A version token after a
   value-taking flag is that flag's missing-value error.
5. Docs. `AGENTS.md`: the "no build step" lines get "except when the package is made";
   the "do not rename to `agent-team`" rule loses its `private: true stays` half.
   `docs/PROJECT-PLAN.md`: the same "no build step" line. M1c-5 in this file: its
   "`private: true` is kept" gets "superseded by M9-7". `README.md` already says
   Windows is not supported; it gets the `npm install -g kapelle` block, and the note
   that npm refuses the install on Windows (`EBADPLATFORM`), because `package.json`
   has `"os"`.

*Done when* a test, with no network and no global install: runs `npm pack
--pack-destination <tmp>`; unpacks the `.tgz` into `<tmp>/node_modules/kapelle`; links
the checkout's `node_modules` for the three runtime dependencies; runs `node
<tmp>/node_modules/kapelle/dist/cli.js --help` and checks the help text (M9-2 has
since made `--help` exit 0, but the test does not check the exit code); runs
`--version`; starts bare `dist/cli.js` on a terminal and checks that it reaches
the chat from `dist/daemon.js`; imports `dist/chat/tui.js` and
`dist/chat/tui/term.js`, so pi-tui and `@xterm/headless` load too (`--help` loads
only `marked`); and checks from `npm pack
--dry-run --json` that the file list holds only `dist/`, `README.md`, `LICENSE` and
`package.json`, with no test file. `npm pack` runs `prepack`, which writes `dist/` into
the checkout; the test removes `dist/` at the end. Measured 2026-10-16: the packed
`--help` prints the help, and both chat modules load. The person also runs `npm install
-g ./kapelle-<version>.tgz` once by hand and types `kapelle`.

**M9-8a · Release readiness · M · needs M9-7**
Added 2026-11-01. This is a separate predecessor to M9-8, not a split of it. M9-8 makes
the repository public and publishes the package. Before that, make the public edge
safe to expose and the release repeatable. The package metadata and macOS package
check build on M9-7, so this story runs after it. The publish job, the README install
block and the release notes stay in M9-8.

- **Expose no credential.** Run gitleaks over the full Git history, not only the
  current tree, and record the tool version, commit range, date and result in the
  release-readiness section of `docs/RELEASING.md`. It is a release check, not a
  harness measurement. Rotate anything found; rewriting history is not a substitute.
- **Give the repository a public face.** Add `SECURITY.md` that sends reports to
  GitHub's private vulnerability reporting. The link goes live in M9-8 step 2, which
  turns the feature on immediately after the flip and before the publish. Fill the
  repository description, homepage and topics, and add `homepage`, `bugs` and
  `keywords` to `package.json`; `repository` is already there. Record the public-only
  GitHub settings in `docs/RELEASING.md`.
- **Write the release down.** Add `docs/RELEASING.md`: the version and tag, the first
  publish and trusted-publisher setup, the gate, the clean-machine check, and what to do
  when a publish fails. It names M9-8 as the owner of the workflow. Add the file to the
  docs list in `AGENTS.md`.
- **Test the claimed platform.** Add a second job to `code_checks.yml`, pinned to
  `macos-latest` and not `vars.RUNNER`, which can point the Linux job at a self-hosted
  machine. It runs `npm ci` and `node --test tests/package.test.ts`, inherits the file's
  triggers and concurrency, and gets its own `timeout-minutes`. On macOS the test reports
  a pass after an early return at its pty block; it still covers pack/prepack, the stale
  build, the tarball list, `--help`, `--version`, the missing-version refusal, the loop
  skill, the biome probe and the runtime imports. The pty block and
  `chat/tui/term.ts`'s macOS `script` branch stay out of scope. Accept the 10×
  private-repo minutes for one small job.

*Done when* the gitleaks record shows a clean range through the story's final HEAD or
every hit is rotated, `SECURITY.md` and the repository and package metadata are in place,
`docs/RELEASING.md` and its `AGENTS.md` entry are present, and the macOS package test
passes.

**M9-8 · Publish to npm · S · needs M9-1..M9-7, M9-3b, M9-5b, M9-5c, M9-5d
and M9-8a**
The first release. The person does steps 1 and 2 by hand.

1. Make an npm account and turn on 2FA.
2. **Make the repository public, or publish without provenance.** M9-8a clears the
   public edge first. Re-run gitleaks if `master` moved after its record; the scan must
   be clean through the commit being published. After the flip, turn on private
   vulnerability reporting, secret scanning and push protection, as
   `docs/RELEASING.md` records, before the publish. npm adds provenance (a proof of
   which repository and job built the package) only for a public repository. This one
   is private today (2026-10-15).
3. Choose the first version and tag it. `package.json` is already `0.1.0`, so tag that
   version rather than bumping it by habit. **Amended 2026-11-04 (M9-8a, #414):** how a
   version changes and how the tag is made is owned by `docs/RELEASING.md`, "Version
   and tag".
4. A GitHub Actions job publishes when a tag is pushed, with npm trusted publishing: no
   npm token is stored. The job runs `npm ci` first, because `prepack` needs `tsc`, then
   the full gate from `AGENTS.md`, then `npm publish`. It needs `id-token: write`. If npm
   needs the package to exist before a trusted publisher can be added, the first publish
   is `npm publish` by hand. **Decided 2026-11-01 (M9-7, #306): option B.** M9-7 adds no
   `prepublishOnly` guard. `private: true` was the only mechanical guard and is gone, so
   this job's gate is its replacement.
5. Write the release notes on GitHub for the tag. They say Linux and macOS only.
6. **Added 2026-10-22 (#298):** before the publish, make the `/harnesses` routes stable in
   `docs/CLIENT-API.md`, with one minor version. M9-3, M9-3b and M9-4 change them, so
   they stay experimental until then.
7. **Added 2026-11-01 (#306):** remove the "not published yet" note from `README.md`,
   so the npm page starts with the real install block.

**Decided 2026-11-10 (#307).** The repository goes public, so the logo link stays
relative and the job passes no `--provenance` flag. npm adds a trusted publisher only to a
package that exists, so 0.1.0 is published by hand before its tag, and the job skips a
version that is on npm already; it also stops when the tag does not name
`package.json`'s version. The final gitleaks record is the PR's last commit, after every
review. The PR refers to this issue and does not close it: the person closes it after the
clean-machine check. `docs/RELEASING.md` owns the steps.

The npm page shows `README.md`. Its logo (`src="assets/icon.svg"`) is a relative link,
and npm points relative links at the repository. So the logo shows only once the
repository is public (step 2), or if the link becomes a full URL.

*Done when* the final pre-flip gitleaks record is clean through the published commit,
private reporting, secret scanning and push protection are on, the publish job exists,
`kapelle` is on npm, and `npm install -g kapelle` then `kapelle --version` works on a
clean machine.

---

## M10 — First steps

**Added 2026-11-13.** M10 makes the first steps easy for a person who is new to kapelle.
Its stories come from a review of the first steps for beginners on 2026-11-11. M10-5
was added on 2026-11-15 from a review of config discoverability. The `M10` label tracks
them on GitHub.

**M10-1 · The README quick start leads with bare `kapelle` · S · needs nothing**
(#461) The Quick start and Rooms sections still sent a beginner to `kapelle daemon start`
and `kapelle daemon add .`. Since M9-2, bare `kapelle` starts the daemon, and since M9-3
the chat opens the setup list. The Quick start leads with the short path: install
kapelle, run `kapelle` in a repository, then `/new`. The pi safety note stays beside
`/new`. `kapelle "<prompt>"` and `npm run selftest` come after the short path.
**Decided at pickup 2026-11-11 (#461):** the setup list installs only an agent's ACP
program, never the agent itself, and never logs in (`core/harnesses.ts`). So the Quick
start has one step before `kapelle`: install one agent and log in, with pi's lines and a
link to the Agents table. `daemon start | stop | add` move to a new section, "Run the
daemon by hand", linked from Rooms and "Run in the background".
*Done when* a worker followed the new Quick start with an already-installed agent,
installed nothing and sent no prompt; the person repeated it with fresh
`XDG_STATE_HOME` and `XDG_RUNTIME_DIR`; each step did what the text says; and
markdownlint is clean.
**Done 2026-11-12 (#469).**

**M10-2 · Name the login step and the log when an agent fails to start · M · needs
nothing**
(#462) When an agent fails to start, the one-shot CLI prints only the agent's own error,
and a beginner cannot tell what to do next. A logged-out agent prints
`Authentication required (code -32000)` and names no login step. An agent that exits
names no log, and the name is taken from the wrong argument of `--cmd`. The registry
already knows each agent's login signal and login hint (M9-4, `core/check.ts`), and the
setup list uses them. The CLI does not.
After this story, a failure that matches the agent's login signal is followed by its
login hint. An exit or any other error names where the agent's stderr went: the log path
when there is one, else `--verbose`.
**Gap:** which paths are in scope. The one-shot CLI and `run` are; whether a room shows
the same failure and needs the same line is checked at pickup. So is whether the wrong
name from `--cmd` is fixed here or in its own issue.
*Done when* tests drive the real CLI against `mock-agent.mjs`: a logged-out start prints
the login hint, and an exited start names the log or `--verbose`. They assert only on
our own lines.

**M10-3 · `kapelle demo`: a room with no agent and no account · M · needs nothing**
(#463) A new person could not try the chat screen without an agent, an account and
tokens. `kapelle demo` opens a room whose one participant is a small offline agent, so
the person can type, see a reply, answer a permission question and see the diff.
**Decided at pickup 2026-11-12 (#463):** a new agent made for people,
`demo-agent.mjs`, not `mock-agent.mjs`, which is a test tool. It starts through the
custom-command path, with no registry entry, so the setup list and `--agent` never name
it and the room shows the usual "unverified" notice; its first reply says what that
notice means. The demo repo is one fixed folder under the state directory; each
`kapelle demo` dismisses and deletes the old demo room, then makes the repo again, so no
state folder piles up. The participant starts in `ask`. There is no `/demo` in the chat.
On a pipe, `kapelle demo` does what `kapelle chat new` does there.
*Done when* `prepack` copies `demo-agent.mjs` into `dist/` and `tests/package.test.ts`
checks it is in the pack; `kapelle demo` from a packed tarball in a clean prefix opens a
room with no agent installed and no network use; a message gets a reply and one
permission question; the approved write shows in the diff; the first reply explains the
unverified notice; the demo repo is never the person's checkout; the setup list and
`--agent` do not name the demo agent; a second run leaves one demo room and one state
folder; and a subprocess test covers the command on a pipe.
**Done 2026-11-12 (#472).**

**M10-4 · A "Your first loop" section in the README · M · needs nothing**
(#464) The README opens with a video of a `fix-issue` loop, but no section says how to
run one; `kapelle loop` is only in `--help`. A short section says what a loop is (a room
whose orchestrator follows a recipe), shows `kapelle loop list`,
`kapelle loop fix-issue <task>` and `/loop`, what the person does during the loop, which
agents it needs, and that a loop spends tokens. How a recipe works stays in the recipe's
own file and `assets/orchestrator.md`; the README links to them and does not restate
them.
**Decided at pickup 2026-11-15 (#464):** the only recipe was this repository's
`fix-issue`, which the package does not ship and which needs this repository's skills,
`gh`, claude and pi. So this story also ships a recipe, `starter`, in `assets/loops/`,
the last lookup folder (D10, as amended). It is small: one worker builds the task, a
second reviews it, and the person keeps what they want; no skill, no `gh`, no push.
Every worker runs on the orchestrator's own harness, read from `kapelle room info`, so a
person needs one agent. The commands are checked offline with `mock-agent.mjs`; the
person runs one real start.
*Done when* `kapelle loop list` in a repository with no recipe lists `starter`, from a
checkout and from the packed package; tests cover the lookup order and the same-name
rule; the section's commands were run by hand and match what they print; the person ran
one real `starter` loop; and markdownlint is clean.

**M10-5 · A config form in the chat · M · needs nothing**
Today a person has to write `.kapelle/config.json` by hand and read `docs/CONFIG.md` to
know which keys exist, what a missing key means, and which layer wins. `/config` in the
chat opens a form for the repository of the room on screen, or for the folder `kapelle`
started in when no room is open. It lists every project key, not only the ones in the
file, with the effective value and its source: `default`, `config` or `env`. Enter edits
a value. A blank value removes that key, so its built-in default applies again; it never
writes the default into the file. `linkPaths` is edited as a JSON array, not a
comma-separated string. One save row sends only the keys that changed. When a
`KAPELLE_*` value wins, its row says so, and the form still lets the person set the file
value.
The form edits the project file only. The user-level `port` and `permissionTimeoutMs`
are daemon-wide and read at start; a later `/config daemon` can cover them. The chat
does not read or write the file itself: `client/` cannot import `core/config.ts`, and
the screens talk HTTP. The contract adds the `config` capability,
`GET /config?cwd=…` for the view, `PATCH /config?cwd=…` for changed keys, where
`null` removes an override, and `PUT /config?cwd=…` for a whole-file replacement;
all return the view. Only a repository the daemon has
added is accepted, and the route writes only that repository's `.kapelle/config.json`.
The view comes from one table in `core/config.ts`; the built-in defaults are imported
from the modules that own them, not copied into the form. An existing invalid file is
shown as the daemon's refusal and is not overwritten (amended by #504 below). A pipe prints the same rows from
`/config`; only the editor needs a terminal. The form says that saved values apply to
later runs, new rooms, the next sweep and new checkouts, not to work already underway.
**Decided at pickup 2026-11-17 (#494):** saving `linkPaths` runs both the shape check
and the git check `POST /repos` runs, so a bad list is refused at once, not saved for the
next room to refuse. With no room open and an unadded start folder, `/config` asks to
add it, as `/new` does, then opens the form.
*Done when* tests cover a missing file, a project override and a `KAPELLE_*` override
shown with the right source; a scalar and `linkPaths` saved, a key reset, and only
changed keys written; an invalid or symlinked file left untouched; an unadded
repository refused with `repo_not_added`; and `/config` in both screens.
`docs/CONFIG.md` no longer says nothing creates the file, `README.md` no longer says the
person writes it by hand, and `docs/CLIENT-API.md` documents the route and the
contract's minor version.
**Amended 2026-11-21 (#504):** a plain, safe file whose content is invalid is a `200`
view with `invalid` and rows from env/defaults. `PUT /config` replaces the whole file
after checking every value and `linkPaths` against git; unsafe paths stay `400`. The TUI
shows the error above the rows and saves through `PUT`; a pipe prints the refusal and
the hint to fix it by hand or use a terminal. **Decided in outside review:** keep the
env/default rows, warn that every key not entered is removed, and refuse an empty save
so the form never truncates the file by accident. The contract is 1.28.

---

## M11 — The house

**Added 2026-11-13.** Today one person uses the daemon, on the machine it runs on, and
every agent lives in a room. M11 changes three things. A screen can reach a daemon on
another machine. An agent can live outside every room. A few people can share one
daemon, each under their own name.

**Decided 2026-11-13** (with the person):

- **D1. The house.** The daemon is a house with rooms and a hall for each person. A hall
  is a special room: it has no orchestrator, and a message in it goes to the agent its
  `@name` picks. An agent outside every room lives in a hall. A hall is a room, so it
  reuses the roster, `@name`, the timeline, questions and revive. M11-1 makes the
  operator's hall; M11-11 gives each other person one.
  **Amended 2026-11-19 (#475):** the hall is a room inside the daemon only. The
  screens hide it: its agents show as chats, one row each, after the rooms, as people
  beside group chats in a chat app.
  **Amended 2026-11-25, with the person: a chat is not a room.** The hall shares one
  room's log among chats that have nothing to do with each other. Every TUI start
  replays all of it, removed agents included, so a removed chat shows for a moment and
  then goes. A flag on a room would add an `if (hall)` for each new chat feature. So a
  **chat** becomes one agent with its own record and its own log, built from the same
  agent parts as a room's participant (M12-8c). Neither one is a kind of the other. A
  removed chat's folder moves to an archive, which the boot cleanup deletes after
  `retentionMs`. A start then replays only live chats. It still replays each live chat
  from its first line, as a room is replayed today (`client/roomset.ts`), so one long
  chat still costs its whole log. The size of a log was not the problem the person
  named, so no story here bounds it. Decided with it:
  - There is no hall record until M11-11. Until then the chats are one list, and the
    API calls them chats.
  - No agent moves from the old hall. When the screens switch (M11-15), the old hall's
    agents stop, and the person removes the old hall's logs, checkouts and branches by
    hand. Its history is not kept: the new screens cannot read it.
  - Only kapelle's own screens use the API, so `/rooms/hall` goes with no
    compatibility layer, and the contract goes to major version 2.
  - An archived chat is read with a command first (M11-16); a view in the TUI can come
    later.
- **D2. An agent in the hall works in a repository, or in none.** In a repository with a
  commit it gets its own worktree, as a room participant does today; a folder with no
  git, or a repository with no commit, runs in the folder, as today. With no `--cwd`, the
  daemon makes an empty scratch folder for it: a chat agent for general questions. Each
  agent picks its own repository, so two agents in the hall can work in two
  repositories. Today the repository belongs to the room (`core/room.ts`,
  `RoomOptions.cwd`). D3 needs this too: an agent that walks into a room keeps its
  repository. **Amended 2026-11-25:** D3 is dropped; a chat needs it all the same (M11-12).
- ~~**D3. An agent can walk into a room and out again.**~~
  **Dropped 2026-11-25, with the person.** Its text is in git history. A move needs the agent's history to follow
  it, which ties the chat's log to the room's, and its runtime, checkout path and branch
  name all hold the room id. That is too much for what it gives. A way to share context
  between rooms can be its own story later. M11-3 goes with it.
- **D4. A person shares rooms with other people, and nothing else.** A room has one
  owner, the person who made it, and members, the other people of this daemon the owner
  added. The owner and the members see the room, talk in it and answer its agents'
  questions. Nobody else sees it. To share one agent with another person, move the agent
  into a small room and add that person as a member. There is no permission for each
  agent.
  **Amended 2026-11-25 (D3 dropped):** start the agent in a small room instead of
  moving it there.
- **D5. A person is a name, with many keys.** Each key has a label the person picks,
  such as "laptop" or "my bot". A key is not tied to a device. Each key can be cancelled
  alone, and a key stays the same after a restart.
- **D6. The remote screen goes through an SSH tunnel first.** The client still talks
  HTTP; the tunnel adds encryption and a login, and the daemon stays on loopback. A
  setting for the listen address and the allowed host names, for a VPN or a proxy, can
  come later. HTTPS stays outside the daemon: a proxy does it better. Plain HTTP on the
  network is never an option: the key would cross the wire as clear text.
- **D7. `/term` stays on the person's own machine.** A shell on the server, through the
  daemon, needs its own design. The other way round, `kapelle merge` and
  `kapelle workspace` read the repository on disk, so they run only on the daemon's
  machine. `kapelle room …` is HTTP only; from a remote client it needs `--room`,
  because without it the sender is read from the local checkout (`cli.ts`,
  `roomAndSender`).
- **D8. Who it is for.** The operator and a few teammates the operator trusts. People
  who must not see each other's work need a sandbox, or one system user per person.
  That is out of scope.

**The safety note.** Every agent runs as the daemon's one system user. An agent's own
shell can read and write any file that user can: another room's checkout, and the key
file too. It can replace a stored key hash with one it knows, and so act as any person.
The daemon never sees those reads or who changed a file, so it cannot refuse them.
Owners and members keep the house in order, and room membership keeps rooms out of sight,
but neither keeps files or agents apart. M11 meets the backlog's trigger "the daemon
takes a caller who is not the operator" with D8, not with a sandbox. `SECURITY.md`'s
"Scope" says so when M11-8 lands.

**The build order** is not the story numbers: part 1 (M11-1..M11-3), then M11-4..M11-6,
then M11-8, then M11-7, then M11-9, then part 4 (M11-10, M11-11). M11-7 needs keys that
stay the same after a restart, and M11-8 makes them.
**Amended 2026-11-24 (M12 D1):** M11-3 waits for M12-8b, and M11-8 waits for M12-7b, so
neither grows a file M12 splits. M11-4..M11-6 need neither.
**Amended 2026-11-25 (D1, D3):** M11-3 is dropped. The chats come after M12-8c:
M11-12, then M11-14, then M11-13, then M11-15. M11-16 needs only M11-13.
Each one leaves `master` working: the old hall stays until M11-15. M11-14 comes before
M11-13 because the API makes chat checkouts, and a sweep that does not know chats would
call them orphans at the next boot.

### Part 1 — The hall and its chats

**M11-1 · The hall: a room that always exists · M · needs nothing**
The daemon makes the operator's hall when it starts, and keeps it across restarts. It has
no orchestrator, and it cannot be dismissed or deleted. A message in the hall with no
`@name` gets the refusal a room with no orchestrator already gives, `409`
`no_orchestrator`; its message gains a hint that names the hall's agents. The TUI shows
the hall at the top of its room list, and `kapelle chat list` prints it first. The
contract gets a minor version.
**Amended 2026-11-19 (#475, #517), after the person tried it:** the TUI hides the
hall. Its sidebar shows `── rooms ──`, then `── chats ──` with one row per hall
agent, and no hall row or hall timeline. "new chat …" in the menu and
`/chat <harness>` add an agent to the hall from any view; `/add` in a chat refuses
and names `/chat`, and `/title` and `/cap` refuse because they need a room.
`kapelle chat list` prints each hall agent as `@name (hall)` after the rooms. The
client still refuses a message with no `@name` in the hall, even with one agent: a
bare message means the orchestrator, and the hall has none.
**Amended 2026-11-20 (#516):** a pipe opens a hall chat by agent name with
`kapelle chat attach @name`. It prints only that agent's thread; a message or
participant command with no mention goes to that agent. The hall room id is not a chat on
a pipe: `attach hall` is refused with the command to list and attach a chat.
**Amended 2026-11-25 (D1):** M11-15 replaces this hall room with chats. Until then it
stays as it is.
*Done when* tests cover: the hall after a first start and after a restart; a refused
dismiss and delete; a message with no `@name` refused; a message to `@name` delivered;
the TUI's rooms then chats with no hall row, `/chat`, the `/add`, `/title` and
`/cap` refusals, and the chat lines in `kapelle chat list`; and the piped chat by
`@name`, its bare message, and the refusal to attach the hall room id.

**M11-2 · Each agent picks its own repository, or none · M · needs M11-1**
`/new` in the hall, and `/add` in any room, take `--cwd` for that agent alone, or no
`--cwd` at all. In a repository with a commit, the agent gets its own worktree, as a room
participant does today. In a folder with no git, or a repository with no commit, it works
in that folder, as today. With no `--cwd`, the daemon makes an empty scratch folder for
that agent under the state directory, and removes it when the agent is removed if the
agent left it untouched; a used scratch folder is kept, as a used checkout is. The
contract gets a minor version.
**Decided at pickup 2026-11-19 (#476), with the person:** in the hall the verb is
`/chat`, not `/new` (#517). A room's own `cwd` stays the default for every participant
added without one; only a hall agent with no `--cwd` gets a scratch folder. A
participant's checkout sits in its own repository, so the boot sweep reads every room's
record, the hall's too, before it calls a checkout an orphan, and a room's delete
removes the checkouts and branches in each repository its participants work in.
**Amended 2026-11-20 (#524):** a kept hall scratch folder has a command. `kapelle chat
scratch` lists every scratch folder and its contents; `kapelle chat scratch clean`
previews without deleting; `kapelle chat scratch clean --yes` removes only the folders
no live hall agent owns.
**Amended 2026-11-25 (D1):** a chat keeps these rules (M11-12), with its scratch
folders under `<stateDir>/scratch/chats/`. The person removes the old hall's
`scratch/hall/` by hand (M11-15).
*Done when* tests cover an agent in a repository with a commit, in a folder with no git,
in a repository with no commit, and with no `--cwd`; an untouched scratch folder removed
with its agent and a used one kept; and two agents in one room in two different
repositories.

~~**M11-3 · Move an agent into a room and out again · L · needs M11-2, M12-8b**~~
**Dropped 2026-11-25, with D3.** Its text is in git history.

**M11-12 · A chat: one agent with its own log · M · needs M12-8c**
`core/chat.ts` holds one agent outside every room (D1). It is built from M12-8c's parts,
and it is not a room: no roster, no orchestrator, no title, no turn cap, no `@name`.

- **Identity.** A chat has an id of its own form, `chat-<date>-<time>-<random>`, as a
  room's id is made. Its one agent keeps a participant id, `p-xxxxxxxx`. An add whose
  new id is already a folder in `<stateDir>/chats/` or `chats/archive/` is refused, and
  the comment that owns the id rules in `core/ids.ts` says so.
- **Its folder.** Its record `chat.json` and its log sit in `<stateDir>/chats/<id>/`.
  The record names the repository root of each folder the chat opened, as a room's
  record does (#476), so the sweep and a remove find its checkout and branch.
- **Status.** Its agent has a participant's statuses: `idle`, `busy`, `exited`,
  `paused` and `killed`. Apart from that, the record has a lifecycle: `active`,
  `removing`, `archived`.
- **Its log.** A log line is `{seq, at, chatId, update}`, and `seq` counts from 1 in
  each chat. The log file, its index and its reader in `core/eventlog.ts` stay as they
  are. `append`'s envelope gains this chat form beside the room's and the agent's, and
  the file's header, which owns the shape of a line, names it.
- **Where it works.** A chat in a repository gets the checkout
  `wt/<chatId>/<participantId>` on the branch `kapelle/<chatId>/<participantId>`, the
  shape a room's has. So each chat is its own owner of branches, and `core/ids.ts`
  takes the chat id as one. The sweep keys a checkout on its first folder, and a remove
  deletes every branch under `kapelle/<owner>/` and the folder `wt/<owner>` (`core/sweep.ts`,
  `removeRoom`). With one owner for each chat, each of these touches one chat only. The
  old hall's `kapelle/hall/*` stays apart, so removing the old hall by hand never
  touches a chat. With no folder it gets a scratch folder, as M11-2's, under
  `<stateDir>/scratch/chats/`. The old hall's `scratch/hall/` is not reused.
- **Restart.** A daemon restart restores it from `chat.json` with no harness started.
  Its next message revives it, with `session/load` where the harness keeps one, as in a
  room.
- **Remove.** It goes `active` → `removing` → `archived`. The record says `removing`;
  the turn and the queue are cancelled and its open questions denied; the harness stops;
  the log closes; the checkout is released as at a room's remove; then the folder moves
  to `<stateDir>/chats/archive/<id>/` and its record says `archived`. A boot that finds
  `removing` finishes the remove. A dirty checkout is kept and a notice names it.

Nothing reaches the API yet.
**Decided at pickup 2026-11-26 (#556):** `chat.json` keeps `removedAt`, set when the
remove starts, for M11-14's reap and M11-16's list. A `keep` release says nothing of a
checkout it keeps, so the chat adds the notice itself; it goes in the archived
`chat.json` and is the remove's answer. `finishChatRemove` finishes a `removing` chat,
and M11-14 calls it at boot. A scratch folder is `scratch/chats/<participantId>`, as
M11-2's. A chat's `ask` question waits as `{roomId: <chatId>, …}` until M11-13.
*Done when* tests against `mock-agent.mjs` cover two turns with memory kept, a restart
and a revive, the mode, model and level, a remove that moves the folder, a crash before
and after the move with the record at `removing`, a dirty checkout kept and named, and
two chats in one repository where removing one leaves the other's checkout and branch.

**M11-13 · The `/chats` API · L · needs M11-14**
The daemon keeps every chat in one list, opens them at boot and restores them after a
restart. New routes under `/chats`: the list, an add, one chat, a change (name, mode,
model, level), a message, a cancel, the event stream with `Last-Event-ID` on the chat's
own `seq`, the diff, a remove, the scratch folders (today's `/rooms/hall/scratch`
routes), and the archive: its list and one archive's events, read only. A chat's name is
unique across all chats under ASCII case folding, and two adds racing for one name cannot
both take it. A permission question names its chat: `PendingDecision` gets a chat form,
`{chatId, turn}`, beside the room's and the run's, and `GET /permissions` and its answer
take it. The old hall stays as it is, and the screens do not use `/chats` yet.
`docs/CLIENT-API.md` gets a section for chats, and the contract a minor version.
**Gap:** the error codes for a chat route (a missing chat, a removed one). The pickup
names them.
**Decided at pickup 2026-11-28 (#558), with the person:** an unknown id, or one that is
not a chat id, is `404 chat_not_found`; a chat being removed, or archived, is
`410 chat_removed`; an open that fails is `500 chat_open_failed`. A name is unique among
live chats. A chat whose saved agent no longer resolves is archived at boot, as a remove
does, with a notice that names the agent: a checkout with work is kept and named. The
restore skips a folder with no `chat.json`. An archive's events are a stream that ends.
A chat's stall warnings follow the project config of the repository it works in, as a
room's do; a chat with no folder uses the defaults.
*Done when* daemon tests cover each route, a name clash and a racing add, a question in
a chat answered, a stream resumed with `Last-Event-ID`, an archive listed and read, and a
restart that keeps every chat, skips a folder with no `chat.json`, and archives a chat
whose agent is no longer known.

**M11-14 · The boot cleanup knows chats · M · needs M11-12**
The boot sweep (`core/sweep.ts`) reads only rooms: `roomRoots`, `recordedRooms`, and a
room's id to keep its checkouts. It learns to read chat records and archives in
`<stateDir>/chats/`, and keeps a checkout whose owner is a chat id that a record names,
as it does for a room's id. So a chat's checkout and branch are no orphans while a
record names them. `<stateDir>/chats/` is one folder for the whole daemon, but the sweep
works one repository at a time. So the chat records are read once per boot, beside
`recordedRooms`. If they cannot be read, orphan cleanup is skipped in every repository,
as it is for an unreadable room record. A chat left `removing` is finished first
(M11-12). An archive past `retentionMs` is reaped once per boot, outside the loop over
repositories, in each repository its record names: its checkout, its branch, then its
folder. The reap uses `removeRoom`'s steps, which take the repositories from their
caller instead of reading `room.json`, so there is no second copy. One with uncommitted
work is kept and named, as a dismissed room's is. An archive is in no repository, so no
project file sets its window: it is `KAPELLE_RETENTION_MS`, or else the default.
`docs/CONFIG.md` says so in its precedence row for `retentionMs`, and in "Where each
config is read", where `sweepBoot` reads the project file per repository. The old
hall's record is still read, so its checkouts stay safe.
**Added 2026-11-26 (#569 review), and decided at pickup 2026-11-27 (#557), with the
person:** an open that fails after it tried to start a harness is archived at once: its
folder, with the stderr log, moves to `chats/archive/<id>/` with an `archived` record,
and its error names that folder and a kept checkout. Retention then reaps it as any
archive. A chat checkout with no `chat.json` follows the orphan rule: a dirty one, or
one on a detached HEAD, is kept and named; a clean one loses its checkout and keeps
its branch.
*Done when* tests cover a live chat's checkout kept, an archive inside retention kept,
one past it reaped once with its branch, a dirty one kept and named, a `removing` chat
finished, a chats folder that cannot be read skipping orphan cleanup, the old
hall's checkouts untouched, and a failed open that kept work archived and named, with
its stderr log there and the boot sweep keeping it.

**M11-15 · The screens use chats, and the hall room goes · L · needs M11-13, M11-14**
`chat.ts`, the TUI and the pipe follow rooms and chats as two kinds, each with its own
type. The room set (`client/roomset.ts`) gets a chat kind, and the reducer
(`client/room.ts`) takes a chat's line, which has no `participantId`. The `hall` flags
in `client/` and `chat/` go, with no "is a chat" flag in their place. At start the screen
reads `GET /chats` and follows only live chats, so a removed chat never shows and its
events never load. "new chat …", `/chat`, `kapelle chat list`, `kapelle chat attach
@name`, `kapelle chat scratch` and the question box use `/chats`.
The daemon stops opening the old hall, and its agents stop: none moves (D1). `/rooms/hall`,
the `hall` field, `hall_permanent` and the hall-only code go: `refuseHall`,
`refuseHallOrchestrator` and `scratchDir` in `RoomDeps`. A chat has no roster, title or
cap, so `/add`, `/title` and `/cap` typed in a chat are still refused, now by the chat's
own commands instead of a `hall` flag. The boot sweep still reads the old hall's record
while it exists, so a boot never calls the old checkouts orphans and removes them by
itself. So `HALL_ID` stays in `core/ids.ts` as an owner of branches: `branchPrefix`,
`roomCheckouts` and `removeRoom` check the owner id, and would throw on `hall` without it.
The contract goes to major version 2, with nothing kept for an old client (D1).
`docs/CLIENT-API.md` changes with it: the hall section, the `hall_permanent` row, the
hall's refusals at dismiss, delete and its preview, the promise that stable parts hold
within major version 1, and the example that stops when the major is not 1.
`CHANGELOG.md` names the break and lists what the person removes by hand: the old hall's
folder `<stateDir>/hall/`, its record and log in `<stateDir>/repos/hall-<hash>/`, each
checkout `wt/hall/p-*` with `git worktree remove`, each branch `kapelle/hall/*` with
`git branch -D`, and its scratch folders in `<stateDir>/scratch/hall/`.
`AGENTS.md`'s rows for `client/` and `chat/` change.
**Decided at pickup 2026-11-29 (#559), with the person:** one PR, in two commits: the
screens first, then the hall's code and the major version. A chat keeps the commands a
hall chat had, sent to `/chats`, and needs no `@name`. Chats made elsewhere join on the
rooms' 5 s poll. `/config` in a chat stays refused. The pipe attaches a chat by `@name`.
No boot notice names the old hall's folders. `README.md` and `docs/CONFIG.md` change too.
**Amended 2026-11-29 (#584 review), with the person:** `CHANGELOG.md` changes only at a
release, so this PR leaves it alone; the release names the break.
`docs/CLIENT-API.md` § The old hall lists what the person removes by hand. `/config` in a
chat stays refused, with a true reason and no menu row; opening a chat's own repository
config is its own issue.
*Done when* tests cover a TUI start where a removed chat never shows, a new chat, a
message, a question in a chat, `/add`, `/title` and `/cap` refused in a chat,
`kapelle chat list`, the pipe by `@name`, `kapelle chat scratch`, each old `/rooms/hall`
route answering `404`, and a boot that leaves the old hall's checkouts as they are.

**M11-16 · Read an archived chat · S · needs M11-13**
`kapelle chat archive list` prints each archived chat: its id, name, harness, folder and
when it was removed. `kapelle chat archive show <id>` prints its messages as the pipe
prints a thread, read only. A view in the TUI can come later (D1).
*Done when* tests cover the list, the show of one archive, an unknown id, and an archive
already reaped by retention.

### Part 2 — The remote screen

**M11-4 · A daemon address setting in the client · S · needs nothing**
Today the client reads the port and the bearer token from `daemon.json` and always calls
`http://127.0.0.1:<port>` (`client/daemon.ts`). A client setting gives a daemon address
and an access key instead; `docs/CONFIG.md` names it. With the setting, the client skips
`daemon.json` and never starts a daemon (`client/lifecycle.ts`). When the daemon does
not answer, the client says so, with the address it tried. Until M11-8, the key in the
setting is `daemon.json`'s token, copied by hand. The daemon still refuses a `Host` that
is not loopback (`403` `host_not_allowed`), so the address must reach it as
`127.0.0.1`, as D6's tunnel does, until D6's later host setting.
**Decided at pickup 2026-11-26 (#478):** the setting is the client-local
`$XDG_CONFIG_HOME/kapelle/client.json`, mode `0600`, with `daemonAddress` and
`accessKey`. It is read only by the client and wins over `daemon.json`; the daemon file
is never needed or started. `client/` cannot import `core/config.ts`, so it copies the
XDG rule, as `client/loop.ts` does, with a test that the two agree. A configured client
refuses a non-detached `run --file` and points to `--detach`. The address is exactly
`http://127.0.0.1:<port>` until D6's host setting, and the key is never put in a URL or
log.
**Amended after outside review 2026-11-26 (#478):** C1 keeps the exact `0600` client-file
mode, so `0400` is refused. C2 refuses `kapelle demo` while a client setting is active,
because its folder and `demo-agent.mjs` are local. A one-shot `kapelle "<prompt>"` stays
local; D2 guards only `run --file`, which has `--detach`. A remote version refusal says
to stop the daemon on its own machine, never to run local `kapelle daemon stop`.
*Done when* tests cover the setting used over `daemon.json`, no daemon started, and the
message when nothing answers; and `docs/CONFIG.md` names the setting, its file, and who
reads it.

**M11-5 · Folders come from the daemon · M · needs M11-4**
Tab completion reads the person's own disk today, and `absoluteFolder` resolves `~` and a
relative `--cwd` against the client's home and current folder (`client/folder.ts`). The
default `--cwd` is `.`, so `kapelle` typed in a repository picks that repository
(`cli.ts`, `chat/tui/panel.ts`). With no daemon address set (M11-4), nothing changes: the
client still sends its own absolute folder. A daemon cannot resolve `.` for it, because
the daemon's own current folder is not the person's, even on one machine. With an
address set, a new read route lists the folders under a path on the daemon's machine,
and the client sends a typed path as it is. Then the client reads no folder from its own
disk and resolves no `~` or relative path against its own home or current folder. The
header of `client/folder.ts` says which disk counts when. The contract gets a minor
version.
**Gap:** with an address set, the base for a relative path, and the default folder when
no `--cwd` is typed. The client's own folder may not exist on the daemon's machine, and
the daemon's own current folder means nothing to the person; the pickup decides between
the daemon user's home and a required absolute `--cwd`.
**Amended 2026-11-26 (#478):** with an address set, `run --file --detach` is the
supported remote run path. This story must cover `detachRun` and resolve its `--cwd` on
the daemon machine, not the client's disk.
**Decided at pickup 2026-11-28 (#479), with the person:** with an address set, a relative
path starts from the daemon user's home, as `ssh` and `scp` do, and no `--cwd` means that
home. The daemon resolves every folder field in one place (`existingDir`), so a local
client, which sends absolute paths, sees no change. `GET /folders` lists any folder the
daemon's user can read: a token holder can already run a command. `kapelle daemon add`
sends its path as typed too. Recipes stay local until M11-6.
*Done when* tests cover a local `kapelle` that still picks the folder it was typed in;
and, with an address set, completion and the folder check against a daemon whose folders
the client's disk does not have, a `~` path resolved on the daemon's machine, a
relative path and no `--cwd` handled as the pickup decided, and a remote
`run --file --detach` with its `--cwd` resolved on the daemon machine.

**M11-6 · Recipes and the loop's first message come from the daemon · M · needs M11-4**
`client/loop.ts` reads the recipe folders and `assets/orchestrator.md` from the
person's own disk. The recipe folders, the repository's, the person's own and the
package's, are read on the daemon's machine. The daemon builds the orchestrator's whole
first message, so a client and a daemon of different versions cannot paste different
skills. `kapelle loop`, typed `/loop`, the loop form and `kapelle loop list` all ask
the daemon. The header of `client/loop.ts` stops saying it reads the local disk, and
the `kapelle loop` usage text and the README's "Your first loop" say that the person's
own folder is on the daemon's machine. The contract gets a minor version.
*Done when* tests cover a loop started from a client with no repository on its disk,
`kapelle loop list` through the daemon, and the first message the same as today's for
the same recipe.

**M11-7 · Tested over an SSH tunnel, with a how-to · S · needs M11-4..M11-6, M11-8**
A real server runs the daemon on a fixed port. A laptop reaches it through
`ssh -L <port>:127.0.0.1:<port>`, with `-o ServerAliveInterval=30`. The how-to goes in
the README. The lag is measured and written in `docs/FINDINGS.md`: a sent message, a
folder completion, and opening a long room.
*Done when* a person ran a full room from a laptop over the tunnel, the how-to's
commands match what they did, and the measurement is recorded.

### Part 3 — People and keys

**M11-8 · People and keys in a file · M · needs M12-7b**
On the daemon's machine, verbs add a person, add a key with a label, list them, and
cancel one key. A new key is shown once; the daemon keeps only its hash. Keys are
read at start and again after a change, so a cancel needs no restart. This story takes
over #255 (K5 option b): a bridge gets its own key.
**Decided at pickup 2026-11-29 (#482):** Option A. `daemon.json`'s token stays the
operator's separate local credential, made at each daemon start and accepted beside the
durable person and bridge keys. The local verbs are `kapelle daemon person add <name>`,
`kapelle daemon key add <person> --label <label>`, `kapelle daemon key list` and
`kapelle daemon key cancel <key-id>`. Keys live in `<stateDir>/people.json`, mode `0600`;
a new key is 32 random bytes, shown once, and only its id, person, label and SHA-256
digest are stored. The operator token is not in this file and these verbs cannot list
or cancel it. The daemon re-reads the file for authentication, so a cancel applies to
the next request. The auth change takes the contract to 2.2. There are no per-key
scopes; M11-9 adds person attribution and M11-10 adds room access.
*Done when* tests cover a key added, used, listed and cancelled with no restart; a
cancelled key refused with `401`; a key that works after a restart; and no key added by
this story in clear text on disk; and `SECURITY.md`'s "Scope" states the safety note.

**M11-9 · Each message and action has the person's name · M · needs M11-8**
After M11-8 a key names a person, but a request records only the participant sender. The
`from` in a request body names the participant that sent a message, not the person
(M8-1); the daemon trusts it as before (K6). After this story, the daemon takes the
person's name from the key and records it beside the participant sender. A body
cannot claim a person's name, and `from` keeps its M8-1 meaning and checks. Both screens
show who sent each message. This re-opens K6 (`docs/CONTRACT-PLAN.md`), and changes
`docs/CLIENT-API.md`'s sentence that the daemon trusts `from` because every accepted
key is trusted. The contract gets a minor version.
*Done when* tests cover two keys of two people sending to one room, each line with the
right person and participant sender, a forged person name that changes nothing, M8-1's
`from` checks unchanged, and both screens' labels; and `docs/CLIENT-API.md` no longer says
the daemon trusts `from` because every accepted key is trusted.

### Part 4 — Sharing

**M11-10 · Room owner and members · L · needs M11-9**
A room has one owner, the person who made it, and a list of members. A person sees only
the rooms they own or are a member of; another room answers `404`, as a missing one
does. Only the owner deletes a room or changes its members. Members talk in it and
answer its agents' questions.
A room saved before this story has no owner; it belongs to the operator. The contract
gets a minor version.
**Gap:** runs have no owner. The pickup decides who sees a detached run.
*Done when* tests cover an old room restoring as the operator's, a room hidden from a
non-member, shown once they are added and hidden again once removed; a refused delete and
member change by a member; and a question answered by a member.

**M11-11 · One hall for each person · S · needs M11-10, M11-1**
Each person has their own hall, made the first time they connect. M11-1's hall is the
operator's. A person can add members to their hall, as to any room.
**Amended 2026-11-25 (D1):** a hall is no longer a room, and M11-15 leaves no hall
record. This story adds one, moves each chat into its person's hall, and changes the
`/chats` API, so the contract gets a version. A shared hall shares every chat in it, so
the pickup decides whether a hall takes members at all, or whether a room is the place
to share.
*Done when* tests cover two people with two halls, a hall hidden from another person,
and a hall shared by adding a member.

---

## M12 — A smaller, safer core

**Added 2026-11-24.** The layers hold, but four files carry much of the logic:
`core/room.ts` (3,222 lines), `daemon.ts` (2,804), `cli.ts` (2,003) and
`protocol/agent.ts` (1,355). Some rules are written down but not checked, and a few
small holes are known. M12 splits the two biggest files before M11 makes them bigger,
and closes the holes. Every story keeps behaviour the same, except M12-4, M12-6,
M12-10b and M12-11, which change it on purpose.

**Decided 2026-11-24** (with the person):

- **D1. M12 runs beside M11.** The small stories go first. M12-8a and M12-8b land before
  M11-3, which changes `core/room.ts` a lot. M12-7a and M12-7b land before M11-8, which
  adds keys to the daemon. M11-4..M11-6 touch other files and need neither. M11-7
  follows M11-8, so it waits for M12-7b too.
  **Amended 2026-11-25 (M11 D1, D3):** M11-3 is dropped. M12-8c lands after M12-8b and
  before M11-12, whose chat is built from the parts M12-8c frees from the room.
- **D2. The scope.** In: one git helper, the import rule, the DTOs, the permission scope,
  the async listener, the run writer, the daemon and room splits, the security parts of
  `protocol/agent.ts`, the CLI parser, and a bound on a kept title. To the backlog, each
  with a trigger: dropping old runs, rooms and decisions from memory, a neutral folder
  for the contract, and splitting the TUI files.
- **D3. `ask` and `safe` never send `allow_always`.** One "allow" is one write on our
  side (#310), but the harness that hears "always" may stop asking for that tool. Only
  `auto` may send it. M1a-5 recorded two option lists (2026-09-02, #13): claude-agent-acp
  0.49.0 and copilot 1.0.80 both offered `allow_once` beside `allow_always`. Those builds
  are older than the registry's pins, and codex, kimi and opencode's ask for a write
  outside the root have no record. M12-4 measures all five first.
- **D4. Only the run writer is fixed now.** A daemon that boots beside a live CLI run
  shows it as `killed` until its next restart. M12-6 fixes that. Two processes can also
  race on `git worktree` commands for one repository, but nobody has seen it, so it goes
  to the backlog. So does sending every run through the daemon: it is cleaner, but it is
  a product change of its own.
- **D5. The CLI refuses a flag it does not know**, and names it. A typo such as
  `--cdw` must not run in the wrong folder in silence. `core/config.ts` refuses an
  unknown key for the same reason. The change gets a `CHANGELOG.md` line.

**The build order:** M12-1..M12-6 first, in any order. M12-7a → M12-7b and M12-8a →
M12-8b can run side by side, each before its M11 story. M12-9 after M12-4. M12-10a →
M12-10b, and M12-11, at any time.
**Amended 2026-11-25:** M12-8b → M12-8c, before M11-12.

### Part 1 — Small fixes

**M12-1 · One git helper · M · needs nothing**
`core/worktree.ts`, `core/merge.ts`, `core/sweep.ts` and `core/diff.ts` each start `git`
with their own copy of `git()`, and three have their own `tryGit()`. The copies differ:
some trim the output, one sets a 64 MB buffer, one accepts exit code 1 from `git diff`,
and `tryGit` hides every error. A new `core/git.ts` holds `git`, `tryGit` and
`gitWithInput`, and the four files use it. The output is raw by default, with no trim,
because a path can start or end with a space. A failure is a `GitError` with the exit
code, stdout and stderr. Each call names the exit codes it accepts and its buffer. A path
that a program reads uses `-z`. `git worktree list` is the one that does not today:
`core/sweep.ts`'s `listWorktrees` splits it on newlines, so a worktree path with a
newline reads as two (seen on 2026-11-24 with git 2.43). The sweep deletes, so it must
not guess. Two calls stay as they are: `cli.ts`'s one `git` call is synchronous
(`execFileSync`), and `core/loop.ts`'s `gitTop` starts no git at all. `AGENTS.md`'s
table gets a row for `core/git.ts`. **Amended 2026-11-29 (M11-6, #480):** `gitTop`
moved from `client/loop.ts` to `core/loop.ts`; it still starts no git, so the client
layer exception is gone.
**Decided 2026-11-24:** Git 2.36 is the oldest supported version, and the README
names it. Below 2.36 the sweep refuses to reap and says why.
*Done when* tests cover a worktree path with a newline, a path with spaces and non-ASCII
letters, leading and trailing spaces kept, exit code 1 accepted for `diff` and refused
elsewhere, a folder that is not a repository, output larger than the default buffer, and
input on stdin; and no file in `core/` starts `git` except `core/git.ts`.

**M12-2 · No import loops, and one test for the whole import rule · S · needs nothing**
`core/config.ts` and `core/sweep.ts` import each other: config takes
`DEFAULT_RETENTION_MS` from sweep, and sweep takes `resolveRetentionMs` from config.
`chat/tui/question.ts` and `chat/tui/panel.ts` import each other too, one side with a
type only. `core/config.ts` takes over `DEFAULT_RETENTION_MS`, and `EDITOR_THEME` moves
to a small file in `chat/tui/`. Today `tests/chat-piped.test.ts` checks the import rule
for `chat.ts`, `chat/` and `client/` only. That check moves to its own file and covers
the whole source tree: `protocol/` imports no `core/`, `client/`, `chat/` or daemon file;
`core/` imports no `client/`, `chat/` or daemon file; `client/` imports only `client/`
and `protocol/types.ts`; the exceptions `AGENTS.md` names are listed by name; and no
import loop exists at run time. A type-only import stays allowed, as today.
*Done when* the checker is tested on a small made-up graph for each rule and for a loop,
the test passes on the tree, and the two loops are gone.

**M12-3 · DTOs for the three core shapes · S · needs nothing**
`GET /permissions` and `GET /permissions/:id` send the objects of `core/permissions.ts`
as they are. `GET`, `PATCH` and `PUT /config` send `{ root, ...projectConfigView(root) }`.
So a field added in `core/` reaches every client with no type error. `daemon/dto.ts`
gets `toPendingDecision`, `toPermissionDecision` and `toConfigView`. Each copies the
fields the contract names, one by one, nested ones too: a decision's `diff`, and each
config row. The header of `client/contract.ts` says three shapes, not four: a run's
report already goes through `toTaskDto`. No reply changes.
*Done when* tests add an unknown field at the top and in a nested object of each core
shape and find it in no reply, and every existing daemon test passes unchanged.

**M12-4 · `ask` and `safe` never send `allow_always` · M · needs nothing**
D3. First, `docs/FINDINGS.md` records which option kinds each harness offers, for every
request it was measured to send. claude, copilot, codex and kimi
(`measured.asksPermission`) run one edit, and one request of each kind the policy
approves with no question: `READ_ONLY_KINDS` in `core/policy.ts`, today `read`, `search`
and `fetch`. opencode runs a write outside the root: it asks for that one, though its
flag is `false` (§M9-1 re-measure, and `AGENTS.md`). claude and copilot are measured
again, because M1a-5's record (2026-09-02, issue #13) is on older builds; the new
section becomes the owner, and M1a-5's lines point to it. The same edit fixes the
`asksPermission` line near the top of `docs/FINDINGS.md`, which still says the policy
has no jurisdiction over opencode: §M9-1 re-measure found that it does, for that one
request. This matters where a yes would become a refusal: under `safe` and `ask`, a
read-only kind is allowed with no question, and under `ask`, a person may say yes to
opencode's outside write. If a harness offers only `allow_always` there, the person
decides before the change lands.
A policy answers `true` or `false`, so `pickOption` cannot tell which mode said yes,
and it takes `allow_always` when no `allow_once` is offered. A policy answer gains a
scope: `once` or `session`. `true` still means `once`. `ask` and `safe` answer `once`;
`auto` answers `session`. Under `once`, `pickOption` takes only `allow_once`, and returns
`null` when there is none, so the request is refused as one with no match is. Under
`session` it keeps today's order. A room reads its mode at each request, so a mode change
counts from the next request. Our own rule does not change: one approval is one write of
the bytes the person saw (#310). The top of `protocol/agent.ts` states the rule, and
`CHANGELOG.md` gets a line.
*Done when* `docs/FINDINGS.md` records the option kinds of every entry that sends a
permission request, for an edit and for each kind in `READ_ONLY_KINDS`, opencode's
outside write included, M1a-5's record points to it, and the `asksPermission` line no
longer says the policy has no jurisdiction over opencode;
and tests cover the `always-menu` attack (`hostile-agent.mjs`) refused under
`ask` with no write; a new `hostile-agent.mjs` scenario, one attack as `AGENTS.md` asks,
that offers only `allow_always` for a read-only tool, refused under `safe`; the
`always-menu` attack under `auto` given `allow_always`, with the one-write rule still
held; and a room switched from `auto` to `ask` refusing the next such request.

**M12-5 · The bus catches an async listener's rejection · XS · needs nothing**
`core/events.ts` catches a listener that throws. But TypeScript lets an `async` function
stand where a `void` callback is wanted, and its rejected promise skips the `try`. It
becomes an unhandled rejection, which can end the process. The listener type becomes
`void | Promise<void>`. The bus still calls each listener in order and does not wait for
it. A returned promise gets a `.catch` that logs, as a throw does.
*Done when* tests cover an async listener that rejects: the error is logged, no unhandled
rejection occurs, and the next listener still gets the event.

**M12-6 · `run.json` names its writer · S · needs nothing**
D4. A CLI `run --file` in an added repository writes `run.json`. A daemon that boots while
that run works reads `running` and rewrites the record as `killed`. The CLI's next write
puts the true status back, but the daemon shows `killed` until its own next restart. The
`ponytail:` note in `core/sweep.ts` names this. The record gains its writer's pid and `ps`
start time, as `children.json` has (`processIdentity`). The boot sweep leaves a record
alone while its writer is alive. A record with no writer, written before this story, is
read as today.
**Decided at pickup 2026-11-25 (#537):** the daemon does not adopt an externally owned
live run. `GET /runs` and `kapelle ps` omit it, and its `run.json` is its live view.
`DELETE /runs/:id` reads that record and answers `409 run_not_owned` while its writer is
alive. The record uses `writer: { pid, startedAt }`; a live writer is left alone and
named in a boot notice. Issue #127's `failed` wording is stale: M5-5's `killed` remains
the rewrite for a dead writer or an old record with no writer.
*Done when* tests cover a live CLI run kept `running` across a daemon boot, a record whose
writer died rewritten as `killed`, and an old record with no writer read as today; and
the `ponytail:` note is gone.

### Part 2 — The big splits

**M12-7a · The daemon's boot apart from its app · L · needs nothing**
`daemon.ts` starts a server when it is imported, and holds about 18 maps and flags at
module level. So each part that needs a test was cut out by hand into `daemon/`, and the
rest is tested only by starting a daemon. `daemon/main.ts` does the arguments, the claim,
the sweep, the restore, the signals and the listen. `daemon/app.ts` exports
`createDaemonApp(deps)`, and importing it starts nothing. Its state sits in small owners,
each with one job: runs, child processes, idempotency keys and rooms. It is not one big
state object. `daemon.ts` stays the entry that the bin and `kapelle daemon start` load.
No route changes. A daemon-wide cap on live harnesses, if one is ever wanted (R40), goes
in `daemon/app.ts`. `AGENTS.md`'s rows for `daemon.ts` and `daemon/` change.
*Done when* a test imports `daemon/app.ts`, serves real HTTP on port 0 in its own process,
and covers one run route and one room route; the subprocess tests for start, claim,
signals and crash recovery pass unchanged; and so does the rest of the suite.

**M12-7b · A route table · M · needs M12-7a**
`route()` is a 167-line `if / else if` chain with eight regular expressions. It becomes
one table of `{ method, pattern, handler }`. The handlers move to
`daemon/routes/runs.ts`, `daemon/routes/rooms.ts` and `daemon/routes/harnesses.ts`
(`routes/`, because `daemon/run.ts` and `daemon/rooms.ts` already exist). The `Host`
check and the token check stay in front of every route, in one place. An unknown path or
a wrong method answers as today. No framework. `AGENTS.md`'s `daemon/` row names
`daemon/routes/`.
**Decided at pickup 2026-11-25 (#539):** the handlers' bodies, and the state only they
use, move out of `createDaemonApp`, not only the table rows. Each routes file returns its
rows, and a stop hook when it owns work that a shutdown must end. A fourth file,
`daemon/routes/repos.ts`, takes `/repos` and `/config`: adding a repository checks its
config, and `/config` answers only for an added one. `GET /version` stays in
`daemon/app.ts`, as it has no state. `/permissions` goes to `runs.ts`, as only a run puts
a decision on that queue. A wrong method stays `404 no_route`, and a path id is passed on
as sent, not decoded.
*Done when* every route's tests pass unchanged, a test walks the table and shows that
each route is reached only after the `Host` and token checks, and `AGENTS.md`'s table
names `daemon/routes/`.

**M12-8a · `core/room.ts`: the types, the checks and the record in their own files · M · needs nothing**
`core/room/types.ts` takes the shared types, the constants and `RoomRefusal`, and imports
nothing from `core/room.ts`. It comes first, because the checks throw `RoomRefusal`.
`core/room/validate.ts` takes `roomAgent`, `roomAgents`, `participantChanges` and the
`check*` functions. `core/room/record.ts` takes `roomFile`, `writeRoomRecord`,
`readRoomRecord`, `crashed` and the tombstone functions. Callers import from the new
files. Each new file's header takes the rules of `core/room.ts`'s header that are about
it, and `core/room.ts`'s header keeps the rest. `AGENTS.md`'s table gets a row for
`core/room/`.
*Done when* the suite passes unchanged, the import test finds no new loop,
`core/room.ts` holds no check and no record function, and `AGENTS.md`'s table names the
new files.

**M12-8b · `core/room.ts`: turns and participants · L · needs M12-8a**
`buildRoom` (about 845 lines) and `createParticipant` (about 970) share state through
closures, so a change to the turn queue can break a revive or a save with nothing in
sight. The shared state gets names, in small types with one job each, not one big state
object. Then `core/room/turns.ts` takes the queue and the busy refusal, and
`core/room/participant.ts` takes the spawn, the revive with `session/load`, the mode sent
again, the model and the level. `Room` stays the one public interface. Checkout work
still calls `core/worktree.ts`. `AGENTS.md`'s `core/room/` row names the two new files,
and its rules that say "see the top of `core/room.ts`" point to the file that now holds
each rule.
**Decided at pickup 2026-11-26 (#541):** the turn cap stays in `core/room.ts`. It is
already the room's, in the room's `send`, and only a room's orchestrator has one, so it
never moves to `turns.ts`.
*Done when* the suite passes unchanged, including the multi-turn and revive tests
against `mock-agent.mjs`; each rule in today's header of `core/room.ts` sits in exactly
one header; and `AGENTS.md`'s table and rules point to the right files.

**M12-8c · The agent parts work without a room · M · needs M12-8b**
M11-12's chat is one agent with no room (M11 D1), so it needs the parts M12-8b moves,
free of the room. Today they still take room things:

- `createParticipant` takes `roomId`, `onAnswer` (the reply to a sender, which looks up
  the orchestrator), the room's `notices`, `dismissed` and the room's one watchdog.
- Adding and removing a participant stay in `buildRoom`: opening its place
  (`roomPlaces`), the start, the rollback of a failed add, the release of its checkout,
  and `recordOf`.
- One participant's record is checked inside `readRoomRecord`, and `ParticipantRecord`
  is the room's own type.

The parts take an owner instead: an owner id, a hook for a turn's end, the owner's
notices and its stop flag, and a watchdog of their own or a shared one. The queue and
the busy refusal stay with the agent. The turn cap stays in the room (decided
2026-11-26, #541). Adding, removing and saving one participant move out of `buildRoom`.
One participant's record gets its own check in `core/room/record.ts`. None of the new
files imports `core/room.ts`. `Room` works as today.
*Done when* a test runs one participant with no `Room`, against `mock-agent.mjs`: two
turns, a pause, a revive with `session/load`, and a remove that releases its checkout;
the import test shows the new files import nothing from `core/room.ts`; and the rest of
the suite passes unchanged.

### Part 3 — The protocol and the CLI

**M12-9 · `protocol/agent.ts`: the security parts in their own files · M · needs M12-4**
`protocol/agent.ts` mixes the child process, JSON-RPC, the ACP calls, the path guard, file
reads and writes, `pickOption`, the write decisions and stderr. `pickOption`, which is
pure, and the path guard move to their own files. The guard calls `realpath`, so its name
and header say that it reads the disk. The JSON-RPC framing moves too. `AcpAgent` stays
the one public class, and the `toolCallId` map and `#writeDecisions` stay in it
(`AGENTS.md`). Check every step against `mock-agent.mjs` and `hostile-agent.mjs` first.
The 32 MiB line check stays as its `ponytail:` note says. `AGENTS.md` changes too: its
table gets a row for each new `protocol/` file, and each of its rules that says "see the
top of `protocol/agent.ts`" points to the file that now holds that rule.
*Done when* every `mock-agent.mjs` and `hostile-agent.mjs` test passes unchanged, the guard
and `pickOption` have tests of their own, and `AGENTS.md`'s table and rules point to the
right files.

**M12-10a · The CLI's flags today, pinned by tests · S · needs nothing**
`cli.ts` parses its flags by hand. Before that changes, tests record what each verb does
with: a flag before the verb, a flag with no value, a flag given twice, a value after a
boolean flag, `--`, the arguments `kapelle chat` passes on to `chat.ts`, an unknown flag,
and each usage error. Today at least `kapelle workspace --bogus` ignores the unknown flag.
*Done when* each verb in `kapelle --help` has these cases, and the test file's header
lists the verbs that ignore an unknown flag today.

**M12-10b · The CLI parses with `parseArgs` and refuses an unknown flag · M · needs M12-10a**
D5. `cli.ts` uses `parseArgs` from `node:util`, as `chat.ts` and
`daemon/main.ts` do. It is strict, sets `allowPositionals`, and keeps one option list per
verb, still in `cli.ts`. An unknown flag is refused with its name and the verb's usage.
The refusals that are product rules stay, such as `--agent` beside `--file`.
`CHANGELOG.md` names the change. Moving verbs into a `cli/` folder is not part of this
story. #394 clears old pi-lens warnings in the same file; take it with this story or just
before it.
*Done when* M12-10a's tests pass unchanged, except the unknown-flag cases. Unknown
flags now expect the refusal; `--`, repeated value flags and missing-value handling,
including its wording, may change to `parseArgs`' behaviour.
**Decided at pickup 2026-11-27 (#544):** #394 landed first, as `f64e1e8`. `chat` and
`daemon start` keep their parsers in their own files; `cli.ts` parses the other leaves.

**M12-11 · A harness's title is cut before it is kept · S · needs nothing**
D2. A tool call's title comes from the harness, and only the 32 MiB line limit bounds it.
`AcpAgent` keeps each settled tool call's title for the life of a room, and
`core/permissions.ts` keeps each settled decision's title for the life of the daemon (its
`ponytail:` note). Both cut the title to a fixed length when the entry settles. A
question about a live call still shows the whole title. A late question, about a call
that has already settled, shows the cut title: `#requestPermission` reads the kept title
when the request carries none (`protocol/agent.ts`). That is the cost of the bound. The
event log still holds the whole line.
A client sees the change: `GET /permissions/:id` sends a settled decision's `title`
(`PendingDecision.title` in `client/contract.ts`). So `docs/CLIENT-API.md` says the title
is cut, as it already says for `input` and `diff`, and `CHANGELOG.md` gets a line.
`GET /permissions/:id` is a stable part, so the cut bumps the contract version
(`docs/CLIENT-API.md`).
**Gap:** the length, which the pickup picks from what the screens show; and which
number the cut bumps. `major` is for a change that can break a client and `minor` for
an addition, and a shorter field is neither.
*Done when* tests cover a long title cut in both maps, a short title kept whole, a
question about a live call with the whole title, a late question about a settled call
with the cut title, the event log line unchanged, and `GET /permissions/:id`
for a settled decision with a long title; `docs/CLIENT-API.md` states the cut; and the
`ponytail:` note in `core/permissions.ts` says what is bounded now.

---

## Critical path

```text
M0 ─ M1a ─ M1b ─ M1c ─ M2
  ├─ M3  (pipeline, DAG, worktrees; runs only)
  ├─ M6-0 ─ M6-1   (done: the spike landed, the room model designed)
  └─ M5-1..M5-6    (done: the contract document and the shared wire rules)
```

**The path to the TUI (amended 2026-09-26).** The spine, in order:

```text
M5-10a ─ M6-2 ─ M6-6a ─ M6-3 ─ M6-4 ─┬─ M6-10 ─ M4-2 ─ M4-5 ─ M6-11a
                                      ├─ M6-5 ─ M4-3 ─ M4-7..M4-12 ─ M4-6 ─ M4-13
                                      ├─ M6-7a ─ M6-7b
                                      └─ M6-8 (superseded by M8)
M6-6a ─ M6-6b ─ M6-11b
```

**Amended 2026-10-13 (#278):** the spine has landed except M4-13 and M6-6b → M6-11b.
M6-8 was superseded by M8 on 2026-10-12. M3 is parked: each of its stories is Deferred
on the board. **Amended 2026-10-15:** M4-13 landed too (#249), so only M6-6b → M6-11b
is left.

The edges the drawing leaves out: **M4-1** needs M6-0 and M5-10a, and **M4-2** needs M4-1
too. **M4-5** also needs M6-5. **M4-3** also needs M4-2 and M5-4. **M6-7b** also needs the
**M0-9** probe. **M6-11b** also needs M4-5. **M6-11a** and **M6-11b** also need M4-6, for
the diff view. **M4-4** needs M4-2. **M6-9** needs M6-5 and M4-2. **M6-7a** needs only
M6-2, but goes after M6-4, which changes the log line it saves. Its chat half and
**M4-11** change the same poll, in either order.

Off the path, because the TUI shows no run (R16): M5-7, M5-8, M5-9, M5-10b and M5-11.
M5-11 adds an idempotency test *if* M5-7 has landed — a condition, not a dependency. No
story freezes the contract while the project is private (M5-11). **M5-10a is the gate:**
both M4-1 and M6-2 need it, and it is ready now. **Amended 2026-10-13 (#278):** M5-10a
landed on 2026-09-26 (#142).

**M7 (added 2026-10-09)** runs beside M6. M7-2 also needs #240.

```text
M7-1 ─┬─ M7-2
      └─ M7-3
M7-4, M7-5   (need nothing)
M7-6 ─ M7-7
```

**M8 (added 2026-10-12)** stands on work that is done: M6-6a's worktree for each
participant, M6-11a's fast-forward and R44's roles. It needs nothing that is open. M8-4
also needs M8-3, and M8-9 needs M8-3 too.

```text
M8-1 ─┬─ M8-2 ─┬─ M8-4 ─┬─ M8-5
      │        │        └─ M8-9
      │        ├─ M8-6
      │        ├─ M8-7
      │        └─ M8-8
      └─ M8-3
```

**M9 (added 2026-10-15)** needs nothing that is open. More stories will join it.

```text
M9-1 ─┬─ M9-3 ─┬─ M9-4 ─ M9-5 ─┬─ M9-5b ─ M9-5c ─ M9-5d
M9-2 ─┘        └─ M9-3b        └─ M9-6 ─ M9-9 ─ M9-9b
M9-7 ─ M9-8a
M9-1..M9-7, M9-3b, M9-5b, M9-5c, M9-5d, M9-8a ─ M9-8   (the first publish)
```

**M10 (added 2026-11-13)** needs nothing that is open, and none of its stories needs
another. M10-1 and M10-3 are done.

**M11 (added 2026-11-13)** needs nothing that is open. Its build order is in its own
section. **Amended 2026-11-24:** M11-3 needs M12-8b, and M11-8 needs M12-7b (M12 D1).
**Amended 2026-11-25:** M11-3 is dropped, and the chats need M12-8c (M11 D1).

```text
M11-1 ─ M11-2
M12-8c ─ M11-12 ─ M11-14 ─ M11-13 ─┬─ M11-15
                                    └─ M11-16
M11-4 ─┬─ M11-5 ─┬─ M11-7
       └─ M11-6 ─┤
M11-8 ───────────┘
M11-8 ─ M11-9 ─ M11-10 ─ M11-11   (M11-11 also needs M11-1)
```

**M12 (added 2026-11-24)** needs nothing that is open, and runs beside M11. Its build
order is in its own section.

```text
M12-1, M12-2, M12-3, M12-5, M12-6, M12-11   (need nothing)
M12-4 ─ M12-9
M12-7a ─ M12-7b ─ M11-8
M12-8a ─ M12-8b ─ M12-8c ─ M11-12
M12-10a ─ M12-10b
```

Three things are worth pulling forward, because everything queues behind them:

1. ~~**M0-3.**~~ **Done 2026-08-21.** It did delete one story and rescue the other: M3-5 is
   cut to documentation, M3-6 survives without it. The containment label M1a-4 ships is now
   two fields, `shell` and `argvChannel`.
   **M0-8, its would-be successor, resolved instead of run** — `87cbfe3` had already
   advertised the flag, and `FINDINGS.md` records the result: no fourth
   `argvChannel` value, so M1a-4's type is settled on the two fields M0-3 established.
2. **M1a-2.** Every later module types against it, and it is the story that earns the
   TypeScript decision.
3. **The eleven decision halves** listed under *Decide before M1a starts*.

~~M3-5 and M3-6 are the only stories here that may evaporate entirely.~~ **Settled:** M3-5
evaporated, M3-6 did not — it now depends on `argvChannel` rather than on M3-5. M3's
capacity is one large story lighter.

---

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
  (2026-10-09). *Trigger:* a request; the person sees it once per start.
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
