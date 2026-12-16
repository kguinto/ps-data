// Retrying downloads. Pure apart from the wait between attempts.

/** An HTTP response that isn't a success. */
export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * Whether a failed request may work if repeated: a server error, or a
 * connection that failed or dropped (`fetch` rejects with a TypeError). Not a
 * rate limit, which can take an hour to clear.
 */
export function isTransient(error: unknown): boolean {
  return error instanceof HttpError ? error.status >= 500 : error instanceof TypeError;
}

/** Runs `request`, repeating it on transient errors after each delay (ms) in turn. Any other error is thrown at once. */
export async function withRetry<T>(request: () => Promise<T>, delays: readonly number[] = [1000, 4000]): Promise<T> {
  for (const delay of delays) {
    try {
      return await request();
    } catch (error) {
      if (!isTransient(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  return request();
}
