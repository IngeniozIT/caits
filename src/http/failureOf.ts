import { Refusal } from "../Refusal.js";

/** The error of a refused HTTP request: a refusal with the `detail` of its problem when it is text, otherwise an error with its status. */
export async function failureOf(response: Response): Promise<Error> {
  const fallback = new Error(`HTTP ${response.status}`);
  try {
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null && "detail" in body && typeof body.detail === "string" ? new Refusal(body.detail) : fallback;
  } catch {
    return fallback;
  }
}
