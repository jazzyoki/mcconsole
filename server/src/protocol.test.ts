import assert from 'node:assert/strict';
import net from 'node:net';
import { after, describe, it } from 'node:test';
import { WebSocketServer } from 'ws';
import { MsmpClient, MsmpError, notificationParam, unwrap } from './msmp.js';
import { RconClient, RconError, decodePackets, encodePacket, stripFormatting } from './rcon.js';

describe('RCON codec', () => {
  it('round-trips packets and keeps partial data', () => {
    const a = encodePacket(7, 2, 'list');
    const b = encodePacket(8, 0, 'hällo');
    const joined = Buffer.concat([a, b.subarray(0, 5)]);
    const { packets, rest } = decodePackets(joined);
    assert.deepEqual(packets, [{ id: 7, type: 2, body: 'list' }]);
    assert.equal(rest.length, 5);
    const second = decodePackets(Buffer.concat([rest, b.subarray(5)]));
    assert.deepEqual(second.packets, [{ id: 8, type: 0, body: 'hällo' }]);
  });

  it('strips formatting codes', () => {
    assert.equal(stripFormatting('§aGreen §lbold§r text'), 'Green bold text');
  });
});

/** A fake Minecraft RCON server: password "pw", replies in 2 chunks for "big". */
function fakeRconServer(): Promise<{ port: number; close: () => void }> {
  return new Promise((resolve) => {
    const server = net.createServer((sock) => {
      let buf = Buffer.alloc(0);
      let authed = false;
      sock.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const { packets, rest } = decodePackets(buf);
        buf = rest;
        for (const p of packets) {
          if (p.type === 3) {
            authed = p.body === 'pw';
            sock.write(encodePacket(authed ? p.id : -1, 2, ''));
          } else if (p.type === 2 && authed) {
            if (p.body === 'big') {
              sock.write(encodePacket(p.id, 0, 'part one, '));
              sock.write(encodePacket(p.id, 0, 'part two'));
            } else {
              sock.write(encodePacket(p.id, 0, `§eran: ${p.body}`));
            }
          } else {
            sock.write(encodePacket(p.id, 0, `Unknown request ${p.type.toString(16)}`));
          }
        }
      });
    });
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port;
      resolve({ port, close: () => server.close() });
    });
  });
}

describe('RconClient', async () => {
  const srv = await fakeRconServer();
  after(() => srv.close());

  it('authenticates and runs commands, including multi-packet output', async () => {
    const client = new RconClient({ host: '127.0.0.1', port: srv.port, password: 'pw' });
    await client.connect();
    assert.equal(await client.command('/say hi'), 'ran: say hi');
    assert.equal(await client.command('big'), 'part one, part two');
    const [a, b] = await Promise.all([client.command('one'), client.command('two')]);
    assert.equal(a, 'ran: one');
    assert.equal(b, 'ran: two');
    client.close();
  });

  it('rejects a wrong password', async () => {
    const client = new RconClient({ host: '127.0.0.1', port: srv.port, password: 'nope' });
    await assert.rejects(client.connect(), (err: unknown) => err instanceof RconError && err.kind === 'auth');
  });
});

/** A TCP server that authenticates (or not) but never answers commands. Counts open sockets. */
function silentRconServer(answerAuth: boolean): Promise<{ port: number; open: () => number; close: () => void }> {
  return new Promise((resolve) => {
    let open = 0;
    const server = net.createServer((sock) => {
      open++;
      sock.on('close', () => open--);
      sock.on('error', () => undefined);
      let buf = Buffer.alloc(0);
      sock.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const { packets, rest } = decodePackets(buf);
        buf = rest;
        for (const p of packets) if (p.type === 3 && answerAuth) sock.write(encodePacket(p.id, 2, ''));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: (server.address() as net.AddressInfo).port, open: () => open, close: () => server.close() });
    });
  });
}

const settle = async (check: () => boolean) => {
  for (let i = 0; i < 100 && !check(); i++) await new Promise((r) => setTimeout(r, 20));
};

