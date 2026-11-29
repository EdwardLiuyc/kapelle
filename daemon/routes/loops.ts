/**
 * The loop routes (M11-6): the recipes on the daemon's disk and the whole
 * first message a loop's orchestrator receives.
 *
 * A recipe's repository folder, the daemon user's config folder and the
 * package's own folder are all read here, never by a client. The recipe stays
 * opaque text: `core/loop.ts` finds it and pastes it; this file checks only
 * the request fields and maps its failures to HTTP.
 *
 * **Both routes take any folder the daemon's user can read, added or not.**
 * This matches `GET /folders`: a loop can list recipes before its repository
 * is added, and a token holder can already add a folder and run a command.
 * Opening the loop's room still needs an added repository (`POST /rooms`).
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { LoopListReply, LoopMessageReply } from "../../client/contract.ts";
import { loopMessage, scanRecipes } from "../../core/loop.ts";
import { toLoopRecipe } from "../dto.ts";
import { existingDir, type Route, readBody, refusal, send } from "../http.ts";

/** `GET /loops?cwd=…`: every recipe and every folder searched, in order. */
async function getLoops(res: ServerResponse, query: URLSearchParams) {
  const cwd = existingDir(query.get("cwd"), "cwd");
  const { folders, recipes } = await scanRecipes(cwd);
  send(res, 200, {
    folders,
    recipes: recipes.map(toLoopRecipe),
  } satisfies LoopListReply);
}

/** `POST /loops/message {cwd, recipe, task, note?}`: the first message. */
async function postLoopMessage(req: IncomingMessage, res: ServerResponse) {
  const body = await readBody(req, ["cwd", "recipe", "task", "note"]);
  const cwd = existingDir(body.cwd, "cwd");
  // The JSON body is unknown until checked at this route boundary.
  // pi-lens-ignore: no-runtime-typeof
  if (typeof body.recipe !== "string" || !body.recipe) {
    throw refusal(
      400,
      "invalid_request",
      '"recipe" must be a non-empty string',
    );
  }
  // pi-lens-ignore: no-runtime-typeof
  if (typeof body.task !== "string" || !body.task.trim()) {
    throw refusal(400, "invalid_request", '"task" must be a non-empty string');
  }
  // pi-lens-ignore: no-runtime-typeof
  if (body.note !== undefined && typeof body.note !== "string") {
    throw refusal(400, "invalid_request", '"note" must be a string');
  }
  const start = await loopMessage(
    {
      recipe: body.recipe,
      task: body.task,
      ...(body.note !== undefined && { note: body.note }),
    },
    cwd,
  );
  if ("error" in start) {
    if (start.kind === "invalid_recipe") {
      throw refusal(400, "invalid_request", start.error);
    }
    if (start.kind === "no_recipe") {
      throw refusal(404, "no_recipe", start.error);
    }
    throw refusal(500, "internal", start.error);
  }
  send(res, 200, { text: start.text } satisfies LoopMessageReply);
}

/** The loop rows: a read-only list and the first-message builder. */
export function loopRoutes(): Route[] {
  return [
    {
      method: "GET",
      pattern: /^\/loops$/,
      handler: ({ res, query }) => getLoops(res, query),
    },
    {
      method: "POST",
      pattern: /^\/loops\/message$/,
      handler: ({ req, res }) => postLoopMessage(req, res),
    },
  ];
}
