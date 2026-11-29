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

import {
  addPerson,
  addPersonKey,
  cancelPersonKey,
  listPeople,
  peopleFile,
  personKeyDigests,
  readPeople,
} from "../people.ts";

function fixture(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), "kapelle-people-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "people.json");
}

test("a key is shown once, stored as a digest, and listed without secrets", (t) => {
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
    createHash("sha256").update(added.clearKey).digest(),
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

test("a cancelled key disappears immediately and leaves the other key alone", (t) => {
  const file = fixture(t);
  addPerson("Alice", file);
  const first = addPersonKey("Alice", "laptop", file);
  const second = addPersonKey("Alice", "laptop", file);
  assert.notEqual(first.key.id, second.key.id);

  cancelPersonKey(second.key.id, file);
  assert.deepEqual(
    listPeople(file)[0]?.keys.map((key) => key.id),
    [first.key.id],
  );
  assert.deepEqual(personKeyDigests(file), [
    createHash("sha256").update(first.clearKey).digest(),
  ]);
  assert.throws(() => cancelPersonKey(second.key.id, file), /does not exist/);
});

test("a bad or unsafe file contributes no accepted keys", (t) => {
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
  const dir = mkdtempSync(join(tmpdir(), "kapelle-people-state-"));
  const before = process.env.XDG_STATE_HOME;
  process.env.XDG_STATE_HOME = dir;
  t.after(() => {
    if (before === undefined) delete process.env.XDG_STATE_HOME;
    else process.env.XDG_STATE_HOME = before;
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(peopleFile(), join(dir, "kapelle", "people.json"));
});
