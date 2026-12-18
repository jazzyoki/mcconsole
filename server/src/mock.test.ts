import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_RCON_PASSWORD, DEFAULT_SECRET, optionsFromEnv, startMock, startupLines } from '../scripts/mock-server.js';
import { MsmpClient, unwrap } from './msmp.js';
import { RconClient } from './rcon.js';

describe('Development mock', () => {
  it('listens on loopback unless MOCK_HOST says otherwise', () => {
    assert.equal(optionsFromEnv({}).host, '127.0.0.1');
    assert.equal(optionsFromEnv({ MOCK_HOST: '100.64.0.5' }).host, '100.64.0.5');
  });

  it('binds both listeners to that address and works with the real clients', async () => {
    const opts = { host: '127.0.0.1', msmpPort: 0, rconPort: 0, secret: 'custom'.repeat(5) + '0123456789', rconPassword: 'custom-rcon' };
    const mock = await startMock(opts);
    try {
      assert.equal(mock.msmp.address, '127.0.0.1');
      assert.equal(mock.rcon.address, '127.0.0.1');

      const msmp = new MsmpClient({ host: '127.0.0.1', port: mock.msmp.port, secret: opts.secret, tls: false, tlsInsecure: false });
      await msmp.connect();
      const status = unwrap(await msmp.call('minecraft:server/status'), 'status') as { started: boolean };
      assert.equal(status.started, true);
      msmp.close();

      const rcon = new RconClient({ host: '127.0.0.1', port: mock.rcon.port, password: opts.rconPassword });
      await rcon.connect();
      assert.match(await rcon.command('list'), /players online/);
      assert.equal(await rcon.command('say hello'), ''); // no output, like vanilla
      rcon.close();
    } finally {
      await mock.close();
    }
  });

  it('prints addresses, but never credentials set through the environment', () => {
    const custom = optionsFromEnv({ MOCK_SECRET: 'not-for-the-log-0123456789abcdefghijklmn', MOCK_RCON_PASSWORD: 'rcon-not-for-the-log' });
    const text = startupLines(custom, 25585, 25575).join('\n');
    assert.doesNotMatch(text, /not-for-the-log/);
    assert.match(text, /ws:\/\/127\.0\.0\.1:25585 .*set by MOCK_SECRET/);
    assert.match(text, /127\.0\.0\.1:25575 .*set by MOCK_RCON_PASSWORD/);

    // The documented defaults are shown so they can be copied into the dialog.
    const defaults = startupLines(optionsFromEnv({}), 25585, 25575).join('\n');
    assert.ok(defaults.includes(DEFAULT_SECRET) && defaults.includes(DEFAULT_RCON_PASSWORD));
    assert.doesNotMatch(defaults, /other machines/);
    assert.match(startupLines(optionsFromEnv({ MOCK_HOST: '0.0.0.0' }), 1, 2).join('\n'), /other machines/);
  });
});
