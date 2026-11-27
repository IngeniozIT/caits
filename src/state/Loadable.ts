/**
 * Data that a view asked for: nobody asked yet, the answer is on its way, or it came back loaded or failed. A failure has the detail of a
 * refusal, which the user can read (see Refusal), or none for a failure that the user cannot correct.
 */
export type Loadable<T> =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "loaded"; data: T }
  | { status: "failed"; detail: string | undefined };

export type Settled<T> = Extract<Loadable<T>, { status: "loaded" | "failed" }>;

/** The answer, loaded or failed; undefined while nobody asked or the answer is on its way. */
export function settled<T>(loadable: Loadable<T>): Settled<T> | undefined {
  return loadable.status === "loaded" || loadable.status === "failed" ? loadable : undefined;
}
