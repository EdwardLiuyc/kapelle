# Stories: M1a

The index, the status of each milestone and how to read a story are in
[`docs/STORIES.md`](../STORIES.md).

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
