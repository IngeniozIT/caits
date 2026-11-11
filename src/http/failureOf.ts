/** The error of a refused HTTP request: the `detail` of its problem when it is text, otherwise its status. */
export async function failureOf(response: Response): Promise<Error> {
  const fallback = `HTTP ${response.status}`;
  try {
    const body: unknown = await response.json();
    return new Error(typeof body === "object" && body !== null && "detail" in body && typeof body.detail === "string" ? body.detail : fallback);
  } catch {
    return new Error(fallback);
  }
}
