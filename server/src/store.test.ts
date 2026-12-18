import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ServerConfigInput } from '@mcconsole/shared';
import { HttpError } from './errors.js';
import { buildConfig, type StoredServer } from './store.js';

const SECRET = 'a'.repeat(40);
const OTHER_SECRET = 'b'.repeat(40);

const input = (overrides: Partial<ServerConfigInput> = {}): Partial<ServerConfigInput> => ({
  name: 'Survival',
  host: '100.64.0.12',
  msmpPort: 25585,
  msmpTls: true,
  msmpTlsInsecure: false,
  rconEnabled: true,
  rconPort: 25575,
  ...overrides,
});

const saved: StoredServer = buildConfig(input({ msmpSecret: SECRET, rconPassword: 'rcon-pw' }));
/** An edit that leaves both secret fields empty ("keep the saved ones"). */
const edit = (overrides: Partial<ServerConfigInput> = {}) => buildConfig(input({ msmpSecret: '', rconPassword: '', ...overrides }), saved);
const rejects = (fn: () => unknown, re: RegExp) =>
  assert.throws(fn, (err: unknown) => err instanceof HttpError && err.status === 400 && re.test(err.message));

describe('buildConfig: saved credentials stay bound to their destination', () => {
  it('keeps saved secrets while host, ports and TLS stay the same', () => {
    const cfg = edit({ name: 'Renamed' });
    assert.equal(cfg.msmp.secret, SECRET);
    assert.equal(cfg.rcon.password, 'rcon-pw');
    // Host names compare case-insensitively; stronger TLS is fine.
    assert.equal(edit({ host: '100.64.0.12' }).msmp.secret, SECRET);
    const plain = buildConfig(input({ msmpSecret: SECRET, rconPassword: 'x', msmpTls: false, host: 'MC.example' }));
    assert.equal(buildConfig(input({ msmpSecret: '', rconPassword: '', msmpTls: true, host: 'mc.example' }), plain).msmp.secret, SECRET);
  });

  it('asks for the MSMP secret again when the destination changes or TLS gets weaker', () => {
    rejects(() => edit({ host: '100.64.0.99' }), /MSMP secret again/);
    rejects(() => edit({ msmpPort: 25586 }), /MSMP secret again/);
    rejects(() => edit({ msmpTls: false }), /MSMP secret again/);
    rejects(() => edit({ msmpTlsInsecure: true }), /MSMP secret again/);
  });

  it('accepts a newly entered secret for a new destination', () => {
    const cfg = edit({ host: '100.64.0.99', msmpSecret: OTHER_SECRET, rconPassword: 'new-pw' });
    assert.equal(cfg.msmp.secret, OTHER_SECRET);
    assert.equal(cfg.rcon.password, 'new-pw');
  });

  it('asks for the RCON password again when its destination changes', () => {
    rejects(() => edit({ host: '100.64.0.99', msmpSecret: OTHER_SECRET }), /RCON password again/);
    rejects(() => edit({ rconPort: 25576 }), /RCON password again/);
  });

  it('forgets a disabled RCON password when the destination changes', () => {
    const off = edit({ host: '100.64.0.99', msmpSecret: OTHER_SECRET, rconEnabled: false });
    assert.equal(off.rcon.password, '');
    rejects(() => buildConfig(input({ host: '100.64.0.99', msmpSecret: '', rconPassword: '', rconEnabled: true }), off), /RCON password is required/);
    // Turning RCON off without moving keeps the password for later.
    assert.equal(edit({ rconEnabled: false }).rcon.password, 'rcon-pw');
  });
});
