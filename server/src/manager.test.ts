import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { Manager, parseStatus } from './manager.js';
import type { StoredServer } from './store.js';
import { SECRET, fakeMsmp, fakeRcon, notify, vanillaRcon, waitFor } from './testing/fakes.js';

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

describe('ServerConnection: malformed MSMP notifications', async () => {
  const fake = await fakeMsmp();
  const manager = new Manager();
  after(async () => {
    manager.stopAll();
    await fake.close();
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

describe('ServerConnection: RCON connections', async () => {
  const rcon = await fakeRcon(vanillaRcon({ authDelayMs: 150 }));
  const manager = new Manager();
  after(async () => {
    manager.stopAll();
    await rcon.close();
  });

  it('shares one connection between startup and concurrent commands, and closes it on stop', async () => {
    manager.add(server({ id: 'srv-rcon', msmpPort: 1, rcon: { enabled: true, port: rcon.port, password: 'pw' } }));
    const conn = manager.get('srv-rcon');
    // Startup is still authenticating while these arrive.
    const outputs = await Promise.all([conn.rconCommand('one'), conn.rconCommand('two')]);
    assert.deepEqual(outputs, ['ran: one', 'ran: two']);
    assert.equal(rcon.peak(), 1, 'more than one RCON connection was opened');
    assert.equal(conn.summary.rcon.connected, true);

    manager.remove('srv-rcon');
    await waitFor(() => rcon.open() === 0, 3000, 'RCON sockets to close after stop');
  });
});
