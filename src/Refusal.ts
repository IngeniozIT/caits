/**
 * A refusal that the user can read: its detail tells the user why, and how to correct the request. An adapter that calls the backend
 * gives one for a problem that has a detail (RFC 9457); any other error is a failure that the user cannot correct.
 */
export class Refusal extends Error {
  constructor(readonly detail: string) {
    super(detail);
    this.name = "Refusal";
  }
}

/** The detail of what a `catch` gets: that of a refusal, or nothing for any other failure, which the user cannot correct. */
export function detailOf(caught: unknown): string | undefined {
  return caught instanceof Refusal ? caught.detail : undefined;
}
