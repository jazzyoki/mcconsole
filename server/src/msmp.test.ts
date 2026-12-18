import assert from 'node:assert/strict';
import type net from 'node:net';
import { after, describe, it } from 'node:test';
import { WebSocketServer } from 'ws';
import { MsmpClient, MsmpError, notificationParam, unwrap } from './msmp.js';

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
