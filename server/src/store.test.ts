import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { ServerConfigInput } from '@mcconsole/shared';
import { HttpError } from './errors.js';
import { ServerStore, buildConfig, normalizeFingerprint, validHost, type StoredServer } from './store.js';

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

describe('buildConfig: input types', () => {
  const valid = input({ msmpSecret: SECRET, rconPassword: 'pw' });
  const bad = (overrides: Record<string, unknown>, re: RegExp) =>
    rejects(() => buildConfig({ ...valid, ...overrides } as Partial<ServerConfigInput>), re);

  it('rejects strings where true/false is expected, instead of reading them as true', () => {
    bad({ msmpTlsInsecure: 'false' }, /true or false/);
    bad({ msmpTls: 'yes' }, /true or false/);
    bad({ rconEnabled: 'false' }, /true or false/);
  });

  it('rejects other wrong types with 400', () => {
    bad({ msmpSecret: 1234 }, /text/);
    bad({ rconPassword: ['x'] }, /text/);
    bad({ name: 42 }, /Name/);
    bad({ host: null }, /Host/);
    bad({ msmpPort: '25585' }, /port/);
    bad({ rconPort: 25575.5 }, /port/);
  });

  it('checks host names and addresses properly', () => {
    for (const ok of ['mc.example.com', 'mcserv', 'MC-1.example', '100.64.0.12', '::1', '[fd7a:115c::1]']) assert.ok(validHost(ok), ok);
    for (const no of ['999.1.1.1', '1.2.3', '1.2.3.4.5', 'exa_mple.com', '-bad.com', 'bad-.com', 'a..b', `${'a'.repeat(64)}.com`, 'ws://mc', 'mc/path', '[mc.example]']) {
      assert.ok(!validHost(no), no);
    }
    assert.equal(buildConfig({ ...valid, host: '[fd7a:115c::1]' }).host, 'fd7a:115c::1', 'brackets are dropped');
  });
});

describe('ServerStore: failed saves', () => {
  const setup = () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'mcc-store-'));
    const store = new ServerStore(dir);
    const first = buildConfig(input({ name: 'First', msmpSecret: SECRET, rconPassword: 'pw' }));
    store.add(first);
    return { dir, store, first, file: path.join(dir, 'servers.json') };
  };

  it('keeps the previous list when the temporary file cannot be written', () => {
    const { dir, store, first, file } = setup();
    try {
      mkdirSync(`${file}.tmp`); // writing the temporary file now fails
      const second = buildConfig(input({ name: 'Second', msmpSecret: SECRET, rconPassword: 'pw' }));
      assert.throws(() => store.add(second), (err: unknown) => err instanceof HttpError && err.status === 500);
      assert.throws(() => store.remove(first.id), HttpError);
      assert.deepEqual(store.list().map((s) => s.name), ['First']);
      assert.deepEqual(new ServerStore(dir).list().map((s) => s.name), ['First']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the previous list and cleans up when the rename fails', () => {
    const { dir, store, first, file } = setup();
    try {
      rmSync(file);
      mkdirSync(file); // renaming onto a directory fails
      writeFileSync(path.join(file, 'keep'), '');
      assert.throws(() => store.remove(first.id), (err: unknown) => err instanceof HttpError && err.status === 500);
      assert.equal(store.get(first.id).name, 'First', 'the failed delete must not change the list');
      assert.ok(!existsSync(`${file}.tmp`), 'temporary file left behind');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('buildConfig: pinned certificates', () => {
  const FP = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0').toUpperCase()).join(':');
  const OTHER = FP.replace(/^00/, 'FF');
  const pinned = buildConfig(input({ msmpSecret: SECRET, rconPassword: 'pw', msmpTlsFingerprint: FP }));
  const editPinned = (overrides: Partial<ServerConfigInput>) => buildConfig(input({ msmpSecret: '', rconPassword: '', msmpTlsFingerprint: FP, ...overrides }), pinned);

  it('accepts common spellings of a SHA-256 fingerprint', () => {
    const plain = FP.replace(/:/g, '');
    assert.equal(normalizeFingerprint(plain.toLowerCase()), FP);
    assert.equal(normalizeFingerprint(`SHA256 Fingerprint=${FP}`), FP);
    assert.equal(normalizeFingerprint('  '), null);
    assert.throws(() => normalizeFingerprint('AB:CD'), HttpError);
    assert.equal(pinned.msmp.fingerprint, FP);
  });

  it('a pin turns "accept any certificate" off', () => {
    assert.equal(buildConfig(input({ msmpSecret: SECRET, rconPassword: 'pw', msmpTlsFingerprint: FP, msmpTlsInsecure: true })).msmp.tlsInsecure, false);
  });

  it('keeps the saved secret only for the same pin or a stricter setting', () => {
    assert.equal(editPinned({}).msmp.secret, SECRET);
    rejects(() => editPinned({ msmpTlsFingerprint: OTHER }), /MSMP secret again/);
    rejects(() => editPinned({ msmpTlsFingerprint: '', msmpTlsInsecure: true }), /MSMP secret again/);
    rejects(() => editPinned({ msmpTlsFingerprint: '' }), /MSMP secret again/); // pinned -> system CAs: re-enter too
    // From checked-by-CAs to a pin is a different trust, from "accept any" to a pin is stricter.
    rejects(() => edit({ msmpTlsFingerprint: FP }), /MSMP secret again/);
    const insecure = buildConfig(input({ msmpSecret: SECRET, rconPassword: 'pw', msmpTlsInsecure: true }));
    assert.equal(buildConfig(input({ msmpSecret: '', rconPassword: '', msmpTlsFingerprint: FP }), insecure).msmp.secret, SECRET);
  });
});
