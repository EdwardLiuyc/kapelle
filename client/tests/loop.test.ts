/**
 * The loop client wrapper — `client/loop.ts`, story M11-6 (#480). The daemon
 * owns the disk; this file only sends the folder and returns the typed reply.
 * The lookup and message text are in `core/tests/loop.test.ts`.
 */

import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import type { LoopListReply } from "../contract.ts";
import type { DaemonAddress } from "../daemon.ts";
import { listRecipes, loopMessage } from "../loop.ts";

/** A daemon that records the two loop requests and answers them. */
async function fake(t: TestContext) {
  const seen: { method?: string; url?: string; body?: unknown }[] = [];
  const server = createServer((req, res) => {
    void (async () => {
      let body: unknown;
      if (req.method === "POST") {
        let text = "";
        for await (const chunk of req) text += chunk;
        body = JSON.parse(text);
      }
      seen.push({ method: req.method, url: req.url, body });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify(
          req.url === "/loops/message"
            ? { text: "the message" }
            : {
                folders: [
                  "/repo/.kapelle/loops",
                  "/home/me/.config/kapelle/loops",
                ],
                recipes: [
                  {
                    name: "fix",
                    path: "/repo/.kapelle/loops/fix.md",
                    wins: true,
                  },
                ],
              },
        ),
      );
    })();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  t.after(
    () =>
      new Promise<void>((ok) => {
        server.close(() => ok());
        server.closeAllConnections();
      }),
  );
  const d: DaemonAddress = {
    port: (server.address() as AddressInfo).port,
    token: "test",
    fromClient: true,
  };
  return { d, seen };
}

test("the client asks the daemon for the list and the first message, and reads no disk (M11-6)", async (t) => {
  const { d, seen } = await fake(t);
  const listed = await listRecipes(d, "~/app");
  assert.ok(listed.ok);
  const list = listed.body as LoopListReply;
  assert.equal(list.recipes[0]?.name, "fix");
  assert.deepEqual(list.folders, [
    "/repo/.kapelle/loops",
    "/home/me/.config/kapelle/loops",
  ]);

  const built = await loopMessage(d, "~/app", {
    recipe: "fix",
    task: "480",
    note: "",
  });
  assert.ok(built.ok);
  assert.deepEqual(
    built.body,
    { text: "the message" },
    "an empty note is not sent, as before",
  );
  assert.deepEqual(seen, [
    { method: "GET", url: "/loops?cwd=~%2Fapp", body: undefined },
    {
      method: "POST",
      url: "/loops/message",
      body: { cwd: "~/app", recipe: "fix", task: "480" },
    },
  ]);
});
