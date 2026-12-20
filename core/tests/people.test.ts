/**
 * People and access keys (`core/people.ts`, M11-8). The file is the stable
 * source across a restart and the only place a key's digest survives; these
 * tests prove it never carries the clear key and that a bad file fails closed
 * for person-key authentication.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { unixOnly } from "../../integration/helpers.ts";
import {
  addPerson,
  addPersonKey,
  cancelPersonKey,
  listPeople,
  peopleFile,
  personKeyDigests,
  readPeople,
} from "../people.ts";
import { realPathSyncOnDisk } from "../runtime.ts";

function fixture(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "kapelle-people-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "people.json");
}

test("a key is shown once, stored as a digest, and listed without secrets", {
  skip: unixOnly("a Unix mode"),
}, (t) => {
  const file = fixture(t);
  const person = addPerson("Alice", file);
  assert.deepEqual(person, { name: "Alice", keys: [] });

  const added = addPersonKey("alice", "laptop", file);
  assert.match(added.clearKey, /^[0-9a-f]{64}$/);
  assert.equal(added.person, "Alice");
  assert.equal(added.key.label, "laptop");

  const text = readFileSync(file, "utf8");
  assert.equal(text.includes(added.clearKey), false);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(text), {
    people: [
      {
        name: "Alice",
        keys: [
          {
            id: added.key.id,
            label: "laptop",
            sha256: createHash("sha256").update(added.clearKey).digest("hex"),
          },
        ],
      },
    ],
  });
  assert.deepEqual(personKeyDigests(file), [
    {
      person: "Alice",
      digest: createHash("sha256").update(added.clearKey).digest(),
    },
  ]);
  assert.deepEqual(listPeople(file), readPeople(file).people);
});

test("people are unique without case and the operator name is reserved", (t) => {
  const file = fixture(t);
  addPerson("Alice", file);
  assert.throws(() => addPerson("alice", file), /already exists/);
  assert.throws(() => addPerson("operator", file), /reserved/);
  assert.throws(
    () => addPersonKey("missing", "laptop", file),
    /does not exist/,
  );
});

test("names and labels are bounded, visible text", (t) => {
  const file = fixture(t);
  const longName = "x".repeat(64);
  assert.equal(addPerson(longName, file).name, longName);
  for (const name of [
    "",
    " ",
    "x".repeat(65),
    "bad\nname",
    "bad\u0000name",
    "bad\u007fname",
    "bad\u0085name",
    "bad\u200bname",
    "bad\u202ename",
    "bad\u2028name",
  ]) {
    assert.throws(
      () => addPerson(name, file),
      (err: unknown) =>
        err instanceof Error &&
        /1-64 visible characters/.test(err.message) &&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(err.message),
      JSON.stringify(name),
    );
  }

  const label = "y".repeat(64);
  const added = addPersonKey(longName, label, file);
  assert.equal(added.key.label, label);
  for (const bad of [
    "",
    " ",
    "y".repeat(65),
    "bad\nlabel",
    "bad\u0000label",
    "bad\u007flabel",
    "bad\u0085label",
    "bad\u200blabel",
    "bad\u202elabel",
    "bad\u2028label",
  ]) {
    assert.throws(
      () => addPersonKey(longName, bad, file),
      (err: unknown) =>
        err instanceof Error &&
        /1-64 visible characters/.test(err.message) &&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(err.message),
      JSON.stringify(bad),
    );
  }
  assert.throws(
    () => addPersonKey("", "laptop", file),
    /1-64 visible characters/,
  );
  assert.deepEqual(listPeople(file), [{ name: longName, keys: [added.key] }]);
});

test("a cancelled key disappears immediately and leaves the other key alone", (t) => {
  const file = fixture(t);
  addPerson("Alice", file);
  const first = addPersonKey("Alice", "laptop", file);
  const second = addPersonKey("Alice", "laptop", file);
  assert.notEqual(first.key.id, second.key.id);
  assert.throws(() => cancelPersonKey("a".repeat(64), file), /key id must be/);

  cancelPersonKey(second.key.id, file);
  assert.deepEqual(
    listPeople(file)[0]?.keys.map((key) => key.id),
    [first.key.id],
  );
  assert.deepEqual(personKeyDigests(file), [
    {
      person: "Alice",
      digest: createHash("sha256").update(first.clearKey).digest(),
    },
  ]);
  assert.throws(() => cancelPersonKey(second.key.id, file), /does not exist/);
});

test("a non-string name is refused without terminal controls", (t) => {
  const file = fixture(t);
  writeFileSync(
    file,
    JSON.stringify({
      people: [{ name: { bad: "\u202e" }, keys: [] }],
    }),
    { mode: 0o600 },
  );
  assert.throws(
    () => readPeople(file),
    (err: unknown) =>
      err instanceof Error &&
      /must be a string/.test(err.message) &&
      !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(err.message),
  );
});

test("a key on a later person is cancelled without changing an earlier person", (t) => {
  const file = fixture(t);
  addPerson("Alice", file);
  addPerson("Bob", file);
  const alice = addPersonKey("Alice", "laptop", file);
  const bob = addPersonKey("Bob", "bridge", file);

  const cancelled = cancelPersonKey(bob.key.id, file);
  assert.deepEqual(cancelled, { person: "Bob", key: bob.key });
  assert.deepEqual(listPeople(file), [
    { name: "Alice", keys: [alice.key] },
    { name: "Bob", keys: [] },
  ]);
  assert.deepEqual(personKeyDigests(file), [
    {
      person: "Alice",
      digest: createHash("sha256").update(alice.clearKey).digest(),
    },
  ]);
});

test("a bad or unsafe file contributes no accepted keys", {
  skip: unixOnly("a Unix mode"),
}, (t) => {
  const file = fixture(t);
  addPerson("Alice", file);
  const added = addPersonKey("Alice", "laptop", file);

  chmodSync(file, 0o644);
  assert.throws(() => readPeople(file), /mode 0600/);
  assert.deepEqual(personKeyDigests(file), []);

  chmodSync(file, 0o600);
  writeFileSync(file, `{"token":"${added.clearKey}"}\n`, { mode: 0o600 });
  assert.throws(() => readPeople(file), /unknown field "token"/);
  assert.deepEqual(personKeyDigests(file), []);
});

test("a missing file means no people", (t) => {
  const file = fixture(t);
  assert.deepEqual(readPeople(file), { people: [] });
  assert.deepEqual(personKeyDigests(file), []);
  assert.deepEqual(listPeople(file), []);
});

test("the default path is under the guarded state directory", (t) => {
  const dir = realPathSyncOnDisk(
    mkdtempSync(join(tmpdir(), "kapelle-people-state-")),
  );
  const before = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = dir;
  t.after(() => {
    if (before === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = before;
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(peopleFile(), join(dir, "kapelle", "people.json"));
});
