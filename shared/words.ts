/**
 * Command words, with quotes (M13-4, D14): one copy for the chat and the
 * registry.
 *
 * A quote mark that starts a word groups up to its matching partner, and
 * the quote marks are removed. A quote inside a word or without a matching
 * partner is literal and does not group words. A backslash is always an
 * ordinary character, so Windows paths stay as typed. `--cmd`, run-file
 * `cmd`, room agent `cmd` and `kapelle demo` all split through this, and the
 * chat's commands use it too.
 *
 * Like every file in `shared/`, this one imports only `shared/` and Node's
 * built-in modules, never another folder of the repo.
 */

export function words(s: string): string[] {
  return [...s.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
    (m) => m[1] ?? m[2] ?? m[3] ?? "",
  );
}
