import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { Auth, SESSION_COOKIE } from './auth.js';
import { Manager } from './manager.js';
import { ServerStore } from './store.js';
import { waitFor } from './testing/fakes.js';

const PASSWORD = 'test-password-123';

async function listening(sessionMs = 60_000) {
  const dir = mkdtempSync(path.join(tmpdir(), 'mcc-stream-'));
  const manager = new Manager();
  const app = await buildApp({ auth: new Auth('admin', PASSWORD, 'secret', sessionMs), store: new ServerStore(dir), manager, webDist: null });
  await app.listen({ port: 0, host: '127.0.0.1' });
  const port = (app.server.address() as net.AddressInfo).port;
  const cleanup = async () => {
    manager.stopAll();
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  };
  return { app, manager, port, cleanup };
}

async function login(app: FastifyInstance): Promise<string> {
  const res = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'admin', password: PASSWORD } });
  const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE)!;
  return `${SESSION_COOKIE}=${cookie.value}`;
}

/** Opens /api/stream and resolves once the snapshot arrived. `ended` resolves when the server ends the response. */
function openStream(port: number, cookie: string, opts: { paused?: boolean } = {}) {
  return new Promise<{ res: http.IncomingMessage; ended: Promise<void>; destroy: () => void }>((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/api/stream', headers: { cookie } }, (res) => {
      if (res.statusCode !== 200) return reject(new Error(`status ${res.statusCode}`));
      const ended = new Promise<void>((r) => {
        res.once('end', () => r());
        res.once('close', () => r());
      });
      const done = () => resolve({ res, ended, destroy: () => req.destroy() });
      if (opts.paused) {
        res.pause();
        done();
      } else {
        res.once('data', done);
        res.on('data', () => undefined);
      }
    });
    req.on('error', reject);
  });
}

const within = <T>(p: Promise<T>, ms: number, what: string) =>
  Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms))]);

describe('Live stream lifetime', () => {
  it('ends on logout, and the session no longer works', async () => {
    const { app, port, cleanup } = await listening();
    try {
      const cookie = await login(app);
      const stream = await openStream(port, cookie);
      const out = await app.inject({ method: 'POST', url: '/api/auth/logout', headers: { cookie } });
      assert.equal(out.statusCode, 200);
      await within(stream.ended, 2000, 'ending the stream after logout');
      assert.equal((await app.inject({ url: '/api/servers', headers: { cookie } })).statusCode, 401, 'the old cookie still works');
    } finally {
      await cleanup();
    }
  });

  it('ends when the session expires', async () => {
    const { app, port, cleanup } = await listening(600);
    try {
      const stream = await openStream(port, await login(app));
      await within(stream.ended, 3000, 'ending the stream at session expiry');
    } finally {
      await cleanup();
    }
  });

  it('does not hold up shutdown', async () => {
    const { app, port, cleanup } = await listening();
    const stream = await openStream(port, await login(app));
    await within(app.close(), 3000, 'closing with an open stream');
    await within(stream.ended, 1000, 'ending the stream on shutdown');
    await cleanup();
  });

  it('drops a reader that stops reading', async () => {
    const { app, manager, port, cleanup } = await listening();
    try {
      const stream = await openStream(port, await login(app), { paused: true });
      const big = 'x'.repeat(256 * 1024);
      await waitFor(() => manager.subscriberCount === 1, 2000, 'the stream to subscribe');
      for (let i = 0; i < 200 && manager.subscriberCount > 0; i++) {
        manager.broadcast({ type: 'removed', id: big });
        await new Promise((r) => setImmediate(r));
      }
      assert.equal(manager.subscriberCount, 0, 'a stalled reader is still subscribed after 50 MB of messages');
      stream.destroy();
    } finally {
      await cleanup();
    }
  });
});
