// M13-0: the Windows probe (D16 in docs/stories/M13.md).
//
// It measures the Windows facts that M13's decisions rest on, and prints one
// line for each. docs/FINDINGS.md §Windows records the results. It reads and
// writes only in a temp folder, starts no agent and changes nothing on the
// machine. An error is a result: the check prints it and the next one runs.
//
// The pipe test from another account runs only when PROBE_OTHER_USER and
// PROBE_OTHER_PASSWORD name a local account. The M13-0 CI job made a temporary
// one; M13-1 replaced that job, so now a person runs that test by hand.
// M13-7c added `.github/workflows/windows-probe.yml`, started by hand: it runs
// the probe with 8.3 names off for new folders, so the "8.3 name" line reads
// "none" and the `\\?\` spawn line shows whether that fix needs 8.3 names.
// The password reaches the helper process's environment, so use only a
// throwaway account.
//
//   node integration/windows-probe.mjs
//
// The script also starts itself in two helper modes: `--hold-pipe` keeps a
// pipe open for the checks, and `--other` tries a pipe from another account.

import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "win32") {
  console.error("windows-probe: Windows only");
  process.exit(1);
}

const self = fileURLToPath(import.meta.url);
const node = process.execPath;
const [, , mode, ...rest] = process.argv;

// The `--other` mode can only answer with its exit code: Start-Process with
// another account's credential gives no output back. 0 is a connection, 10-12
// a named error (OTHER_EXIT), 14 a timeout, 15 any other error, 98 no exit
// code and 99 no process. The parent
// runs a self-test first, so a helper that cannot start is not read as a pipe
// refusal.
const OTHER_EXIT = { EACCES: 10, EPERM: 11, ENOENT: 12 };

const pipeName = () => `\\\\.\\pipe\\kapelle-probe-${randomUUID()}`;

function tryConnect(name, ms = 5000) {
  const start = Date.now();
  return new Promise((resolve) => {
    const socket = net.connect(name);
    const done = (what) => {
      clearTimeout(timer);
      socket.destroy();
      resolve({ what, ms: Date.now() - start });
    };
    const timer = setTimeout(() => done("timeout"), ms);
    socket.once("connect", () => done("connected"));
    socket.once("error", (e) => done(e.code ?? e.message));
  });
}

function tryListen(name) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", (e) => resolve(e.code ?? e.message));
    server.listen(name, () => server.close(() => resolve("listening")));
  });
}

if (mode === "--hold-pipe") {
  const [name, busy] = rest;
  net
    .createServer((c) => c.destroy())
    .listen(name, () => {
      process.stdout.write("ready\n");
      // Blocks the event loop, so a connection arrives while it is busy.
      const end = Date.now() + Number(busy);
      while (Date.now() < end);
    });
  process.stdin.once("end", () => process.exit(0));
  process.stdin.resume();
} else if (mode === "--other") {
  const [what, name] = rest;
  if (what === "self-test") process.exit(0);
  const { what: result } = await tryConnect(name);
  let code;
  if (result === "connected") code = 0;
  else if (result === "timeout") code = 14;
  else code = OTHER_EXIT[result] ?? 15;
  process.exit(code);
} else {
  await probe();
}

