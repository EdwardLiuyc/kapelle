/**
 * Folder completion — `client/folder.ts`, story M4-5 (#181), which disk
 * counts with a daemon address set (M11-5, #479), and Windows paths, with
 * the daemon's own rules for its disk (M13-7b, #618).
 */

import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  rm,
  rmdir,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join, posix, sep, win32 } from "node:path";
import test, { type TestContext } from "node:test";
import { unixOnly, windowsOnly } from "../../integration/helpers.ts";
import { API_VERSION } from "../contract.ts";
import { checkVersion, type DaemonAddress } from "../daemon.ts";
import {
  absoluteFolder,
  completeDaemonFolder,
  completeFolder,
  expandHome,
  folderToSend,
} from "../folder.ts";

test("~ and ~/… are the home folder; nothing else changes", () => {
  assert.equal(expandHome("~"), homedir());
  assert.equal(expandHome("~/src"), `${homedir()}/src`);
  for (const p of ["~bob", "/a/~/b", "src"]) assert.equal(expandHome(p), p);
});

test("~\\ is the home folder on Windows only (M13-7b)", () => {
  assert.equal(expandHome("~\\src", win32), `${homedir()}\\src`);
  assert.equal(expandHome("~/src", win32), `${homedir()}/src`);
  // On Linux and macOS `\` is a name character.
  assert.equal(expandHome("~\\src", posix), "~\\src");
  for (const p of ["a/", "a\\", "~bob\\x"]) {
    assert.equal(expandHome(p, win32), p);
  }
});

test("a bare ~ completes like ~/", () => {
  // The same folder, so the same value and the same names under it.
  assert.deepEqual(completeFolder("~", "/"), completeFolder("~/", "/"));
  assert.ok(completeFolder("~", "/").value.startsWith("~/"), "not ~/");
});

test("Tab completes folders only, as far as they agree", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "folder-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const d of ["agent-team", "agent-notes", "apps", ".hidden"]) {
    await mkdir(join(root, d));
  }
  await writeFile(join(root, "agent-file"), "");

  // Many: the shared part, and the folders that still match. Never a file.
  assert.deepEqual(completeFolder(`${root}/ag`, "/"), {
    value: `${root}/agent-`,
    options: ["agent-notes", "agent-team"],
  });
  // One: filled in, with a slash after it, ready for the next Tab.
  assert.deepEqual(completeFolder(`${root}/agent-t`, "/"), {
    value: `${root}/agent-team/`,
    options: [],
  });
  // Hidden folders only when asked for.
  assert.deepEqual(completeFolder(`${root}/.h`, "/").value, `${root}/.hidden/`);
  assert.ok(!completeFolder(`${root}/`, "/").options.includes(".hidden"));
  // A relative path completes from `cwd`, with the system's separator.
  assert.deepEqual(completeFolder("agent-t", root).value, `agent-team${sep}`);
  // No match, or no such folder: the text stays as typed.
  assert.deepEqual(completeFolder(`${root}/zz`, "/"), {
    value: `${root}/zz`,
    options: [],
  });
  assert.deepEqual(completeFolder(`${root}/nope/x`, "/"), {
    value: `${root}/nope/x`,
    options: [],
  });
});

test("Tab counts a link to a folder, and not a broken one", {
  skip: unixOnly("a symlink"),
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "folder-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "apps"));
  await symlink(join(root, "apps"), join(root, "apps-link"));
  await symlink(join(root, "gone"), join(root, "broken"));

  assert.deepEqual(completeFolder(`${root}/app`, "/").options, [
    "apps",
    "apps-link",
  ]);
  assert.deepEqual(completeFolder(`${root}/br`, "/").options, []);
});

test("a removed current folder gives no path, never a throw", {
  skip: unixOnly("removing the current folder"),
}, async (t) => {
  const gone = await mkdtemp(join(tmpdir(), "folder-gone-"));
  const back = process.cwd();
  t.after(() => process.chdir(back));
  process.chdir(gone);
  await rmdir(gone);

  // `process.cwd()` throws here: only a full path still resolves.
  assert.equal(absoluteFolder(), undefined);
  assert.equal(absoluteFolder("sub"), undefined);
  assert.equal(absoluteFolder("/tmp/../tmp"), "/tmp");
  assert.equal(absoluteFolder("~"), homedir());
  assert.deepEqual(completeFolder("sub", absoluteFolder()), {
    value: "sub",
    options: [],
  });
});