describe('RconClient timeouts', () => {
  it('closes the socket when the server never answers authentication', async () => {
    const srv = await silentRconServer(false);
    try {
      const client = new RconClient({ host: '127.0.0.1', port: srv.port, password: 'pw', timeoutMs: 200 });
      await assert.rejects(client.connect(), (err: unknown) => err instanceof RconError && err.kind === 'timeout');
      await settle(() => srv.open() === 0);
      assert.equal(srv.open(), 0, 'socket left open after the auth timeout');
    } finally {
      srv.close();
    }
  });

  it('drops the connection when a command gets no answer', async () => {
    const srv = await silentRconServer(true);
    try {
      const client = new RconClient({ host: '127.0.0.1', port: srv.port, password: 'pw', timeoutMs: 200 });
      await client.connect();
      const closed = new Promise<void>((r) => client.once('close', () => r()));
      await assert.rejects(client.command('list'), (err: unknown) => err instanceof RconError && err.kind === 'timeout' && /may/.test(err.message));
      assert.equal(client.connected, false, 'still reported as connected after a timeout');
      await closed;
      await settle(() => srv.open() === 0);
      assert.equal(srv.open(), 0);
    } finally {
      srv.close();
    }
  });
});

describe('MsmpClient', async () => {
  const secret = 'a'.repeat(40);
  const wss = new WebSocketServer({
    port: 0,
    verifyClient: (info, cb) => cb(info.req.headers.authorization === `Bearer ${secret}`, 401, 'Unauthorized'),
  });
  await new Promise((r) => wss.once('listening', r));
  const port = (wss.address() as net.AddressInfo).port;
  wss.on('connection', (ws) => {
    ws.on('message', (data) => {
      const req = JSON.parse(data.toString()) as { id: number; method: string; params?: unknown[] };
      if (req.method === 'minecraft:server/status') {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { started: true, players: [{ name: 'Steve' }], version: { name: '1.21.10', protocol: 773 } } }));
        ws.send(JSON.stringify({ jsonrpc: '2.0', method: 'minecraft:notification/players/joined', params: [{ name: 'Alex' }] }));
      } else if (req.method === 'minecraft:server/save') {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: req.params?.[0] === true }));
      } else {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'Method not found', data: `Method not found: ${req.method}` } }));
      }
    });
  });
  after(() => wss.close());

  it('calls methods and receives notifications', async () => {
    const client = new MsmpClient({ host: '127.0.0.1', port, secret, tls: false, tlsInsecure: false });
    await client.connect();
    const joined = new Promise<unknown>((resolve) => client.once('notification', (name, params) => resolve([name, params])));
    const status = unwrap<{ started: boolean; players: { name: string }[] }>(await client.call('minecraft:server/status'), 'status');
    assert.equal(status.started, true);
    assert.equal(status.players[0]?.name, 'Steve');
    const [name, params] = (await joined) as [string, unknown];
    assert.equal(name, 'players/joined');
    assert.deepEqual(notificationParam(params, 'player'), { name: 'Alex' });
    assert.equal(await client.call('minecraft:server/save', [true]), true);
    await assert.rejects(client.call('minecraft:foo'), (err: unknown) => err instanceof MsmpError && err.kind === 'rpc' && err.code === -32601);
    client.close();
  });

  it('reports a wrong secret as an auth error', async () => {
    const client = new MsmpClient({ host: '127.0.0.1', port, secret: 'b'.repeat(40), tls: false, tlsInsecure: false });
    await assert.rejects(client.connect(), (err: unknown) => err instanceof MsmpError && err.kind === 'auth');
  });
});

describe('unwrap', () => {
  it('handles wrapped and bare results', () => {
    assert.equal(unwrap({ max: 20 }, 'max'), 20);
    assert.equal(unwrap(20, 'max'), 20);
    assert.deepEqual(unwrap([1], 'players'), [1]);
  });
});
