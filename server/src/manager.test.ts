import assert from 'node:assert/strict';
import type net from 'node:net';
import { after, describe, it } from 'node:test';
import { WebSocketServer, type WebSocket } from 'ws';
import { Manager, parseStatus } from './manager.js';
import type { StoredServer } from './store.js';

const SECRET = 'a'.repeat(40);

export async function waitFor(check: () => boolean, timeoutMs = 3000, what = 'condition'): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

export function server(overrides: Partial<StoredServer> & { msmpPort: number }): StoredServer {
  return {
    id: 'srv-1',
    name: 'Test',
    host: '127.0.0.1',
    msmp: { port: overrides.msmpPort, secret: SECRET, tls: false, tlsInsecure: false },
    rcon: { enabled: false, port: 1, password: '' },
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

/** A fake MSMP server that answers server/status with one player and hands out the open socket. */
async function fakeMsmp(): Promise<{ port: number; socket: () => WebSocket | null; close: () => void }> {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  await new Promise((r) => wss.once('listening', r));
  let current: WebSocket | null = null;
  wss.on('connection', (ws) => {
    current = ws;
    ws.on('message', (data) => {
      const req = JSON.parse(data.toString()) as { id: number; method: string };
      const result = req.method === 'minecraft:server/status'
        ? { started: true, players: [{ id: 'u-1', name: 'Steve' }], version: { name: '1.21.10', protocol: 773 } }
        : null;
      ws.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, result }));
    });
  });
  return { port: (wss.address() as net.AddressInfo).port, socket: () => current, close: () => wss.close() };
}

const notify = (ws: WebSocket, name: string, params: unknown) =>
  ws.send(JSON.stringify({ jsonrpc: '2.0', method: `minecraft:notification/${name}`, params }));

describe('ServerConnection: malformed MSMP notifications', async () => {
  const fake = await fakeMsmp();
  const manager = new Manager();
  after(() => {
    manager.stopAll();
    fake.close();
  });

  it('ignores malformed notifications and keeps working', async () => {
    manager.add(server({ msmpPort: fake.port }));
    const conn = manager.get('srv-1');
    await waitFor(() => conn.summary.players.length === 1, 3000, 'first status');

    const ws = fake.socket()!;
    notify(ws, 'server/status', [{ started: true, players: { not: 'a list' } }]);
    notify(ws, 'server/status', [{ started: true, players: [null, 42, { name: 'Alex' }] }]);
    notify(ws, 'server/status', [{ started: 'yes', version: 'not an object', players: [{ id: 7 }] }]);
    notify(ws, 'players/joined', [null]);
    notify(ws, 'players/left', ['not a player']);
    notify(ws, 'gamerules/updated', [null]);
    // A valid notification afterwards must still be processed.
    notify(ws, 'players/joined', [{ id: 'u-2', name: 'Rae' }]);
    await waitFor(() => conn.summary.players.some((p) => p.name === 'Rae'), 3000, 'valid join after bad ones');

    // A status whose players field isn't a list must not change the summary.
    for (const p of conn.summary.players) {
      assert.equal(typeof p.name, 'string');
      assert.ok(p.id === undefined || typeof p.id === 'string');
    }
    assert.equal(conn.summary.msmp.connected, true);
    assert.ok(manager.recentEvents('srv-1').some((e) => e.level === 'warn' && e.text.startsWith('Ignored a malformed MSMP')));
  });
});

describe('parseStatus', () => {
  it('accepts valid status results', () => {
    assert.deepEqual(parseStatus({ started: true, players: [{ id: 'u', name: 'A' }], version: { name: '1.21.10', protocol: 773 } }), {
      started: true,
      players: [{ id: 'u', name: 'A' }],
      version: { name: '1.21.10', protocol: 773 },
    });
    assert.deepEqual(parseStatus({ started: false }), { started: false, players: [], version: null });
  });

  it('rejects malformed results as a whole', () => {
    for (const bad of [null, 'x', { players: {} }, { players: [null] }, { players: [{ id: 7 }] }, { started: 'yes' }, { version: 'x' }, { version: {} }]) {
      assert.equal(parseStatus(bad), undefined, JSON.stringify(bad));
    }
  });
});
