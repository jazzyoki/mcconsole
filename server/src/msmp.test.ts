import assert from 'node:assert/strict';
import net from 'node:net';
import { after, describe, it } from 'node:test';
import { WebSocketServer } from 'ws';
import { MsmpClient, MsmpError, notificationParam, unwrap } from './msmp.js';
import { SECRET, STATUS, fakeMsmp, selfSignedCertificate, vanillaMsmp, waitFor, type RpcRequest } from './testing/fakes.js';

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

describe('MsmpClient: JSON-RPC replies', async () => {
  // Requests are collected; each test answers them by hand.
  const requests: RpcRequest[] = [];
  const fake = await fakeMsmp((req) => requests.push(req));
  after(() => fake.close());

  async function connected(callTimeoutMs = 2000) {
    requests.length = 0;
    const client = new MsmpClient({ host: '127.0.0.1', port: fake.port, secret: SECRET, tls: false, tlsInsecure: false, callTimeoutMs });
    await client.connect();
    return client;
  }
  const raw = (value: unknown) => fake.socket()!.send(JSON.stringify(value));
  const nextRequests = (n: number) => waitFor(() => requests.length >= n, 2000, `${n} requests`);
  const protocolError = (err: unknown) => err instanceof MsmpError && err.kind === 'protocol';

  it('matches concurrent replies sent in reverse order and in a batch', async () => {
    const client = await connected();
    const notes: string[] = [];
    client.on('notification', (name: string) => notes.push(name));
    const calls = [client.call('a'), client.call('b'), client.call('c')];
    await nextRequests(3);
    const [a, b, c] = requests;
    raw({ jsonrpc: '2.0', id: c!.id, result: 'C' });
    raw([
      { jsonrpc: '2.0', id: b!.id, result: 'B' },
      { jsonrpc: '2.0', method: 'minecraft:notification/server/saved' },
      { jsonrpc: '2.0', id: a!.id, result: 'A' },
    ]);
    assert.deepEqual(await Promise.all(calls), ['A', 'B', 'C']);
    assert.deepEqual(notes, ['server/saved']);
    client.close();
  });

  it('resolves an explicit null result', async () => {
    const client = await connected();
    const call = client.call('x');
    await nextRequests(1);
    raw({ jsonrpc: '2.0', id: requests[0]!.id, result: null });
    assert.equal(await call, null);
    client.close();
  });

  for (const [what, reply] of [
    ['neither result nor error', {}],
    ['both result and error', { result: 1, error: { code: 1, message: 'x' } }],
    ['an error without a code', { error: { message: 'x' } }],
    ['another JSON-RPC version', { jsonrpc: '1.0', result: 1 }],
  ] as const) {
    it(`rejects a reply with ${what}`, async () => {
      const client = await connected();
      const call = client.call('x');
      await nextRequests(1);
      raw({ jsonrpc: '2.0', id: requests[0]!.id, ...reply });
      await assert.rejects(call, protocolError);
      client.close();
    });
  }

  it('ignores unknown, duplicate and late replies, and requests from the server', async () => {
    const client = await connected(150);
    const late = client.call('slow');
    await nextRequests(1);
    await assert.rejects(late, (err: unknown) => err instanceof MsmpError && err.kind === 'timeout');
    raw({ jsonrpc: '2.0', id: requests[0]!.id, result: 'too late' });
    raw({ jsonrpc: '2.0', id: 9999, result: 'unknown' });

    const call = client.call('next', [], 2000);
    await nextRequests(2);
    const id = requests[1]!.id;
    raw({ jsonrpc: '2.0', id, method: 'client/do_something' }); // a request, not our reply
    raw({ jsonrpc: '2.0', id, result: 'first' });
    raw({ jsonrpc: '2.0', id, result: 'duplicate' });
    assert.equal(await call, 'first');
    client.close();
  });

  it('rejects every pending call once when the connection closes', async () => {
    const client = await connected();
    let settled = 0;
    const calls = [client.call('a'), client.call('b'), client.call('c')].map((p) =>
      p.then(
        () => assert.fail('resolved'),
        (err: unknown) => {
          settled++;
          return err;
        },
      ),
    );
    await nextRequests(3);
    fake.socket()!.terminate();
    const errors = await Promise.all(calls);
    assert.equal(settled, 3);
    for (const err of errors) assert.ok(err instanceof MsmpError && err.kind === 'closed');
  });

  it('reports unreadable messages and cleans up error text from the server', async () => {
    const client = await connected();
    const problems: unknown[] = [];
    client.on('protocol_error', (err: unknown) => problems.push(err));
    raw('not json'.repeat(1)); // sent as a JSON string: a message that isn't an object
    fake.socket()!.send('{ not json');
    await waitFor(() => problems.length === 2, 2000, 'protocol errors');

    const call = client.call('x');
    await nextRequests(1);
    raw({ jsonrpc: '2.0', id: requests[0]!.id, error: { code: -32603, message: `bad\u0000\u001b[31m thing ${'x'.repeat(1000)}` } });
    await assert.rejects(call, (err: unknown) => {
      assert.ok(err instanceof MsmpError && err.kind === 'rpc');
      assert.doesNotMatch(err.message, /[\u0000-\u001f]/);
      assert.ok(err.message.length <= 310, `${err.message.length} characters`);
      return true;
    });
    client.close();
  });
});

describe('MsmpClient: TLS certificates', async () => {
  const certA = selfSignedCertificate();
  const certB = selfSignedCertificate();
  const skip = certA && certB ? false : 'openssl is not available';
  const fake = certA ? await fakeMsmp(vanillaMsmp, SECRET, certA) : null;
  after(() => fake?.close());

  const client = (opts: Partial<ConstructorParameters<typeof MsmpClient>[0]>) =>
    new MsmpClient({ host: '127.0.0.1', port: fake!.port, secret: SECRET, tls: true, tlsInsecure: false, ...opts });
  const tlsError = (fingerprint: string) => (err: unknown) =>
    err instanceof MsmpError && err.kind === 'tls' && err.certificate?.fingerprint === fingerprint;

  it('refuses an unchecked self-signed certificate before sending the secret, and reports its fingerprint', { skip }, async () => {
    const before = fake!.requests();
    await assert.rejects(client({}).connect(), tlsError(certA!.fingerprint));
    assert.equal(fake!.requests(), before, 'the request with the secret was sent anyway');
  });

  it('connects when the certificate matches the pinned fingerprint', { skip }, async () => {
    const c = client({ tlsFingerprint: certA!.fingerprint });
    await c.connect();
    assert.deepEqual(unwrap(await c.call('minecraft:server/status'), 'status'), STATUS);
    c.close();
  });

  it('refuses a different certificate than the pinned one, before sending the secret', { skip }, async () => {
    const before = fake!.requests();
    await assert.rejects(client({ tlsFingerprint: certB!.fingerprint }).connect(), tlsError(certA!.fingerprint));
    assert.equal(fake!.requests(), before);
  });

  it('accepts any certificate only when told to', { skip }, async () => {
    const c = client({ tlsInsecure: true });
    await c.connect();
    c.close();
  });

  it('times out when the TLS handshake never completes', async () => {
    const silent = net.createServer(() => undefined);
    await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
    try {
      const c = new MsmpClient({ host: '127.0.0.1', port: (silent.address() as net.AddressInfo).port, secret: SECRET, tls: true, tlsInsecure: true, connectTimeoutMs: 200 });
      await assert.rejects(c.connect(), (err: unknown) => err instanceof MsmpError && err.kind === 'timeout');
    } finally {
      silent.close();
    }
  });
});
