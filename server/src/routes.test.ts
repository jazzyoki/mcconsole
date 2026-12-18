import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ConnectionTestResult } from '@mcconsole/shared';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { Auth, SESSION_COOKIE } from './auth.js';
import { Manager } from './manager.js';
import { ServerStore } from './store.js';
import { SECRET, fakeMsmp, result, vanillaMsmp, waitFor } from './testing/fakes.js';

const PASSWORD = 'test-password-123';

async function testApp(): Promise<{ app: FastifyInstance; dir: string; manager: Manager }> {
  const dir = mkdtempSync(path.join(tmpdir(), 'mcc-routes-'));
  const manager = new Manager();
  const app = await buildApp({
    auth: new Auth('admin', PASSWORD, 'test-session-secret', 60_000),
    store: new ServerStore(dir),
    manager,
    webDist: null,
    version: '1.2.3',
  });
  return { app, dir, manager };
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
  let manager: Manager;
  let cookie: string;
  before(async () => {
    ({ app, dir, manager } = await testApp());
    cookie = await login(app);
  });
  after(async () => {
    manager.stopAll();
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

  it('GET /api/version needs a session', async () => {
    assert.equal((await app.inject({ url: '/api/version' })).statusCode, 401);
    const res = await app.inject({ url: '/api/version', headers: { cookie } });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { version: '1.2.3' });
  });

  it('rejects a forged or expired session cookie', async () => {
    const forged = `${SESSION_COOKIE}=${String(Date.now() + 60_000)}.not-a-signature`;
    assert.equal((await app.inject({ url: '/api/servers', headers: { cookie: forged } })).statusCode, 401);
  });
});

