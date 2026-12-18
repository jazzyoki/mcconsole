import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildApp } from './app.js';
import { Auth } from './auth.js';
import { parseTrustProxy } from './config.js';
import { Manager } from './manager.js';
import { ServerStore } from './store.js';

const PASSWORD = 'test-password-123';
const newAuth = () => new Auth('admin', PASSWORD, 'test-session-secret', 60_000);

describe('Auth.login', () => {
  it('accepts the right credentials and rejects wrong ones', async () => {
    const auth = newAuth();
    assert.equal(await auth.login('c1', 'admin', PASSWORD), 'ok');
    assert.equal(await auth.login('c1', 'admin', 'nope'), 'wrong');
    assert.equal(await auth.login('c1', 'root', PASSWORD), 'wrong');
  });

  it('allows 10 attempts per client, also when they arrive at once', async () => {
    const auth = newAuth();
    const results = await Promise.all(Array.from({ length: 30 }, () => auth.login('c1', 'admin', 'nope')));
    const counted = results.filter((r) => r === 'wrong').length;
    assert.ok(counted <= 10, `${counted} attempts were checked`);
    assert.ok(results.every((r) => r === 'wrong' || r === 'limited' || r === 'busy'));
    while ((await auth.login('c1', 'admin', 'nope')) !== 'limited');
    // Even the right password is refused now; other clients are unaffected.
    assert.equal(await auth.login('c1', 'admin', PASSWORD), 'limited');
    assert.equal(await auth.login('c2', 'admin', PASSWORD), 'ok');
  });

  it('limits how many password checks run at once', async () => {
    const auth = newAuth();
    const results = await Promise.all(Array.from({ length: 12 }, (_, i) => auth.login(`client-${i}`, 'admin', 'nope')));
    assert.ok(results.includes('busy'));
    assert.ok(results.filter((r) => r === 'wrong').length <= 4);
  });

  it('rejects oversized input without hashing it', async () => {
    assert.equal(await newAuth().login('c1', 'admin', 'x'.repeat(5000)), 'wrong');
  });
});

describe('parseTrustProxy', () => {
  it('defaults to trusting no proxy', () => {
    assert.equal(parseTrustProxy(undefined), false);
    assert.equal(parseTrustProxy(''), false);
    assert.equal(parseTrustProxy('false'), false);
    assert.equal(parseTrustProxy('true'), true);
    assert.equal(parseTrustProxy(' loopback '), 'loopback');
  });
});

describe('Login throttling over HTTP', () => {
  async function withApp(trustProxy: boolean | string, fn: (app: Awaited<ReturnType<typeof buildApp>>) => Promise<void>) {
    const dir = mkdtempSync(path.join(tmpdir(), 'mcc-auth-'));
    const app = await buildApp({ auth: newAuth(), store: new ServerStore(dir), manager: new Manager(), trustProxy, webDist: null });
    try {
      await fn(app);
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const failures = async (app: Awaited<ReturnType<typeof buildApp>>, from: string, forwardedFor: (i: number) => string | undefined) => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) {
      const xff = forwardedFor(i);
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: from,
        headers: xff ? { 'x-forwarded-for': xff } : {},
        payload: { username: 'admin', password: 'wrong' },
      });
      codes.push(res.statusCode);
    }
    return codes;
  };
  const LIMITED = [...Array(10).fill(401), 429];

  it('ignores X-Forwarded-For by default', async () => {
    await withApp(false, async (app) => {
      assert.deepEqual(await failures(app, '198.51.100.7', (i) => `203.0.113.${i}`), LIMITED);
    });
  });

  it('with TRUST_PROXY=loopback, only the local proxy may name the client', async () => {
    await withApp('loopback', async (app) => {
      // A direct client can't pick a new address for each attempt.
      assert.deepEqual(await failures(app, '198.51.100.7', (i) => `203.0.113.${i}`), LIMITED);
      // Behind the proxy, each user has their own count: one locked out user doesn't lock out the rest.
      assert.deepEqual(await failures(app, '127.0.0.1', () => '100.64.0.5'), LIMITED);
      const other = await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        remoteAddress: '127.0.0.1',
        headers: { 'x-forwarded-for': '100.64.0.6' },
        payload: { username: 'admin', password: PASSWORD },
      });
      assert.equal(other.statusCode, 200);
    });
  });
});
