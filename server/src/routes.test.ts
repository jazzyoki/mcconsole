import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { Auth, SESSION_COOKIE } from './auth.js';
import { Manager } from './manager.js';
import { ServerStore } from './store.js';

const PASSWORD = 'test-password-123';

async function testApp(): Promise<{ app: FastifyInstance; dir: string }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'mcc-routes-'));
  const app = await buildApp({
    auth: new Auth('admin', PASSWORD, 'test-session-secret', 60_000),
    store: new ServerStore(dir),
    manager: new Manager(),
    webDist: null,
  });
  return { app, dir };
}

async function login(app: FastifyInstance): Promise<string> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { 'x-mcconsole': '1' },
    payload: { username: 'admin', password: PASSWORD },
  });
  assert.equal(res.statusCode, 200);
  const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE);
  assert.ok(cookie);
  return `${SESSION_COOKIE}=${cookie.value}`;
}

describe('API authentication', () => {
  let app: FastifyInstance;
  let dir: string;
  let cookie: string;
  before(async () => {
    ({ app, dir } = await testApp());
    cookie = await login(app);
  });
  after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // Different spellings the router matches to the same route.
  const listSpellings = ['/api/servers', '/%61pi/servers', '/api/%73ervers', '/%61%70%69/%73%65%72%76%65%72%73', '/api/servers?x=1'];
  const testSpellings = ['/api/servers/test', '/%61pi/servers/test', '/api/servers/%74est'];

  it('health and login need no session', async () => {
    assert.equal((await app.inject({ url: '/api/health' })).statusCode, 200);
  });

  for (const url of listSpellings) {
    it(`GET ${url} needs a session`, async () => {
      assert.equal((await app.inject({ url })).statusCode, 401);
      assert.equal((await app.inject({ url, headers: { cookie } })).statusCode, 200);
    });
  }

  for (const url of testSpellings) {
    it(`POST ${url} needs a session and the CSRF header`, async () => {
      const payload = { name: '' };
      assert.equal((await app.inject({ method: 'POST', url, payload })).statusCode, 401);
      assert.equal((await app.inject({ method: 'POST', url, payload, headers: { cookie } })).statusCode, 403);
      // With both, the request reaches the handler, which rejects the empty name.
      assert.equal((await app.inject({ method: 'POST', url, payload, headers: { cookie, 'x-mcconsole': '1' } })).statusCode, 400);
    });
  }

  it('rejects a forged or expired session cookie', async () => {
    const forged = `${SESSION_COOKIE}=${String(Date.now() + 60_000)}.not-a-signature`;
    assert.equal((await app.inject({ url: '/api/servers', headers: { cookie: forged } })).statusCode, 401);
  });
});
