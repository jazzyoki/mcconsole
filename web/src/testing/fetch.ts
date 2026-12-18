import { vi } from 'vitest';

export interface Reply {
  status?: number;
  body?: unknown;
}

/** A promise with its resolve and reject functions, to finish a request when the test says so. */
export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * Replaces fetch. `route` gets the method and the path after /api and returns a reply (or a promise of one);
 * throwing or rejecting acts like a network error.
 */
export function mockApi(route: (method: string, path: string, body: unknown) => Reply | Promise<Reply>) {
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const reply = await route(method, url.replace(/^\/api/, ''), body);
    const status = reply.status ?? 200;
    return { ok: status >= 200 && status < 300, status, statusText: String(status), json: async () => reply.body ?? {} } as Response;
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
