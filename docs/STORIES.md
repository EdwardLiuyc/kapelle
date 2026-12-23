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
two were indistinguishable. Each of the ten now carries a date in its story, in
`docs/stories/M1a.md`, `docs/stories/M1b.md` or `docs/stories/M1c.md`; story-local decisions
elsewhere in the milestone files were not in the retro's scope and are unchanged.

---

## Milestones

This file is the index. Each milestone's stories are in their own file in
`docs/stories/`, named by the part of the story ID before the dash: story `M6-7b` is in
`docs/stories/M6.md`. Named work with no milestone, which has no status, is in
[`docs/stories/backlog.md`](stories/backlog.md). `AGENTS.md` says which of them to read.

The status is kept here only. A milestone file never moves when its status changes, so
links to it stay good. Take the status from the open issues and the project board, not
from the milestone number. The PR that changes a milestone's status also changes its row.

- **done** — every story is closed.
- **active** — a story is being worked on, or is next.
- **partial** — some stories are closed; the rest wait on the board, and none is next.
- **parked** — no story is started, and each one is Deferred on the board.

| milestone | status |
| --- | --- |
| [M0 — Reconnaissance](stories/M0.md) | done |
| [M1a — Toolchain and protocol core](stories/M1a.md) | done |
| [M1b — Runs, worktrees, results](stories/M1b.md) | done |
| [M1c — Watchdog, merge, and the M1 bar](stories/M1c.md) | done |
| [M2 — Daemon](stories/M2.md) | done |
| [M3 — Pipeline, DAG, terminals](stories/M3.md) | parked |
| [M4 — TUI](stories/M4.md) | done |
| [M5 — Client contract](stories/M5.md) | partial |
| [M6 — Rooms](stories/M6.md) | partial |
| [M7 — TUI look and feel](stories/M7.md) | done |
| [M8 — Orchestrator](stories/M8.md) | partial |
| [M9 — First release](stories/M9.md) | done |
| [M10 — First steps](stories/M10.md) | done |
| [M11 — The house](stories/M11.md) | active |
| [M12 — A smaller, safer core](stories/M12.md) | done |
| [M13 — Windows, the core features](stories/M13.md) | active: M13-14 and M13-12 are left |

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

**M11 (added 2026-11-13)** needs nothing that is open. Its build order is in
`docs/stories/M11.md`. **Amended 2026-11-24:** M11-3 needs M12-8b, and M11-8 needs M12-7b (M12 D1).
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
order is in `docs/stories/M12.md`.

```text
M12-1, M12-2, M12-3, M12-5, M12-6, M12-11   (need nothing)
M12-4 ─ M12-9
M12-7a ─ M12-7b ─ M11-8
M12-8a ─ M12-8b ─ M12-8c ─ M11-12
M12-10a ─ M12-10b
```

**M13 (added 2026-12-12)** needs nothing that is open. Its build order is in
`docs/stories/M13.md`.

```text
M13-0 ─ M13-1 ─┬─ M13-1b ─┬─ M13-2 ─ M13-6a ─┬─ M13-6b ─┐
               │          │                  └─ M13-6c ─┤
               │          └─ M13-4 ─────────────────────┤
               ├─ M13-3 ─ M13-5 ────────────────────────┤
               └─ M13-7a, M13-7c, M13-8, M13-9 ─────────┴─ M13-10 ─ M13-11 ─ M13-12
M13-7b, M13-9b   (need nothing; M13-10 needs them)
M13-13           (needs M13-1; M13-11 needs it)
M13-14           (needs M13-3; no release until it and M13-11 are merged)
#658             (needs #657 and M13-13; M13-11 needs it)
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
