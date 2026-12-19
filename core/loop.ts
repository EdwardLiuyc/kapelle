/**
 * Loop recipes (M8-5, M11-6): where a loop finds one on the daemon's disk,
 * the list, and the orchestrator's first message.
 *
 * The daemon owns this because the folder a loop starts in, the person's
 * config folder and the package all live on its machine (M11-6). The HTTP
 * routes in `daemon/routes/loops.ts` serve this module; `client/loop.ts` only
 * asks them. A local client sees no change to the folders it sends, because
 * it already sends absolute paths (M11-5).
 *
 * A recipe is a Markdown file the person writes (D10). **No kapelle code
 * parses it**: this file finds it and pastes it, whole, into the first
 * message, after the orchestrator skill (`assets/orchestrator.md`) and before
 * the task and the note (D12). The skill is pasted, not named by its path: in
 * run 3 a path into another checkout led the orchestrator to `cd` there
 * (`docs/ORCHESTRATOR-SPIKES.md`).
 *
 * Three folders, and for one name the first wins: `<repo>/.kapelle/loops/`,
 * then `$XDG_CONFIG_HOME/kapelle/loops/`, then the package's own
 * `assets/loops/` (M10-4). The package's folder is last, so a person's recipe
 * of the same name always wins, and every repository has at least `starter`.
 * It is found beside this file, as the skill is, so a checkout and `dist/`
 * both work; `prepack` copies it.
 *
 * The repository is the nearest folder at or above the given one's real path
 * that holds a `.git`: a folder in a main checkout, a file in a worktree.
 * The real path, as git and the daemon see it: a link from one repository
 * into another names the other one. It is found on disk, with no git
 * subprocess. On Windows `realPathSyncOnDisk` gives one spelling for an 8.3,
 * changed-case, `\\?\` or mapped path (M13-7a). A recipe is a file: a folder
 * named `<name>.md` is skipped, and a link counts by what it points to. A
 * missing folder or file is skipped; one that cannot be read is an error, not
 * an empty folder. Failing the whole list is deliberate: a partial list could
 * hide the folder a person must fix,
 * while a start must never fall through to a lower-precedence recipe after a
 * read error. The user folder follows `userConfigPath`'s `XDG_CONFIG_HOME`
 * rule (`core/config.ts`); this module runs on the daemon, whose config folder
 * is the one that counts.
 */