test("a local daemon gets a full path from this disk; a remote one gets the text as typed (M11-5)", () => {
  // Local: the folder `kapelle` was typed in, `~` from this home.
  assert.equal(folderToSend(undefined, false), process.cwd());
  assert.equal(folderToSend("sub", false), join(process.cwd(), "sub"));
  assert.equal(folderToSend("~/x", false), join(homedir(), "x"));
  // Remote: nothing is resolved here, and none is the daemon user's home.
  for (const typed of ["sub", "~/x", "/srv/app", "."]) {
    assert.equal(folderToSend(typed, true), typed);
  }
  assert.equal(folderToSend(undefined, true), "~");
  assert.equal(folderToSend("", true), "~");
});

test("a removed current folder matters only to a local daemon (M11-5)", {
  skip: unixOnly("removing the current folder"),
}, async (t) => {
  const gone = await mkdtemp(join(tmpdir(), "folder-gone-"));
  const back = process.cwd();
  t.after(() => process.chdir(back));
  process.chdir(gone);
  await rmdir(gone);
  assert.equal(folderToSend(undefined, false), undefined);
  assert.equal(folderToSend("sub", true), "sub");
});

/** A daemon that answers `GET /folders` from a disk this machine lacks,
 *  and `GET /version` with `platform` when one is given (M13-7b). */
async function remoteFolders(
  t: TestContext,
  status = 200,
  folders = [".cache", "agent-notes", "agent-team", "apps"],
  platform?: string,
) {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/version") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({ apiVersion: API_VERSION, capabilities: [], platform }),
      );
      return;
    }
    asked.push(`${url.pathname} ${url.searchParams.get("path")}`);
    res.writeHead(status, { "content-type": "application/json" });
    res.end(
      JSON.stringify(
        status === 200
          ? { path: "/srv/kapelle-remote-only", folders }
          : { error: { code: "invalid_request", message: "no such folder" } },
      ),
    );
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(() => server.close());
  const d: DaemonAddress = {
    port: (server.address() as AddressInfo).port,
    token: "key",
    fromClient: true,
  };
  return { d, asked };
}

test("a remote completion lists the daemon's folders, with the same rules as a local one (M11-5)", async (t) => {
  const { d, asked } = await remoteFolders(t);
  d.platform = "linux";
  assert.deepEqual(await completeDaemonFolder(d, "~/src/ag"), {
    value: "~/src/agent-",
    options: ["agent-notes", "agent-team"],
  });
  assert.deepEqual(await completeDaemonFolder(d, "/srv/x/agent-t"), {
    value: "/srv/x/agent-team/",
    options: [],
  });
  assert.equal((await completeDaemonFolder(d, "/a/.c")).value, "/a/.cache/");
  assert.ok(!(await completeDaemonFolder(d, "/a/")).options.includes(".cache"));
  // A relative name lists the daemon user's home; a bare `~` is `~/`.
  assert.equal((await completeDaemonFolder(d, "ap")).value, "apps/");
  assert.equal((await completeDaemonFolder(d, "~")).options.length, 3);
  // Each folder went as typed, for the daemon to resolve.
  assert.deepEqual(asked, [
    "/folders ~/src/",
    "/folders /srv/x/",
    "/folders /a/",
    "/folders /a/",
    "/folders .",
    "/folders ~/",
  ]);
});

test("a refused or lost remote completion leaves the text as typed (M11-5)", async (t) => {
  const { d } = await remoteFolders(t, 400);
  assert.deepEqual(await completeDaemonFolder(d, "~/nope/x"), {
    value: "~/nope/x",
    options: [],
  });
  const lost: DaemonAddress = { port: 1, token: "key", fromClient: true };
  assert.deepEqual(await completeDaemonFolder(lost, "~/x"), {
    value: "~/x",
    options: [],
  });
});

const WINDOWS_DISK = [
  "PerfLogs",
  "Program Files",
  "ProgramData",
  "programs",
  "Users",
  "Windows",
];

