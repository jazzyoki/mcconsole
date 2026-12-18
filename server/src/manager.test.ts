import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import type { StreamMessage } from '@mcconsole/shared';
import { MAX_EVENT_BYTES, MAX_EVENT_DETAIL, Manager, parseStatus } from './manager.js';
import type { StoredServer } from './store.js';
import { SECRET, STATUS, fakeMsmp, fakeRcon, notify, result, vanillaMsmp, vanillaRcon, waitFor } from './testing/fakes.js';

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

const rpcError = (message: string) => (req: { id?: unknown }, ws: import('ws').WebSocket) =>
  ws.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32603, message } }));

describe('ServerConnection: status freshness', () => {
  it('shows failed polls before "starting", and clears them on success', async () => {
    let mode: 'silent' | 'ok' | 'error' = 'silent';
    const fake = await fakeMsmp((req, ws) => {
      if (req.method !== 'minecraft:server/status') return result(ws, req.id, null);
      if (mode === 'ok') result(ws, req.id, STATUS);
      else if (mode === 'error') rpcError('Internal error')(req, ws);
    });
    const manager = new Manager({ pollIntervalMs: 30, msmpCallTimeoutMs: 100 });
    try {
      manager.add(server({ id: 's', msmpPort: fake.port }));
      const conn = manager.get('s');
      await waitFor(() => conn.summary.msmp.error !== null, 3000, 'the first status timeout');
      assert.equal(conn.summary.health, 'degraded');
      mode = 'ok';
      await waitFor(() => conn.summary.health === 'healthy', 3000, 'healthy');
      assert.equal(conn.summary.msmp.error, null);
      mode = 'error';
      await waitFor(() => conn.summary.health === 'degraded', 3000, 'degraded after an RPC error');
      assert.match(conn.summary.healthReason, /Internal error/);
      mode = 'ok';
      await waitFor(() => conn.summary.health === 'healthy', 3000, 'healthy again');
      assert.equal(fake.connections(), 1, 'an RPC error must not cause a reconnect');
    } finally {
      manager.stopAll();
      await fake.close();
    }
  });

  it('reconnects when an open connection stops answering', async () => {
    const fake = await fakeMsmp((req, ws) => {
      if (req.method !== 'minecraft:server/status') result(ws, req.id, null);
    });
    const manager = new Manager({ pollIntervalMs: 20, msmpCallTimeoutMs: 60, reconnectMinMs: 50 });
    try {
      manager.add(server({ id: 's', msmpPort: fake.port }));
      await waitFor(() => fake.connections() >= 2, 5000, 'a reconnect');
    } finally {
      manager.stopAll();
      await fake.close();
    }
  });
});

describe('Manager: removed and replaced servers', () => {
  it('a late reply does not publish a removed or replaced server again', async () => {
    let motdCalls = 0;
    const fake = await fakeMsmp((req, ws) => {
      // The first MOTD read (initial poll) is answered; later ones never are.
      if (req.method === 'minecraft:serversettings/motd' && ++motdCalls > 1) return;
      vanillaMsmp(req, ws);
    });
    const manager = new Manager({ pollIntervalMs: 60_000 });
    const messages: StreamMessage[] = [];
    manager.subscribe((m) => messages.push(m));
    try {
      for (const action of ['remove', 'replace'] as const) {
        manager.add(server({ id: action, msmpPort: fake.port }));
        const old = manager.get(action);
        await waitFor(() => old.summary.motd === 'A server', 3000, 'first poll');
        const refresh = old.refreshInfo(); // waits for a MOTD that never comes
        await waitFor(() => motdCalls >= 2, 3000, 'MOTD request');
        const from = messages.length;
        if (action === 'remove') manager.remove(action);
        else manager.replace(server({ id: action, name: 'New', msmpPort: fake.port }));
        await refresh; // stop() fails the pending calls; the refresh then finishes
        await new Promise((r) => setTimeout(r, 50));
        const stale = messages.slice(from).filter((m) => (m.type === 'server' && m.server === old.summary) || (m.type === 'event' && m.event.serverName === 'Test' && action === 'remove'));
        assert.deepEqual(stale, [], `${action}: the old connection published after it was stopped`);
        motdCalls = 0;
      }
    } finally {
      manager.stopAll();
      await fake.close();
    }
  });
});

describe('Manager: event history limits and redaction', () => {
  it('truncates large details and keeps the history within its byte budget', () => {
    const manager = new Manager();
    try {
      manager.add(server({ id: 's', msmpPort: 1 }));
      const conn = manager.get('s');
      manager.addEvent(conn, 'rcon', 'info', '> dump', 'x'.repeat(MAX_EVENT_DETAIL * 3));
      const [first] = manager.recentEvents('s');
      assert.ok(first!.detail!.length <= MAX_EVENT_DETAIL + 100);
      assert.ok(/truncated/i.test(first!.detail!.slice(-100)), 'the detail says it was truncated');
      for (let i = 0; i < 100; i++) manager.addEvent(conn, 'rcon', 'info', `> big ${i}`, 'y'.repeat(60_000));
      const all = manager.recentEvents(undefined, 500, Infinity);
      const bytes = all.reduce((n, e) => n + e.text.length + (e.detail?.length ?? 0), 0);
      assert.ok(bytes <= MAX_EVENT_BYTES, `${bytes} bytes retained`);
      const snapshot = manager.recentEvents(undefined, 300, 1024 * 1024);
      assert.ok(snapshot.reduce((n, e) => n + (e.detail?.length ?? 0), 0) <= 1024 * 1024);
      assert.equal(snapshot.at(-1)?.text, '> big 99', 'the newest events are kept');
    } finally {
      manager.stopAll();
    }
  });

  it('never shows the configured secrets in events or errors', async () => {
    const fake = await fakeMsmp((req, ws) => rpcError(`denied for ${SECRET} / rcon-password-1`)(req, ws));
    const manager = new Manager({ pollIntervalMs: 30, msmpCallTimeoutMs: 200 });
    try {
      manager.add(server({ id: 's', msmpPort: fake.port, rcon: { enabled: false, port: 1, password: 'rcon-password-1' } }));
      const conn = manager.get('s');
      await waitFor(() => conn.summary.msmp.error !== null, 3000, 'a status error');
      manager.addEvent(conn, 'rcon', 'info', `> echo rcon-password-1`, `output ${SECRET}`);
      const shown = JSON.stringify([conn.summary, manager.recentEvents('s')]);
      assert.doesNotMatch(shown, new RegExp(SECRET));
      assert.doesNotMatch(shown, /rcon-password-1/);
      assert.match(shown, /denied for/);
    } finally {
      manager.stopAll();
      await fake.close();
    }
  });
});
