import { VisionServiceError, type ServiceFailure } from './provider.ts';

export type Fetch = typeof fetch;

export interface HttpCall {
  fetch: Fetch;
  url: string;
  headers: Record<string, string>;
  /** Sent as JSON with POST. Left out, the call is a GET. */
  body?: unknown;
  timeoutMs: number;
}

const kindFor = (status: number, message: string): ServiceFailure => {
  if (status === 401 || status === 403) return 'key';
  // Some services answer a bad key with a plain 400.
  if (status === 400 && /api.?key/i.test(message)) return 'key';
  if (status === 404) return 'model';
  if (status === 429 || status === 503 || status === 529) return 'busy';
  return 'other';
};

const errorMessage = (body: unknown): string => {
  const error = (body as { error?: { message?: unknown } } | null)?.error;
  return typeof error?.message === 'string' ? error.message.slice(0, 200) : '';
};

async function once(call: HttpCall): Promise<unknown> {
  let response: Response;
  try {
    response = await call.fetch(call.url, {
      method: call.body === undefined ? 'GET' : 'POST',
      headers: call.body === undefined ? call.headers : { ...call.headers, 'content-type': 'application/json' },
      ...(call.body === undefined ? {} : { body: JSON.stringify(call.body) }),
      signal: AbortSignal.timeout(call.timeoutMs),
    });
  } catch {
    // Offline, DNS, or the timeout. The reason is never the key, so nothing from it is kept.
    throw new VisionServiceError('unreachable');
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = errorMessage(body);
    throw new VisionServiceError(kindFor(response.status, message), response.status, message);
  }
  return body;
}

/**
 * One JSON call to a service, tried a second time if the service could not be
 * reached or said it was overloaded. A photo is checked in a race against
 * other buyers, so it is not worth waiting longer than that.
 */
export async function callJson(call: HttpCall): Promise<unknown> {
  try {
    return await once(call);
  } catch (error) {
    const again = error instanceof VisionServiceError && (error.kind === 'unreachable' || (error.status ?? 0) >= 500);
    if (!again) throw error;
    return once(call);
  }
}
