/**
 * People and their access keys (M11-8). The daemon stores only SHA-256
 * digests: a clear key is printed when it is made and never written here.
 * `daemon.json`'s operator token is separate and is not in this file.
 *
 * The file lives under `stateDir()`, so it survives a daemon restart and is
 * outside every repository. Reads check that it is a plain file, not a link;
 * on Linux and macOS also that it is owned by this user with mode `0600`
 * (`shared/folders.ts`, D3). A missing file means no people; a bad file makes
 * person-key authentication fail closed, while the local operator token still
 * works.
 */

import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { replaceFileSync } from "../shared/files.ts";
import { notOwned } from "../shared/folders.ts";
import { stateDir } from "./runtime.ts";
import { oneLine } from "./text.ts";

export interface PersonKey {
  id: string;
  label: string;
  sha256: string;
}

export interface Person {
  name: string;
  keys: PersonKey[];
}

interface PeopleFile {
  people: Person[];
}

/** One accepted key's digest and the person it names. */
export interface KeyDigest {
  person: string;
  digest: Buffer;
}

/** The person the local operator token names. No person file entry can take
 *  it, so a line that says `operator` came from that token. */
export const OPERATOR_NAME = "operator";
const KEY_ID = /^k-[0-9a-f]{16}$/;
const SHA256 = /^[0-9a-f]{64}$/;

// `catch` binds unknown; this boundary checks the value's type.
// pi-lens-ignore: no-unknown-parameters
const messageOf = (err: unknown) =>
  err instanceof Error ? err.message : String(err);

class UnsafePeopleFile extends Error {}

export function peopleFile(): string {
  return join(stateDir(), "people.json");
}

function shownValue(value: unknown): string {
  const json = JSON.stringify(value);
  return oneLine(json === undefined ? String(value) : json);
}

// The people file is external JSON; these helpers decode its fields.
// pi-lens-ignore: no-unknown-parameters
function badText(value: unknown, field: string): string {
  // pi-lens-ignore: no-runtime-typeof
  if (typeof value !== "string") {
    throw new Error(`${field} must be a string; got ${shownValue(value)}.`);
  }
  const text = value.trim();
  // A stored name or label is printed as one line. Refuse anything the
  // terminal's one-line rule would change, including format and separator
  // characters that do not appear in a normal terminal.
  if (text.length === 0 || text.length > 64 || oneLine(text) !== text) {
    throw new Error(
      `${field} must be 1-64 visible characters; got ${shownValue(value)}.`,
    );
  }
  return text;
}

// pi-lens-ignore: no-unknown-parameters
function personName(value: unknown): string {
  const name = badText(value, "person name");
  if (name.toLowerCase() === OPERATOR_NAME) {
    throw new Error(
      `person name ${JSON.stringify(name)} is reserved for the local operator.`,
    );
  }
  return name;
}

// pi-lens-ignore: no-unknown-parameters
function keyLabel(value: unknown): string {
  return badText(value, "key label");
}