import { type Dirent, existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { userConfigPath } from "./config.ts";
import { realPathSyncOnDisk } from "./runtime.ts";
import { STATE_DIR } from "./worktree.ts";

const SKILL = join(import.meta.dirname, "..", "assets", "orchestrator.md");
const SHIPPED = join(import.meta.dirname, "..", "assets", "loops");

/** The nearest folder at or above `cwd`'s real path with a `.git`, or
 *  none. A folder that does not exist is walked as typed. */
function gitTop(cwd: string): string | undefined {
  let dir = cwd;
  if (existsSync(cwd)) dir = realPathSyncOnDisk(cwd);
  for (; ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return undefined;
  }
}

/** Whether an error means the path is simply absent: missing, under a file,
 *  or a link loop. Any other error is a real read failure. */
const isAbsent = (err: unknown) => {
  const code = (err as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP";
};

/** Whether `path` is a file, following a link. A missing path or link loop is
 *  false; any other error is the caller's to report. */
const isFile = async (path: string) => {
  try {
    return (await stat(path)).isFile();
  } catch (err) {
    if (isAbsent(err)) return false;
    throw err;
  }
};

/** The folders a recipe is looked for in, the one that wins first. Outside
 *  a repository, only the person's own and the package's. */
export function loopFolders(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): string[] {
  const top = gitTop(cwd);
  return [
    ...(top ? [join(top, STATE_DIR, "loops")] : []),
    join(dirname(userConfigPath(env)), "loops"),
    SHIPPED,
  ];
}

/** One recipe file. `wins` is false when one of the same name in an earlier
 *  folder is the one a start uses. */
export interface Recipe {
  name: string;
  path: string;
  wins: boolean;
}

/** The recipes in the folders that were searched, by name; for one name,
 *  the winner first. Returning both saves the caller a second tree walk. */
export interface RecipeList {
  folders: string[];
  recipes: Recipe[];
}

/** Every recipe in the folders, by name; for one name, the winner first. */
export async function scanRecipes(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<RecipeList> {
  const folders = loopFolders(cwd, env);
  const found: Recipe[] = [];
  const seen = new Set<string>();
  for (const folder of folders) {
    let entries: Dirent[];
    try {
      entries = await readdir(folder, { withFileTypes: true });
    } catch (err) {
      if (!isAbsent(err)) throw err;
      entries = [];
    }
    for (const e of entries) {
      if (!e.name.endsWith(".md")) continue;
      const path = join(folder, e.name);
      if (!(await isFile(path))) continue;
      const name = e.name.slice(0, -".md".length);
      found.push({ name, path, wins: !seen.has(name) });
      seen.add(name);
    }
  }
  // A stable sort keeps the folder order inside one name.
  const recipes = found.sort((a, b) => {
    if (a.name === b.name) return 0;
    return a.name < b.name ? -1 : 1;
  });
  return { folders, recipes };
}

/** Just the recipes; retained for the core and packed-package tests. */
export async function listRecipes(
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<Recipe[]> {
  return (await scanRecipes(cwd, env)).recipes;
}

/** Why a loop start has no text. The route maps these to HTTP statuses. */
type LoopMessageFailure =
  | { kind: "invalid_recipe"; error: string }
  | { kind: "no_recipe"; error: string }
  | { kind: "read_failed"; error: string };

/** The text of recipe `name`, from the folder that wins, or why not. */
async function readRecipe(
  name: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<{ text: string } | LoopMessageFailure> {
  if (!name || name.includes("/") || name.includes("\0")) {
    return {
      kind: "invalid_recipe",
      error: `a recipe name is a file name, with no "/" or NUL: ${name}`,
    };
  }
  const folders = loopFolders(cwd, env);
  for (const folder of folders) {
    const path = join(folder, `${name}.md`);
    try {
      if (!(await isFile(path))) continue;
      return { text: await readFile(path, "utf8") };
    } catch (err) {
      if (isAbsent(err)) continue;
      return {
        kind: "read_failed",
        error: `cannot read ${path}: ${(err as Error).message}`,
      };
    }
  }
  return {
    kind: "no_recipe",
    error: `no recipe named ${name}: looked in ${folders.join(" and ")}`,
  };
}

/** The four parts of the first message, in order. The note is left out when
 *  there is none. */
const firstMessage = (p: {
  skill: string;
  recipe: string;
  name: string;
  task: string;
  note?: string;
}) =>
  [
    "[the orchestrator skill]",
    p.skill.trim(),
    "",
    `[the recipe: ${p.name}]`,
    p.recipe.trim(),
    "",
    "[the task]",
    p.task,
    ...(p.note ? ["", "[the note]", p.note] : []),
  ].join("\n");

/** The orchestrator's first message for a loop, or why there is none: the
 *  recipe is missing, or it or the skill cannot be read. `skillPath` is for
 *  a test. */
export async function loopMessage(
  l: { recipe: string; task: string; note?: string },
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  skillPath = SKILL,
): Promise<{ text: string } | LoopMessageFailure> {
  const recipe = await readRecipe(l.recipe, cwd, env);
  if ("error" in recipe) return recipe;
  let skill: string;
  try {
    skill = await readFile(skillPath, "utf8");
  } catch (err) {
    return {
      kind: "read_failed",
      error: `cannot read ${skillPath}: ${(err as Error).message}`,
    };
  }
  return {
    text: firstMessage({
      skill,
      recipe: recipe.text,
      name: l.recipe,
      task: l.task,
      ...(l.note && { note: l.note }),
    }),
  };
}
