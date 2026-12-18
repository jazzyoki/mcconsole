import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { readVersion } from './version.js';

describe('readVersion', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'mcc-version-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const file = (name: string, content: string) => {
    const p = path.join(dir, name);
    writeFileSync(p, content);
    return p;
  };

  it("reads the repository's version.txt", () => {
    assert.match(readVersion() ?? '', /^\d+\.\d+\.\d+/);
  });

  it('trims the line break and whitespace', () => {
    assert.equal(readVersion(file('a.txt', ' 1.2.3\r\n')), '1.2.3');
    assert.equal(readVersion(file('b.txt', '2.0.0-rc.1+build.5\n')), '2.0.0-rc.1+build.5');
  });

  it('ignores a file that holds something else', () => {
    assert.equal(readVersion(file('c.txt', 'v1.2.3')), null);
    assert.equal(readVersion(file('d.txt', '<script>alert(1)</script>')), null);
    assert.equal(readVersion(file('e.txt', '1.2.3\n4.5.6')), null);
    assert.equal(readVersion(file('f.txt', '')), null);
  });

  it('returns null when the file is missing', () => {
    assert.equal(readVersion(path.join(dir, 'missing.txt')), null);
  });
});
