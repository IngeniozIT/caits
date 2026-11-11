/**
 * The code of an error of Node that a `catch` gets, as `ENOENT` for a file that does not exist: none for an error without a code, or for
 * anything else. A catch gets `unknown`: this reads its code without `as`.
 */
export function codeOf(caught: unknown): string | undefined {
  return caught instanceof Error && "code" in caught && typeof caught.code === "string" ? caught.code : undefined;
}
