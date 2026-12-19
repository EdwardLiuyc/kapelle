/**
 * The launcher (M13-3): `cmd-shim` texts and the Windows `PATH` search, on
 * every system, with a fake `System` and `path.win32` paths (D15).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
  findOnPath,
  LaunchError,
  longCwdHint,
  readCmdShim,
  resolveLaunch,
  type System,
  spawnCwd,
} from "../launch.ts";

/** The head every `cmd-shim` launcher starts with. */
const HEAD = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
];

/** A launcher for a script, as cmd-shim writes it for `#!` `prog`. */
const scriptShim = (prog: string, target: string, args = "") =>
  [
    ...HEAD,
    "",
    `IF EXIST "%dp0%\\${prog}.exe" (`,
    `  SET "_prog=%dp0%\\${prog}.exe"`,
    ") ELSE (",
    `  SET "_prog=${prog}"`,
    ")",
    "",
    "endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & " +
      `set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%" ${args} "%dp0%\\${target}" %*`,
    "",
  ].join("\r\n");

/** A launcher for a file with no `#!`, such as an `.exe`. */
const directShim = (target: string) =>
  [...HEAD, `"%dp0%\\${target}"   %*`, ""].join("\r\n");

/** The `npm.cmd` Node ships: npm's own launcher, not cmd-shim. */
const NPM_CMD = [
  ":: Created by npm, please don't edit manually.",
  "@ECHO OFF",
  "",
  "SETLOCAL",
  "",
  'SET "NODE_EXE=%~dp0\\node.exe"',
  'IF NOT EXIST "%NODE_EXE%" (',
  '  SET "NODE_EXE=node"',
  ")",
  "",
  'SET "NPM_PREFIX_JS=%~dp0\\node_modules\\npm\\bin\\npm-prefix.js"',
  'SET "NPM_CLI_JS=%~dp0\\node_modules\\npm\\bin\\npm-cli.js"',
  'FOR /F "delims=" %%F IN (\'CALL "%NODE_EXE%" "%NPM_PREFIX_JS%"\') DO (',
  '  SET "NPM_PREFIX_NPM_CLI_JS=%%F\\node_modules\\npm\\bin\\npm-cli.js"',
  ")",
  'IF EXIST "%NPM_PREFIX_NPM_CLI_JS%" (',
  '  SET "NPM_CLI_JS=%NPM_PREFIX_NPM_CLI_JS%"',
  ")",
  "",
  '"%NODE_EXE%" "%NPM_CLI_JS%" %*',
  "",
].join("\r\n");

const NODE = "C:\\Program Files\\nodejs\\node.exe";

/** A Windows with these files; a value is the file's text. */
function windows(files: Record<string, string>): System {
  return {
    win32: true,
    execPath: NODE,
    isFile: (file) => Object.hasOwn(files, file),
    readText: (file) => {
      if (!Object.hasOwn(files, file)) throw new Error(`ENOENT ${file}`);
      return files[file];
    },
  };
}

test("readCmdShim finds a script target and an .exe target", () => {
  assert.deepEqual(
    readCmdShim(scriptShim("node", "node_modules\\@github\\copilot\\index.js")),
    { target: "node_modules\\@github\\copilot\\index.js", node: true },
  );
  assert.deepEqual(readCmdShim(directShim("node_modules\\pkg\\tool.exe")), {
    target: "node_modules\\pkg\\tool.exe",
    node: false,
  });
});

test("readCmdShim refuses npm.cmd and every other format", () => {
  for (const text of [
    NPM_CMD,
    // A hand-written launcher.
    '@echo off\r\nnode "%~dp0\\agent.js" %*\r\n',
    // cmd-shim for a shell script: not a program for Node.
    scriptShim("/bin/sh", "node_modules\\pkg\\run.sh"),
    // cmd-shim with arguments of its own, from a `#!` line.
    scriptShim("node", "node_modules\\pkg\\cli.js", "--no-warnings"),
    // cmd-shim with no `#!`, whose target is not an `.exe`.
    directShim("node_modules\\pkg\\run.cmd"),
    // A target that names a variable.
    directShim("%APPDATA%\\tool.exe"),
  ]) {
    assert.equal(readCmdShim(text), undefined, text);
  }
});

