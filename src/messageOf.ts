/**
 * The message of what a `catch` gets: the message of an error, or the text of anything else, which JavaScript lets a program throw. A
 * catch gets `unknown`: this gives its message without `as`.
 */
export function messageOf(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}