async function probe() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kapelle-probe-"));
  const started = [];
  const npmCli = path.join(
    path.dirname(node),
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js",
  );

  const say = (area, text) => console.log(`${area}: ${text}`);
  const show = (area, text) => {
    say(area, "");
    for (const line of text.trimEnd().split(/\r?\n/))
      console.log(`    ${line}`);
  };
  const oneLine = (text) =>
    String(text ?? "")
      .trim()
      .replace(/\s+/g, " ");
  // What `fn` returns, or its error code.
  const value = (fn) => {
    try {
      return String(fn());
    } catch (e) {
      return e.code ?? e.message;
    }
  };
  const attempt = (fn) =>
    value(() => {
      fn();
      return "ok";
    });
  const mk = (...parts) => {
    const dir = path.join(tmp, ...parts);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  const write = (dir, name, text) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, text);
    return file;
  };
  const alive = (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (e) {
      return e.code === "EPERM";
    }
  };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // The time in ms until `test()` is true, or null after `ms`.
  const waitFor = async (test, ms) => {
    const start = Date.now();
    while (Date.now() - start < ms) {
      if (test()) return Date.now() - start;
      await sleep(100);
    }
    return test() ? ms : null;
  };
  const exited = (child) =>
    child.exitCode !== null || child.signalCode !== null
      ? Promise.resolve()
      : new Promise((r) => child.once("exit", r));
  // Waits for a whole line: a pid cut in two chunks would name another
  // process. It fails on "close", not "exit", which can come before the output.
  const firstLine = (child) =>
    new Promise((resolve, reject) => {
      let text = "";
      child.stdout.on("data", (d) => {
        text += d;
        const end = text.indexOf("\n");
        if (end >= 0) resolve(text.slice(0, end).replace(/\r$/, ""));
      });
      child.stdout.once("close", () =>
        reject(new Error("its output closed before a whole line")),
      );
    });
  const start = (args, opts) => {
    const child = spawn(node, args, { windowsHide: true, ...opts });
    started.push(child.pid);
    return child;
  };
  const run = (cmd, args, opts) =>
    spawnSync(cmd, args, { encoding: "utf8", windowsHide: true, ...opts });
  const taskkill = (...args) => {
    const r = run("taskkill", args);
    if (r.error) return r.error.code;
    return `exit ${r.status}, "${oneLine(r.stdout + r.stderr)}"`;
  };
  const npm = (args, cwd) =>
    run(node, [npmCli, ...args, "--no-audit", "--no-fund"], {
      cwd,
      env: {
        ...process.env,
        npm_config_cache: path.join(tmp, "npm-cache"),
        npm_config_update_notifier: "false",
      },
    });
  const reg = (key, name) => {
    const r = run("reg", ["query", key, "/v", name]);
    return /REG_DWORD\s+(\S+)/.exec(r.stdout)?.[1] ?? "not set";
  };
  const showLaunchers = (dir, name) => {
    for (const ext of ["", ".cmd", ".ps1", ".exe"]) {
      const file = path.join(dir, name + ext);
      if (!fs.existsSync(file)) continue;
      if (ext === ".cmd")
        show(`launcher ${file}`, fs.readFileSync(file, "utf8"));
      else if (ext === "") {
        const first = fs.readFileSync(file, "utf8").split(/\r?\n/)[0];
        const text = first.startsWith("#!")
          ? `first line "${first}"`
          : "binary";
        say(`launcher ${file}`, `no extension, ${text}`);
      } else say(`launcher ${file}`, "exists");
    }
  };
  async function check(area, fn) {
    let timer;
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("no answer in 60 s")), 60_000);
    });
    try {
      await Promise.race([fn(), limit]);
    } catch (e) {
      say(area, `probe error: ${e.code ?? ""} ${e.message}`);
    } finally {
      clearTimeout(timer);
    }
  }

  // The machine, so a reader knows what the results stand for.
  const head = run("git", ["rev-parse", "--short", "HEAD"], {
    cwd: path.dirname(self),
  });
  say("probe run", new Date().toISOString());
  say("commit", process.env.GITHUB_SHA ?? (head.stdout?.trim() || "unknown"));
  say("system", `${os.version()} ${os.release()} ${os.arch()}`);
  say("node", process.version);
  // An elevated token has the High (or System) mandatory level. The SID is the
  // same in every language, and unlike `net session` it does not need the
  // Server service. A whoami that did not run is not read as a normal user.
  const who = run("whoami", ["/groups"]);
  let elevation = "elevation unknown";
  if (!who.error && who.status === 0) {
    const admin = /S-1-16-(12288|16384)\b/.test(who.stdout);
    elevation = admin ? "admin" : "normal user";
  }
  say("account", `${os.userInfo().username}, ${elevation}`);
  say(
    "developer mode",
    reg(
      "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\AppModelUnlock",
      "AllowDevelopmentWithoutDevLicense",
    ),
  );
  say(
    "LongPathsEnabled",
    reg(
      "HKLM\\SYSTEM\\CurrentControlSet\\Control\\FileSystem",
      "LongPathsEnabled",
    ),
  );
  say("PATHEXT", process.env.PATHEXT ?? "not set");
  say("temp folder", tmp);

  // D10: does npm refuse a project whose "os" leaves out win32, and does
  // --force get past it? The package has no dependencies, so no network.
  await check("npm ci", () => {
    const dir = mk("os-pkg");
    const pkg = { name: "probe-os", version: "1.0.0", os: ["darwin", "linux"] };
    write(dir, "package.json", JSON.stringify(pkg));
    const lock = { ...pkg, lockfileVersion: 3, requires: true };
    write(
      dir,
      "package-lock.json",
      JSON.stringify({ ...lock, packages: { "": pkg } }),
    );
    for (const args of [["ci"], ["ci", "--force"]]) {
      const r = npm(args, dir);
      const why = /EBADPLATFORM/.test(r.stdout + r.stderr)
        ? ", EBADPLATFORM"
        : "";
      say(`npm ${args.join(" ")}`, `exit ${r.status}${why}`);
    }
  });

  // D6: the launchers npm writes, as text, so M13-3 can read the real format.
  await check("launchers", () => {
    say("npm-cli.js beside node", fs.existsSync(npmCli) ? npmCli : "missing");
    showLaunchers(path.dirname(node), "npm");
    const pkgDir = mk("bin-pkg");
    const bin = { "probe-bin": "cli.js" };
    write(
      pkgDir,
      "package.json",
      JSON.stringify({ name: "probe-bin", version: "1.0.0", bin }),
    );
    write(
      pkgDir,
      "cli.js",
      '#!/usr/bin/env node\nconsole.log("probe-bin ran");\n',
    );
    const prefix = mk("prefix");
    const r = npm([
      "install",
      "-g",
      "--prefix",
      prefix,
      "--install-links",
      pkgDir,
    ]);
    say("npm install -g of a package with a bin", `exit ${r.status}`);
    showLaunchers(prefix, "probe-bin");
    const dirs = [
      ...new Set(
        (process.env.PATH ?? "").split(path.delimiter).filter(Boolean),
      ),
    ];
    const copilot = dirs.filter((d) =>
      ["copilot", "copilot.cmd", "copilot.exe"].some((f) =>
        fs.existsSync(path.join(d, f)),
      ),
    );
    if (copilot.length === 0) say("copilot", "not installed");
    for (const dir of copilot) showLaunchers(dir, "copilot");
  });

  // D12: what a user can link, and that a copy works where a symlink does not.
  await check("links", () => {
    const dir = mk("links");
    const target = write(dir, "target.txt", "target");
    const folder = mk("links", "folder");
    const inside = write(folder, "inside.txt", "inside");
    say(
      "file symlink",
      attempt(() =>
        fs.symlinkSync(target, path.join(dir, "symlink.txt"), "file"),
      ),
    );
    say(
      "hard link",
      attempt(() => fs.linkSync(target, path.join(dir, "hardlink.txt"))),
    );
    const junction = path.join(dir, "junction");
    say(
      "junction",
      attempt(() => fs.symlinkSync(folder, junction, "junction")),
    );
    const copy = path.join(dir, "copy.txt");
    const excl = fs.constants.COPYFILE_EXCL;
    say(
      "file copy, COPYFILE_EXCL",
      attempt(() => fs.copyFileSync(target, copy, excl)),
    );
    say(
      "file copy onto a file, COPYFILE_EXCL",
      attempt(() => fs.copyFileSync(target, copy, excl)),
    );
    if (fs.existsSync(junction)) {
      fs.rmSync(junction, { recursive: true, force: true });
      const left = fs.existsSync(inside) ? "stays" : "is gone";
      say(
        "junction removed with rmSync recursive",
        `the target's file ${left}`,
      );
    }
  });

  // M13-7a: what the native realpath gives back for other spellings of a path.
  await check("realpath", () => {
    const real = mk("RealPathCheckFolder");
    const native = (p) => value(() => fs.realpathSync.native(p));
    say("realpath.native", native(real));
    say("realpath.native, lower case", native(real.toLowerCase()));
    // cmd's %~sI is the one built-in way to read an 8.3 name.
    const r = run(
      process.env.ComSpec ?? "cmd.exe",
      ["/d", "/c", `for %I in ("${real}") do @echo %~sI`],
      {
        windowsVerbatimArguments: true,
      },
    );
    const short = (r.stdout ?? "").trim();
    if (r.error || r.status !== 0) {
      const why =
        r.error?.code ??
        r.signal ??
        (oneLine(r.stderr || r.stdout) || "no output");
      say("8.3 name", `probe error: ${why}`);
    } else if (!short || short === real) {
      say("8.3 name", "none, 8.3 names are off here");
    } else {
      say(`realpath.native, 8.3 name ${short}`, native(short));
    }
    say("realpath.native, \\\\?\\ prefix", native(`\\\\?\\${real}`));
  });

  // D9: Node's own file write and a spawn cwd past 260 characters.
  await check("long path", () => {
    let deep = path.join(tmp, "long");
    while (deep.length <= 280) deep = path.join(deep, "a".repeat(40));
    say("long path length", String(deep.length));
    say(
      "mkdir past 260",
      attempt(() => fs.mkdirSync(deep, { recursive: true })),
    );
    if (!fs.existsSync(deep)) {
      const made = attempt(() =>
        fs.mkdirSync(`\\\\?\\${deep}`, { recursive: true }),
      );
      say("mkdir past 260, \\\\?\\ prefix", made);
    }
    say(
      "file write past 260",
      attempt(() => fs.writeFileSync(path.join(deep, "f.txt"), "x")),
    );
    // The `\\?\` form tells M13-7c whether that fix can work for a spawn.
    const cwds = { "": deep, ", \\\\?\\ prefix": `\\\\?\\${deep}` };
    for (const [label, cwd] of Object.entries(cwds)) {
      const r = run(node, ["-e", "console.log(process.cwd().length)"], { cwd });
      const out = oneLine(r.stdout || r.stderr).slice(0, 200);
      say(
        `spawn cwd past 260${label}`,
        r.error ? r.error.code : `exit ${r.status}, ${out}`,
      );
    }
  });

  // D11: the pipe that ties a record to its process.
  await check("pipe", async () => {
    const hold = async (name, busy = 0) => {
      const child = start([self, "--hold-pipe", name, String(busy)], {
        stdio: ["pipe", "pipe", "inherit"],
      });
      await firstLine(child);
      return child;
    };
    const connect = async (name) => {
      const { what, ms } = await tryConnect(name);
      return `${what} in ${ms} ms`;
    };
    const name = pipeName();
    const holder = await hold(name);
    say("pipe, live", await connect(name));
    say("pipe, missing", await connect(pipeName()));
    say("pipe, the same name from a second process", await tryListen(name));
    // No "listen from another account" line: Node opens a pipe's first
    // instance only, so a second listen fails whatever the account, as the
    // line above shows for this account.
    say("pipe, connect from another account", otherAccount(name));
    holder.stdin.end();
    await exited(holder);
    say("pipe, after a normal exit", await connect(name));

    const killed = pipeName();
    const victim = await hold(killed);
    say(
      "taskkill /F on the pipe's process",
      taskkill("/PID", String(victim.pid), "/F"),
    );
    await exited(victim);
    say("pipe, after taskkill /F", await connect(killed));

    const busy = pipeName();
    const worker = await hold(busy, 3000);
    say("pipe, while its process is busy for 3 s", await connect(busy));
    worker.stdin.end();
    await exited(worker);
  });

  function runAsOther(what, name = "") {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "$pw = ConvertTo-SecureString $env:PROBE_OTHER_PASSWORD -AsPlainText -Force",
      "$c = New-Object System.Management.Automation.PSCredential($env:PROBE_OTHER_USER, $pw)",
      "$p = Start-Process -FilePath $env:PROBE_NODE -ArgumentList $env:PROBE_ARGS -Credential $c -WorkingDirectory $env:SystemRoot -WindowStyle Hidden -Wait -PassThru -ErrorAction Stop",
      "if ($null -eq $p) { exit 99 }",
      // `exit $null` exits 0, which would read as a connection.
      "if ($null -eq $p.ExitCode) { exit 98 }",
      "exit $p.ExitCode",
    ].join("; ");
    const args = [self, "--other", what, name].map((a) => `"${a}"`).join(" ");
    return run(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      {
        env: { ...process.env, PROBE_NODE: node, PROBE_ARGS: args },
      },
    );
  }

  // Starts a process as PROBE_OTHER_USER and reads its exit code (OTHER_EXIT).
  function otherAccount(name) {
    if (!process.env.PROBE_OTHER_USER || !process.env.PROBE_OTHER_PASSWORD) {
      return "not measured, PROBE_OTHER_USER or PROBE_OTHER_PASSWORD is not set";
    }
    const control = runAsOther("self-test");
    if (control.error)
      return `not measured, powershell could not start: ${control.error.code ?? control.error.message}`;
    // Exit 1 can be PowerShell's own error, so name only the launch, and keep
    // the error text.
    if (control.status !== 0) {
      const why = oneLine(control.stderr || control.stdout).slice(0, 300);
      return `not measured, the launch as the other account failed: exit ${control.status}, ${why}`;
    }
    const r = runAsOther("connect", name);
    if (r.error) return `probe error: ${r.error.code ?? r.error.message}`;
    if (r.status === 0) return "connected";
    if (r.status === 14) return "timeout";
    if (r.status === 98)
      return "not measured, the other account's process gave no exit code";
    if (r.status === 99)
      return "not measured, the other account process did not start";
    const code = Object.keys(OTHER_EXIT).find(
      (k) => OTHER_EXIT[k] === r.status,
    );
    return (
      code ??
      `probe error: exit ${r.status}, ${oneLine(r.stderr || r.stdout).slice(0, 300)}`
    );
  }

  // M13-5: taskkill on a tree, on a tree whose parent has gone, and on a pid
  // that is gone. The child is detached so only taskkill can end it.
  await check("taskkill", async () => {
    const tree = async (parentStays) => {
      const child = JSON.stringify("setInterval(() => {}, 1e6)");
      const code =
        `const c = require("node:child_process").spawn(process.execPath, ["-e", ${child}], ` +
        `{ detached: true, stdio: "ignore", windowsHide: true }); c.unref(); console.log(c.pid);` +
        (parentStays ? " setInterval(() => {}, 1e6);" : "");
      const parent = start(["-e", code], {
        stdio: ["ignore", "pipe", "inherit"],
      });
      const kid = Number(await firstLine(parent));
      started.push(kid);
      if (!parentStays) await exited(parent);
      return { parent: parent.pid, kid };
    };
    const live = await tree(true);
    say(
      "taskkill /T /F, parent alive",
      taskkill("/PID", String(live.parent), "/T", "/F"),
    );
    const liveGone = await waitFor(() => !alive(live.kid), 3000);
    say("  its child", liveGone === null ? "still alive after 3 s" : "ended");
    const orphan = await tree(false);
    say(
      "taskkill /T /F, parent exited",
      taskkill("/PID", String(orphan.parent), "/T", "/F"),
    );
    say("  its child", alive(orphan.kid) ? "still alive" : "ended");
    const gone = run(node, ["-e", ""]).pid;
    say(
      "taskkill /F, a pid that is gone",
      taskkill("/PID", String(gone), "/F"),
    );
  });

  // D1, D4: a "daemon" killed with taskkill /F while its "agent" reads the
  // daemon's pipe as its input. One agent stops at the end of its input, as
  // mock-agent.mjs does; the other ignores it, so only Windows can end it.
  await check("killed parent", async () => {
    const agents = {
      "stops at the end of its input":
        'process.stdin.once("end", () => process.exit(0)); process.stdin.resume();',
      "ignores the end of its input":
        "process.stdin.resume(); setInterval(() => {}, 1e6);",
    };
    for (const [kind, agent] of Object.entries(agents)) {
      const daemon =
        `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(agent)}], ` +
        `{ stdio: ["pipe", "ignore", "ignore"], windowsHide: true }); console.log(c.pid); setInterval(() => {}, 1e6);`;
      const parent = start(["-e", daemon], {
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const kid = Number(await firstLine(parent));
      started.push(kid);
      const wasAlive = alive(kid);
      const killed = taskkill("/PID", String(parent.pid), "/F");
      const parentGone = await waitFor(
        () => parent.exitCode !== null || parent.signalCode !== null,
        5000,
      );
      if (!wasAlive) {
        say(
          `agent that ${kind}, after taskkill /F on its parent`,
          "not measured: the agent was not running before the kill",
        );
      } else if (parentGone === null) {
        say(
          `agent that ${kind}, after taskkill /F on its parent`,
          `not measured: the parent stayed alive after 5 s (${killed})`,
        );
      } else {
        const ms = await waitFor(() => !alive(kid), 5000);
        say(
          `agent that ${kind}, after taskkill /F on its parent`,
          ms === null ? "still alive after 5 s" : `ended in ${ms} ms`,
        );
      }
    }
  });

  // How a client starts the daemon (client/lifecycle.ts): detached, and the
  // starter exits. A console window is not visible to the probe.
  await check("detached spawn", async () => {
    for (const windowsHide of [false, true]) {
      const marker = path.join(tmp, `detached-${windowsHide}.txt`);
      const kid =
        `const fs = require("node:fs"); setTimeout(() => { let c = "no console"; ` +
        `try { fs.closeSync(fs.openSync("CONOUT$", "w")); c = "has a console"; } catch {} ` +
        `fs.writeFileSync(${JSON.stringify(marker)}, c); }, 1000);`;
      const starter =
        `const c = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(kid)}], ` +
        `{ detached: true, stdio: "ignore", windowsHide: ${windowsHide} }); c.unref();`;
      run(node, ["-e", starter]);
      const ms = await waitFor(() => fs.existsSync(marker), 5000);
      const seen =
        ms === null
          ? "no sign of life in 5 s"
          : `lives after its starter exits, ${fs.readFileSync(marker, "utf8")}`;
      say(`detached spawn, windowsHide ${windowsHide}`, seen);
    }
  });

  // D17: does a SIGINT a process sends itself reach its listener?
  await check("SIGINT", () => {
    const sends = {
      "process.kill": 'process.kill(process.pid, "SIGINT")',
      "process.emit": 'process.emit("SIGINT")',
    };
    for (const [how, send] of Object.entries(sends)) {
      const code =
        `process.on("SIGINT", () => { console.log("the listener ran"); process.exit(7); }); ${send}; ` +
        `setTimeout(() => { console.log("still alive, no listener ran"); process.exit(0); }, 2000);`;
      const r = run(node, ["-e", code]);
      const out = (r.stdout ?? "").trim() || "no output";
      say(
        `SIGINT to itself with ${how}`,
        `${out}, exit ${r.status}${r.signal ? `, signal ${r.signal}` : ""}`,
      );
    }
  });

  for (const pid of started) {
    if (pid && alive(pid)) {
      attempt(() => process.kill(pid));
      say("cleanup", `stopped leftover pid ${pid}`);
    }
  }
  const removed = attempt(() =>
    fs.rmSync(`\\\\?\\${tmp}`, { recursive: true, force: true }),
  );
  say("cleanup, temp folder", removed);
}