test("a cmd-shim script starts with this Node, an .exe target directly", () => {
  const sys = windows({
    "C:\\npm\\agent.cmd": scriptShim("node", "node_modules\\agent\\cli.js"),
    "C:\\npm\\tool.cmd": directShim("node_modules\\tool\\tool.exe"),
  });
  const env = { PATH: "C:\\npm" };
  assert.deepEqual(resolveLaunch("agent", ["--acp"], env, undefined, sys), {
    file: NODE,
    args: ["C:\\npm\\node_modules\\agent\\cli.js", "--acp"],
    target: "C:\\npm\\node_modules\\agent\\cli.js",
  });
  assert.deepEqual(resolveLaunch("tool", ["-v"], env, undefined, sys), {
    file: "C:\\npm\\node_modules\\tool\\tool.exe",
    args: ["-v"],
    target: "C:\\npm\\node_modules\\tool\\tool.exe",
  });
});

test("npm is the npm beside this Node, never npm.cmd", () => {
  const cli = "C:\\Program Files\\nodejs\\node_modules\\npm\\bin\\npm-cli.js";
  const sys = windows({ "C:\\npm\\npm.cmd": NPM_CMD, [cli]: "" });
  assert.deepEqual(
    resolveLaunch("npm", ["i", "-g", "x"], { PATH: "C:\\npm" }, undefined, sys),
    { file: NODE, args: [cli, "i", "-g", "x"], target: cli },
  );
  assert.throws(
    () => resolveLaunch("npm", [], {}, undefined, windows({})),
    (err) => err instanceof LaunchError && err.message.includes(cli),
  );
  // Named as a file, npm.cmd is one more launcher in another format.
  assert.throws(
    () => resolveLaunch("C:\\npm\\npm.cmd", [], {}, undefined, sys),
    (err) => err instanceof LaunchError && /--cmd/.test(err.message),
  );
});

test("a .cmd in another format and a .bat are refused, naming --cmd", () => {
  const sys = windows({
    "C:\\bin\\own.cmd": '@echo off\r\nnode "%~dp0\\own.js" %*\r\n',
    "C:\\bin\\old.bat": "@echo off\r\n",
  });
  for (const name of ["own", "old"]) {
    assert.throws(
      () => resolveLaunch(name, [], { PATH: "C:\\bin" }, undefined, sys),
      (err) =>
        err instanceof LaunchError &&
        err.message.startsWith(`C:\\bin\\${name}.`) &&
        /--cmd/.test(err.message),
    );
  }
});

test("the PATH search walks folders first, then PATHEXT", () => {
  const sys = windows({
    "C:\\early\\agent.cmd": directShim("agent.exe"),
    "C:\\late\\agent.exe": "",
    "C:\\both\\tool.exe": "",
    "C:\\both\\tool.cmd": "",
  });
  // A .cmd in an early folder wins over an .exe in a later one.
  assert.equal(
    findOnPath("agent", { path: "C:\\early;C:\\late" }, sys),
    "C:\\early\\agent.cmd",
  );
  // In one folder, PATHEXT's order decides.
  assert.equal(
    findOnPath("tool", { path: "C:\\both" }, sys),
    "C:\\both\\tool.exe",
  );
  assert.equal(
    findOnPath("tool", { path: "C:\\both", pathext: ".CMD;.EXE" }, sys),
    "C:\\both\\tool.cmd",
  );
});

test("the search skips the extensionless Git Bash file", () => {
  const sys = windows({
    "C:\\npm\\agent": "#!/bin/sh\n",
    "C:\\x\\agent.exe": "",
  });
  assert.equal(
    findOnPath("agent", { path: "C:\\npm;C:\\x" }, sys),
    "C:\\x\\agent.exe",
  );
});

test("a .bat in an early folder is found first, then refused", () => {
  const sys = windows({ "C:\\a\\agent.bat": "", "C:\\b\\agent.exe": "" });
  assert.throws(
    () => resolveLaunch("agent", [], { PATH: "C:\\a;C:\\b" }, undefined, sys),
    (err) => err instanceof LaunchError && /\.bat file/.test(err.message),
  );
});