describe('Saved credentials', () => {
  it('the connection test does not send a saved secret to a new address', async () => {
    const { app, dir, manager } = await testApp();
    try {
      const cookie = await login(app);
      const headers = { cookie, 'x-mcconsole': '1' };
      const created = await app.inject({
        method: 'POST',
        url: '/api/servers',
        headers,
        payload: { name: 'S', host: '127.0.0.1', msmpPort: 1, msmpSecret: 'a'.repeat(40), msmpTls: false, msmpTlsInsecure: false, rconEnabled: false, rconPort: 25575 },
      });
      assert.equal(created.statusCode, 201);
      const id = created.json<{ id: string }>().id;
      const moved = { id, name: 'S', host: '127.0.0.2', msmpPort: 1, msmpSecret: '', msmpTls: false, msmpTlsInsecure: false, rconEnabled: false, rconPort: 25575 };
      const test = await app.inject({ method: 'POST', url: '/api/servers/test', headers, payload: moved });
      assert.equal(test.statusCode, 400);
      assert.match(test.json<{ error: string }>().error, /MSMP secret again/);
      const save = await app.inject({ method: 'PUT', url: `/api/servers/${id}`, headers, payload: moved });
      assert.equal(save.statusCode, 400);
    } finally {
      manager.stopAll();
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Connection test', () => {
  for (const [what, answer, error] of [
    ['a status that is not a status', { result: { started: true, players: {} } }, /invalid status/],
    ['a reply without result or error', {}, /Malformed reply/],
  ] as const) {
    it(`fails on ${what}`, async () => {
      const fake = await fakeMsmp((req, ws) => ws.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, ...answer })));
      const { app, dir, manager } = await testApp();
      try {
        const cookie = await login(app);
        const res = await app.inject({
          method: 'POST',
          url: '/api/servers/test',
          headers: { cookie, 'x-mcconsole': '1' },
          payload: { name: 'S', host: '127.0.0.1', msmpPort: fake.port, msmpSecret: SECRET, msmpTls: false, msmpTlsInsecure: false, rconEnabled: false, rconPort: 25575 },
        });
        assert.equal(res.statusCode, 200);
        const result = res.json<ConnectionTestResult>();
        assert.equal(result.msmp.ok, false);
        assert.match(result.msmp.error ?? '', error);
      } finally {
        manager.stopAll();
        await app.close();
        await fake.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }
});

describe('Request validation', () => {
  it('rejects wrongly typed input with 400 before anything is sent to the server', async () => {
    const { app, dir, manager } = await testApp();
    try {
      const cookie = await login(app);
      const headers = { cookie, 'x-mcconsole': '1' };
      const created = await app.inject({
        method: 'POST',
        url: '/api/servers',
        headers,
        payload: { name: 'S', host: '127.0.0.1', msmpPort: 1, msmpSecret: SECRET, msmpTls: false, msmpTlsInsecure: false, rconEnabled: false, rconPort: 25575 },
      });
      const id = created.json<{ id: string }>().id;
      const cases: [string, string, unknown][] = [
        ['PUT', 'settings', { max_players: '20' }],
        ['PUT', 'settings', { view_distance: 99 }],
        ['PUT', 'settings', { enforce_allowlist: 'true' }],
        ['PUT', 'settings', { difficulty: 3 }],
        ['PUT', 'settings', ['motd']],
        ['POST', 'players/kick', { players: { name: 'Steve' } }],
        ['POST', 'players/kick', { players: [{ name: 5 }] }],
        ['POST', 'access/ip_bans/add', { ip: 'abc' }],
        ['POST', 'access/ip_bans/add', { ip: '999.1.1.1' }],
        ['POST', 'access/operators/add', { name: 'Steve', permissionLevel: '4' }],
        ['POST', 'access/bans/add', { name: 'Steve', reason: 7 }],
        ['POST', 'save', { flush: 'yes' }],
        ['POST', 'message', { message: 5 }],
        ['POST', 'message', { message: 'hi', overlay: 'true' }],
        ['POST', 'rcon', { command: ['list'] }],
        ['PUT', 'gamerules', { key: 'keep_inventory', value: 'true' }],
        ['PUT', 'gamerules', { key: 'a b', value: true }],
      ];
      for (const [method, path, payload] of cases) {
        const res = await app.inject({ method: method as 'PUT' | 'POST', url: `/api/servers/${id}/${path}`, headers, payload: payload as object });
        assert.equal(res.statusCode, 400, `${method} ${path} ${JSON.stringify(payload)} -> ${res.statusCode} ${res.body}`);
      }
      // A valid request gets past validation (and then fails because nothing is listening on port 1).
      const ok = await app.inject({ method: 'PUT', url: `/api/servers/${id}/settings`, headers, payload: { view_distance: 12 } });
      assert.equal(ok.statusCode, 502);
      assert.match(ok.json<{ error: string }>().error, /not connected/);
    } finally {
      manager.stopAll();
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Operators', () => {
  it('are listed on their own, so a failing access list does not hide them', async () => {
    const operator = { player: { id: 'u-1', name: 'Steve' }, permissionLevel: 4, bypassesPlayerLimit: false };
    const fake = await fakeMsmp((req, ws) => {
      if (req.method === 'minecraft:operators') result(ws, req.id, [operator]);
      else if (req.method === 'minecraft:bans') ws.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32603, message: 'Internal error' } }));
      else vanillaMsmp(req, ws);
    });
    const { app, dir, manager } = await testApp();
    try {
      const cookie = await login(app);
      const added = await app.inject({
        method: 'POST',
        url: '/api/servers',
        headers: { cookie, 'x-mcconsole': '1' },
        payload: { name: 'Test', host: '127.0.0.1', msmpPort: fake.port, msmpSecret: SECRET, msmpTls: false, msmpTlsInsecure: false, rconEnabled: false, rconPort: 25575 },
      });
      assert.equal(added.statusCode, 201);
      const id = (added.json() as { id: string }).id;
      await waitFor(() => manager.get(id).summary.msmp.connected, 3000, 'MSMP connection');

      const operators = await app.inject({ url: `/api/servers/${id}/operators`, headers: { cookie } });
      assert.equal(operators.statusCode, 200);
      assert.deepEqual(operators.json(), [operator]);
      assert.equal((await app.inject({ url: `/api/servers/${id}/access`, headers: { cookie } })).statusCode, 502);
      assert.equal((await app.inject({ url: `/api/servers/${id}/operators` })).statusCode, 401);
    } finally {
      manager.stopAll();
      await app.close();
      await fake.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
