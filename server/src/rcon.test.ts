import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { MAX_OUTPUT_BYTES, RconClient, RconError, decodePackets, encodePacket, stripFormatting } from './rcon.js';
import { fakeRcon, rconFrame, vanillaRcon, waitFor, type RconHandler } from './testing/fakes.js';

const lengthOnly = (n: number) => {
  const b = Buffer.alloc(4);
  b.writeInt32LE(n, 0);
  return b;
};

describe('RCON codec', () => {
  it('decodes frames split at any byte and coalesced', () => {
    const all = Buffer.concat([rconFrame(7, 2, 'list'), rconFrame(8, 0, 'hällo'), rconFrame(9, 0, '')]);
    for (let cut = 0; cut <= all.length; cut++) {
      const first = decodePackets(all.subarray(0, cut));
      const second = decodePackets(Buffer.concat([first.rest, all.subarray(cut)]));
      assert.deepEqual(
        [...first.packets, ...second.packets],
        [
          { id: 7, type: 2, body: 'list' },
          { id: 8, type: 0, body: 'hällo' },
          { id: 9, type: 0, body: '' },
        ],
        `split at ${cut}`,
      );
      assert.equal(second.rest.length, 0);
    }
  });

  it('rejects impossible lengths and missing end bytes', () => {
    for (const bad of [lengthOnly(5), lengthOnly(-1), lengthOnly(2 ** 30), rconFrame(1, 0, 'x', [0x41, 0x42]), rconFrame(1, 0, 'x', [0, 1])]) {
      assert.throws(() => decodePackets(bad), RconError);
    }
  });

  it('encodes what an independent reader expects', () => {
    assert.deepEqual(encodePacket(5, 2, 'say hi'), rconFrame(5, 2, 'say hi'));
  });

  it('strips formatting codes', () => {
    assert.equal(stripFormatting('§aGreen §lbold§r text'), 'Green bold text');
  });
});

describe('RconClient', async () => {
  const srv = await fakeRcon(
    vanillaRcon({
      run: (f, send) => {
        if (f.body === 'big') {
          send(rconFrame(f.id, 0, 'part one, '));
          send(rconFrame(f.id, 0, 'part two'));
        } else if (f.body === 'quiet') {
          send(rconFrame(f.id, 0, ''));
        } else {
          send(rconFrame(f.id, 0, `§eran: ${f.body}`));
        }
      },
    }),
    // Reads like Minecraft: a command and an end marker sent together would end the connection.
    { vanillaReadMs: 20 },
  );
  after(() => srv.close());

  it('authenticates and runs commands, including multi-packet and empty output', async () => {
    const client = new RconClient({ host: '127.0.0.1', port: srv.port, password: 'pw' });
    await client.connect();
    assert.equal(await client.command('/say hi'), 'ran: say hi');
    assert.equal(await client.command('big'), 'part one, part two');
    assert.equal(await client.command('quiet'), '');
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

describe('RconClient failures', () => {
  /** Connects a client (timeout 300 ms) to a fake whose command handling is `run`; ignores the end marker if `swallowEnd`. */
  async function setup(run: RconHandler, swallowEnd = false) {
    const vanilla = vanillaRcon({ run });
    const srv = await fakeRcon((f, send, socket) => {
      if (f.type === 0 && swallowEnd) return;
      vanilla(f, send, socket);
    });
    const client = new RconClient({ host: '127.0.0.1', port: srv.port, password: 'pw', timeoutMs: 300 });
    await client.connect();
    return { srv, client };
  }
  const kind = (k: RconError['kind'], re?: RegExp) => (err: unknown) => err instanceof RconError && err.kind === k && (!re || re.test(err.message));

  it('closes the socket when the server never answers authentication', async () => {
    const srv = await fakeRcon(() => undefined);
    try {
      const client = new RconClient({ host: '127.0.0.1', port: srv.port, password: 'pw', timeoutMs: 200 });
      await assert.rejects(client.connect(), kind('timeout'));
      await waitFor(() => srv.open() === 0, 2000, 'socket to close');
    } finally {
      await srv.close();
    }
  });

  it('drops the connection on a command timeout and fails the queued commands', async () => {
    const { srv, client } = await setup(() => undefined, true);
    try {
      const closed = new Promise<void>((r) => client.once('close', () => r()));
      const [first, second] = await Promise.allSettled([client.command('list'), client.command('seed')]);
      assert.ok(first.status === 'rejected' && kind('timeout', /may or may not have run/)(first.reason));
      assert.ok(second.status === 'rejected' && kind('closed')(second.reason));
      assert.equal(client.connected, false);
      await closed;
      await waitFor(() => srv.open() === 0, 2000, 'socket to close');
    } finally {
      await srv.close();
    }
  });

  it('fails a command when the server closes the connection mid-command', async () => {
    const { srv, client } = await setup((_f, _send, socket) => socket.destroy());
    try {
      await assert.rejects(client.command('stop'), kind('closed', /may or may not have run/));
      assert.equal(client.connected, false);
    } finally {
      await srv.close();
    }
  });

  it('does not take an end marker reply that comes before the response', async () => {
    // The end marker's id is the command's id + 1; this server answers it although it was never sent.
    const { srv, client } = await setup((f, send) => send(rconFrame(f.id + 1, 0, 'Unknown request 0')));
    try {
      await assert.rejects(client.command('list'), kind('network', /may or may not have run/));
      assert.equal(client.connected, false);
      await waitFor(() => srv.open() === 0, 2000, 'socket to close');
    } finally {
      await srv.close();
    }
  });

  it('drops the connection on a corrupt frame', async () => {
    const { srv, client } = await setup((f, send) => send(rconFrame(f.id, 0, 'output', [0x41, 0x41])));
    try {
      await assert.rejects(client.command('list'), kind('network', /Malformed/));
      await waitFor(() => srv.open() === 0, 2000, 'socket to close');
    } finally {
      await srv.close();
    }
  });

  it('rejects a response of the wrong type', async () => {
    const { srv, client } = await setup((f, send) => send(rconFrame(f.id, 2, 'output')));
    try {
      await assert.rejects(client.command('list'), kind('network'));
      assert.equal(client.connected, false);
    } finally {
      await srv.close();
    }
  });

  it('keeps at most MAX_OUTPUT_BYTES of output and says so', async () => {
    const chunk = 'x'.repeat(4096);
    const { srv, client } = await setup((f, send) => {
      for (let i = 0; i < 100; i++) send(rconFrame(f.id, 0, chunk));
    });
    try {
      const output = await client.command('dump');
      assert.ok(output.length <= MAX_OUTPUT_BYTES + 100, `${output.length} characters kept`);
      assert.match(output, /truncated/);
      // The connection is still usable: the rest of the reply was read and discarded.
      assert.equal(client.connected, true);
    } finally {
      client.close();
      await srv.close();
    }
  });
});
