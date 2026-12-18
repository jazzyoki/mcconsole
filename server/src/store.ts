// Persists server connection configs (including secrets) to DATA_DIR/servers.json.
// The file is written with mode 0600 and secrets never leave the backend.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ServerConfigInput, ServerConfigView } from '@mcconsole/shared';
import { errorMessage, HttpError } from './errors.js';
import { bool, text, validHost } from './validate.js';

export { validHost };

export interface StoredServer {
  id: string;
  name: string;
  host: string;
  /** fingerprint: the pinned certificate (SHA-256, "AB:CD:…"); missing in configs saved before pinning existed. */
  msmp: { port: number; secret: string; tls: boolean; tlsInsecure: boolean; fingerprint?: string | null };
  rcon: { enabled: boolean; port: number; password: string };
  createdAt: string;
}

const SECRET_RE = /^[A-Za-z0-9]{40}$/;

export function toView(s: StoredServer): ServerConfigView {
  return {
    id: s.id,
    name: s.name,
    host: s.host,
    msmpPort: s.msmp.port,
    msmpTls: s.msmp.tls,
    msmpTlsInsecure: s.msmp.tlsInsecure,
    msmpTlsFingerprint: s.msmp.fingerprint ?? null,
    hasMsmpSecret: s.msmp.secret.length > 0,
    rconEnabled: s.rcon.enabled,
    rconPort: s.rcon.port,
    hasRconPassword: s.rcon.password.length > 0,
  };
}

function port(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 65535) {
    throw new HttpError(400, `${field} must be a port number (1-65535)`);
  }
  return value;
}

/** A certificate fingerprint as Node reports it ("AB:CD:…", 32 bytes), from any common spelling; null if empty. */
export function normalizeFingerprint(value: string): string | null {
  const hex = value.replace(/^sha-?256\s*(fingerprint)?\s*[:=]?\s*/i, '').replace(/[\s:]/g, '').toUpperCase();
  if (!hex) return null;
  if (!/^[0-9A-F]{64}$/.test(hex)) throw new HttpError(400, 'The certificate fingerprint must be a SHA-256 fingerprint (64 hex digits)');
  return hex.match(/../g)!.join(':');
}

/** Whom the MSMP connection trusts: nobody checks (plain), anything (insecure), one certificate, or the system CAs. */
function trust(m: { tls: boolean; tlsInsecure: boolean; fingerprint?: string | null }): string {
  if (!m.tls) return 'plain';
  if (m.fingerprint) return `pin:${m.fingerprint}`;
  return m.tlsInsecure ? 'insecure' : 'verify';
}

/** True if a saved secret may go out under the new trust setting: the same one, or a stricter one. */
function trustKept(before: string, after: string): boolean {
  return before === after || before === 'plain' || (before === 'insecure' && after !== 'plain');
}

/**
 * Validates input and merges it over an existing config. An empty secret field keeps the saved secret, but only
 * while it would still go to the same place: same host and port, and (for MSMP) the same or a stricter TLS check:
 * moving from checked certificates to a pinned one, or from one pinned certificate to another, needs the secret.
 * Otherwise the saved secret is not reused, so an edit can't redirect credentials the UI never shows.
 */
export function buildConfig(input: Partial<ServerConfigInput>, existing?: StoredServer): StoredServer {
  // Every field is checked for its JSON type: input comes from the request body, not from TypeScript.
  const raw = input as Record<string, unknown>;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > 64) throw new HttpError(400, 'Name is required (max 64 characters)');
  let host = typeof raw.host === 'string' ? raw.host.trim() : '';
  if (!host || !validHost(host)) throw new HttpError(400, 'Host must be an IP address or host name, without ws:// or a path');
  if (host.startsWith('[')) host = host.slice(1, -1); // IPv6 is stored without brackets
  const msmpPort = port(raw.msmpPort, 'MSMP port');
  const tls = bool(raw.msmpTls, 'MSMP TLS', true);
  const fingerprint = tls ? normalizeFingerprint(text(raw.msmpTlsFingerprint, 'The certificate fingerprint', 200)) : null;
  // A pinned certificate is a check of its own: "accept any certificate" doesn't apply then.
  const tlsInsecure = bool(raw.msmpTlsInsecure, '"Skip certificate check"', false) && tls && !fingerprint;
  const rconEnabled = bool(raw.rconEnabled, 'RCON enabled', false);
  const rconPort = port(raw.rconPort ?? 25575, 'RCON port');
  const secretInput = text(raw.msmpSecret, 'The MSMP secret', 256);
  const passwordInput = text(raw.rconPassword, 'The RCON password', 1024);

  const sameHost = !!existing && existing.host.toLowerCase() === host.toLowerCase();
  const msmpBound = sameHost && existing.msmp.port === msmpPort && trustKept(trust(existing.msmp), trust({ tls, tlsInsecure, fingerprint }));
  const rconBound = sameHost && existing.rcon.port === rconPort;

  let secret = secretInput.trim();
  if (!secret && existing?.msmp.secret) {
    if (!msmpBound) {
      throw new HttpError(400, 'Enter the MSMP secret again: the saved one is only reused while host, port and TLS settings stay the same');
    }
    secret = existing.msmp.secret;
  }
  if (!secret) throw new HttpError(400, 'The MSMP secret is required');
  if (!SECRET_RE.test(secret)) throw new HttpError(400, 'The MSMP secret must be exactly 40 letters and digits (management-server-secret)');

  let password = passwordInput;
  if (!password && existing?.rcon.password) {
    if (rconBound) password = existing.rcon.password;
    else if (rconEnabled) {
      throw new HttpError(400, 'Enter the RCON password again: the saved one is only reused while host and RCON port stay the same');
    }
    // RCON is off and its destination changed: forget the old password.
  }
  if (rconEnabled && !password) throw new HttpError(400, 'The RCON password is required when RCON is on');

  return {
    id: existing?.id ?? randomUUID(),
    name,
    host,
    msmp: { port: msmpPort, secret, tls, tlsInsecure, fingerprint },
    rcon: { enabled: rconEnabled, port: rconPort, password },
    createdAt: existing?.createdAt ?? new Date().toISOString(),
  };
}

export class ServerStore {
  private servers: StoredServer[] = [];
  private readonly file: string;

  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.file = path.join(dataDir, 'servers.json');
    if (existsSync(this.file)) {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as { servers?: StoredServer[] };
      this.servers = parsed.servers ?? [];
    }
  }

  list(): StoredServer[] {
    return [...this.servers];
  }

  get(id: string): StoredServer {
    const s = this.servers.find((x) => x.id === id);
    if (!s) throw new HttpError(404, 'Server not found');
    return s;
  }

  add(server: StoredServer): void {
    this.commit([...this.servers, server]);
  }

  replace(server: StoredServer): void {
    const i = this.servers.findIndex((x) => x.id === server.id);
    if (i < 0) throw new HttpError(404, 'Server not found');
    this.commit(this.servers.map((x, j) => (j === i ? server : x)));
  }

  remove(id: string): void {
    this.get(id);
    this.commit(this.servers.filter((x) => x.id !== id));
  }

  /** Writes the new list, then makes it current. If writing fails, nothing changes (on disk or in memory). */
  private commit(next: StoredServer[]): void {
    const tmp = `${this.file}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify({ servers: next }, null, 2), { mode: 0o600 });
      renameSync(tmp, this.file);
    } catch (err) {
      try {
        rmSync(tmp, { force: true });
      } catch {
        // best effort
      }
      throw new HttpError(500, `Could not save the server list: ${errorMessage(err)}`);
    }
    this.servers = next;
  }
}