// The JSON file is an external boundary; each field is narrowed below.
// pi-lens-ignore: no-unknown-parameters, no-unsafe-dictionary-unknown
function objectOf(value: unknown, at: string): Record<string, unknown> {
  // pi-lens-ignore: no-runtime-typeof
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${at} must be a JSON object.`);
  }
  // The narrowed JSON object is the dictionary this parser reads.
  // pi-lens-ignore: no-unsafe-dictionary-unknown
  return value as Record<string, unknown>;
}

function fieldsOnly(
  // pi-lens-ignore: no-unsafe-dictionary-unknown
  object: Record<string, unknown>,
  allowed: readonly string[],
  at: string,
): void {
  const extra = Object.keys(object).find((key) => !allowed.includes(key));
  if (extra !== undefined) {
    throw new Error(`${at} has unknown field ${JSON.stringify(extra)}.`);
  }
}

function parsePeople(text: string, file: string): PeopleFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`${file} is not valid JSON: ${messageOf(err)}`);
  }
  const root = objectOf(parsed, file);
  fieldsOnly(root, ["people"], file);
  if (!Array.isArray(root.people)) {
    throw new Error(`${file}: "people" must be an array.`);
  }

  const names = new Set<string>();
  const ids = new Set<string>();
  const people = root.people.map((value, index) => {
    const at = `${file}: people[${index}]`;
    const raw = objectOf(value, at);
    fieldsOnly(raw, ["name", "keys"], at);
    const name = personName(raw.name);
    if (names.has(name.toLowerCase())) {
      throw new Error(`${at}: duplicate person ${JSON.stringify(name)}.`);
    }
    names.add(name.toLowerCase());
    if (!Array.isArray(raw.keys)) {
      throw new Error(`${at}: "keys" must be an array.`);
    }
    const keys = raw.keys.map((entry, keyIndex) => {
      const keyAt = `${at}.keys[${keyIndex}]`;
      const key = objectOf(entry, keyAt);
      fieldsOnly(key, ["id", "label", "sha256"], keyAt);
      if (typeof key.id !== "string" || !KEY_ID.test(key.id)) {
        throw new Error(`${keyAt}: "id" is not a key id.`);
      }
      if (ids.has(key.id)) {
        throw new Error(
          `${keyAt}: duplicate key id ${JSON.stringify(key.id)}.`,
        );
      }
      ids.add(key.id);
      if (typeof key.sha256 !== "string" || !SHA256.test(key.sha256)) {
        throw new Error(`${keyAt}: "sha256" must be 64 lowercase hex digits.`);
      }
      return {
        id: key.id,
        label: keyLabel(key.label),
        sha256: key.sha256,
      };
    });
    return { name, keys };
  });
  return { people };
}

/** The people file, or an empty one when it does not exist. */
export function readPeople(file = peopleFile()): PeopleFile {
  let text: string;
  try {
    // ponytail: lstat/read leaves a same-user swap window. D8 accepts that
    // boundary; openSync + fstatSync would close it if the rule changes.
    const refused = notOwned(file, lstatSync(file), {
      kind: "file",
      unix: {
        mode: (m) => m === 0o600,
        refusal:
          `${file} must be a plain file owned by you with mode 0600. ` +
          `Fix or remove it, then try again.`,
      },
    });
    if (refused) throw new UnsafePeopleFile(refused);
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { people: [] };
    }
    if (err instanceof UnsafePeopleFile) throw err;
    throw new Error(`cannot read ${file}: ${messageOf(err)}`);
  }
  return parsePeople(text, file);
}

// ponytail: local key management is one operator action at a time. The
// atomic rename keeps readers off partial files, but two concurrent verbs can
// lose one update; add a lock when management becomes concurrent.
function writePeople(file: string, data: PeopleFile): void {
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    chmodSync(tmp, 0o600);
    replaceFileSync(tmp, file);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

export function listPeople(file = peopleFile()): Person[] {
  return readPeople(file).people;
}

export function addPerson(name: string, file = peopleFile()): Person {
  const chosen = personName(name);
  const data = readPeople(file);
  if (data.people.some((p) => p.name.toLowerCase() === chosen.toLowerCase())) {
    throw new Error(`person ${JSON.stringify(chosen)} already exists.`);
  }
  const person = { name: chosen, keys: [] };
  data.people.push(person);
  writePeople(file, data);
  return person;
}

export interface AddedKey {
  clearKey: string;
  key: PersonKey;
  person: string;
}

export function addPersonKey(
  person: string,
  label: string,
  file = peopleFile(),
): AddedKey {
  const name = badText(person, "person name");
  const keyLabelValue = keyLabel(label);
  const data = readPeople(file);
  const entry = data.people.find(
    (p) => p.name.toLowerCase() === name.toLowerCase(),
  );
  if (entry === undefined) {
    throw new Error(`person ${JSON.stringify(name)} does not exist.`);
  }
  const ids = new Set(data.people.flatMap((p) => p.keys.map((k) => k.id)));
  let id: string;
  do {
    id = `k-${randomBytes(8).toString("hex")}`;
  } while (ids.has(id));
  const clearKey = randomBytes(32).toString("hex");
  const key = {
    id,
    label: keyLabelValue,
    sha256: createHash("sha256").update(clearKey).digest("hex"),
  };
  entry.keys.push(key);
  writePeople(file, data);
  return { clearKey, key, person: entry.name };
}

export function cancelPersonKey(
  id: string,
  file = peopleFile(),
): { person: string; key: PersonKey } {
  if (!KEY_ID.test(id)) {
    throw new Error(
      'key id must be "k-" followed by 16 lowercase hexadecimal digits.',
    );
  }
  const data = readPeople(file);
  for (const person of data.people) {
    const index = person.keys.findIndex((key) => key.id === id);
    if (index === -1) continue;
    const [key] = person.keys.splice(index, 1);
    // `findIndex` proved this key exists; the guard satisfies
    // `noUncheckedIndexedAccess`.
    if (key === undefined)
      throw new Error(`key ${JSON.stringify(id)} missing.`);
    writePeople(file, data);
    return { person: person.name, key };
  }
  throw new Error(`key ${JSON.stringify(id)} does not exist.`);
}

/** Digests accepted from people keys, each with its person's name, which the
 *  daemon records on what the key does (M11-9). An unreadable or unsafe file
 *  contributes no keys, so it cannot accidentally authenticate anyone. */
export function personKeyDigests(file = peopleFile()): KeyDigest[] {
  try {
    return readPeople(file).people.flatMap((person) =>
      person.keys.map((key) => ({
        person: person.name,
        digest: Buffer.from(key.sha256, "hex"),
      })),
    );
  } catch {
    return [];
  }
}