test("Path is read in any case, and quotes in it are dropped", () => {
  const sys = windows({ "C:\\Program Files\\x\\agent.exe": "" });
  assert.equal(
    resolveLaunch(
      "agent",
      [],
      { Path: '"C:\\Program Files\\x"' },
      undefined,
      sys,
    ).file,
    "C:\\Program Files\\x\\agent.exe",
  );
});

test("a command with a folder is not searched for on PATH", () => {
  const sys = windows({
    "C:\\tools\\agent.exe": "",
    "C:\\work\\bin\\agent.exe": "",
    "C:\\path\\agent.exe": "",
  });
  const env = { PATH: "C:\\path" };
  assert.equal(
    resolveLaunch("C:\\tools\\agent", [], env, undefined, sys).file,
    "C:\\tools\\agent.exe",
  );
  assert.equal(
    resolveLaunch(".\\bin\\agent", [], env, "C:\\work", sys).file,
    "C:\\work\\bin\\agent.exe",
  );
  assert.equal(
    resolveLaunch("C:\\tools\\agent.exe", [], env, undefined, sys).file,
    "C:\\tools\\agent.exe",
  );
});

test("a name found nowhere goes on unchanged, for spawn's own ENOENT", () => {
  assert.deepEqual(
    resolveLaunch("nope", ["a"], { PATH: "C:\\x" }, undefined, windows({})),
    { file: "nope", args: ["a"], target: "nope" },
  );
});

test("off Windows the command goes on as it is", () => {
  const sys: System = { ...windows({}), win32: false };
  assert.deepEqual(resolveLaunch("npm", ["i"], {}, undefined, sys), {
    file: "npm",
    args: ["i"],
    target: "npm",
  });
});

test("a command named with an extension other than .exe or .cmd is refused", () => {
  // `.JS` and `.COM` are in Windows' own `PATHEXT`, so the search finds them.
  const sys = windows({
    "C:\\tools\\agent.js": "",
    "C:\\tools\\agent.com": "",
  });
  for (const ext of ["js", "com"]) {
    assert.throws(
      () =>
        resolveLaunch(
          `C:\\tools\\agent.${ext}`,
          [],
          { PATHEXT: ".COM;.EXE;.BAT;.CMD;.JS" },
          undefined,
          sys,
        ),
      (err) =>
        err instanceof LaunchError &&
        err.message.startsWith(`C:\\tools\\agent.${ext} is a .${ext} file`) &&
        /--cmd/.test(err.message),
    );
  }
});

test("a long Windows cwd gets the \\\\?\\ prefix, and nothing else does (M13-7c)", () => {
  const long = `C:\\${"a".repeat(250)}`;
  const share = `\\\\host\\share\\${"a".repeat(250)}`;
  assert.equal(spawnCwd(long, true), `\\\\?\\${long}`);
  assert.equal(spawnCwd(share, true), `\\\\?\\UNC\\${share.slice(2)}`);
  assert.equal(spawnCwd(`\\\\?\\${long}`, true), `\\\\?\\${long}`);
  assert.equal(spawnCwd("C:\\repo", true), "C:\\repo");
  assert.equal(spawnCwd(long.slice(0, 247), true), long.slice(0, 247));
  assert.equal(
    spawnCwd(long.slice(0, 248), true),
    `\\\\?\\${long.slice(0, 248)}`,
  );
  const posixLong = `/${"a".repeat(300)}`;
  assert.equal(spawnCwd(posixLong, false), posixLong);
});

test("a failed spawn names a long Windows cwd, a shorter folder and XDG_STATE_HOME, and only then (M13-7c)", () => {
  const long = `C:\\${"a".repeat(300)}`;
  const hint = longCwdHint(long, true);
  assert.match(hint, /303 characters: use a shorter folder/);
  assert.match(hint, /for a kapelle checkout, set XDG_STATE_HOME/);
  assert.equal(longCwdHint("C:\\repo", true), "");
  assert.equal(longCwdHint(`/${"a".repeat(300)}`, false), "");
});