test("a Windows daemon's folders complete with its rules, on any client (M13-7b)", async (t) => {
  const { d, asked } = await remoteFolders(t, 200, WINDOWS_DISK, "win32");
  assert.equal(await checkVersion(d), undefined);
  assert.equal(d.platform, "win32");
  const value = async (typed: string) =>
    (await completeDaemonFolder(d, typed)).value;
  assert.equal(await value("C:\\Us"), "C:\\Users\\");
  // Any case matches, and the completion keeps the spelling on disk.
  assert.equal(await value("c:\\us"), "c:\\Users\\");
  assert.equal(await value("C:\\win"), "C:\\Windows\\");
  // A mix of `/` and `\`: the last one typed ends the completion.
  assert.equal(await value("C:\\x/Us"), "C:\\x/Users/");
  assert.equal(await value("C:/x\\Us"), "C:/x\\Users\\");
  // Several matches share the first one's spelling.
  assert.deepEqual(await completeDaemonFolder(d, "C:\\pro"), {
    value: "C:\\Program",
    options: ["Program Files", "ProgramData", "programs"],
  });
  // A bare name starts in the daemon user's home, and one match ends with
  // the daemon's separator.
  assert.equal(await value("Us"), "Users\\");
  // `~\` is the daemon user's home; a bare `~` is `~/` there too.
  assert.equal(await value("~\\Win"), "~\\Windows\\");
  assert.equal(await value("~"), "~/");
  assert.deepEqual(asked, [
    "/folders C:\\",
    "/folders c:\\",
    "/folders C:\\",
    "/folders C:\\x/",
    "/folders C:/x\\",
    "/folders C:\\",
    "/folders .",
    "/folders ~\\",
    "/folders ~/",
  ]);
});

test("a Linux daemon's folders keep its rules, on any client (M13-7b)", async (t) => {
  const disk = ["Agent", "a\\b", "apps"];
  const { d, asked } = await remoteFolders(t, 200, disk, "linux");
  await checkVersion(d);
  // `\` is a name character there, and case counts.
  assert.equal((await completeDaemonFolder(d, "/srv/a\\")).value, "/srv/a\\b/");
  assert.equal((await completeDaemonFolder(d, "/srv/ag")).value, "/srv/ag");
  assert.equal((await completeDaemonFolder(d, "/srv/Ag")).value, "/srv/Agent/");
  assert.deepEqual(asked, [
    "/folders /srv/",
    "/folders /srv/",
    "/folders /srv/",
  ]);
});

test("a daemon before 2.5 names no platform: this system's rules complete (M13-7b)", async (t) => {
  const { d } = await remoteFolders(t, 200, WINDOWS_DISK);
  // A platform from an earlier daemon at this address is not kept.
  d.platform = "win32";
  await checkVersion(d);
  assert.equal(d.platform, undefined);
  // Tab still completes, as this system's rules would.
  assert.equal((await completeDaemonFolder(d, "/srv/Us")).value, "/srv/Users/");
  const own: DaemonAddress = { ...d, platform: process.platform };
  for (const typed of ["C:\\Us", "c:\\us", "~\\Win", "/srv/us", "~"]) {
    assert.deepEqual(
      await completeDaemonFolder(d, typed),
      await completeDaemonFolder(own, typed),
      typed,
    );
  }
});

test("a bare ~ asks for ~/ with either rules: a daemon before 2.5 reads no ~\\ (M13-7b)", async (t) => {
  // A Windows client falls back to the Windows rules with such a daemon.
  const { d, asked } = await remoteFolders(t);
  for (const platform of ["win32", "linux"]) {
    d.platform = platform;
    const { value } = await completeDaemonFolder(d, "~");
    assert.ok(value.startsWith("~/"), `${platform}: ${value}`);
  }
  assert.deepEqual(asked, ["/folders ~/", "/folders ~/"]);
});

test("this disk completes with Windows rules on Windows (M13-7b)", {
  skip: windowsOnly(),
}, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "folder-win-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "Agent-Team"));
  assert.equal(
    completeFolder(`${root}\\agent-t`, undefined).value,
    `${root}\\Agent-Team\\`,
  );
  assert.equal(
    completeFolder(`${root}/agent-t`, undefined).value,
    `${root}/Agent-Team/`,
  );
  assert.equal(completeFolder("agent-t", root).value, "Agent-Team\\");
  assert.equal(absoluteFolder("~\\"), homedir());
});
