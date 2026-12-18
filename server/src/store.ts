// Persists server connection configs (including secrets) to DATA_DIR/servers.json.
// The file is written with mode 0600 and secrets never leave the backend.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { ServerConfigInput, ServerConfigView } from '@mcconsole/shared';
import { HttpError } from './errors.js';

export interface StoredServer {
  id: string;
  name: string;
  host: string;
  msmp: { port: number; secret: string; tls: boolean; tlsInsecure: boolean };
  rcon: { enabled: boolean; port: number; password: string };
  createdAt: string;
}

const HOST_RE = /^[A-Za-z0-9.\-:[\]]+$/;
const SECRET_RE = /^[A-Za-z0-9]{40}$/;

export function toView(s: StoredServer): ServerConfigView {
  return {
    id: s.id,
    name: s.name,
    host: s.host,
    msmpPort: s.msmp.port,
    msmpTls: s.msmp.tls,
    msmpTlsInsecure: s.msmp.tlsInsecure,
    hasMsmpSecret: s.msmp.secret.length > 0,
    rconEnabled: s.rcon.enabled,
    rconPort: s.rcon.port,
    hasRconPassword: s.rcon.password.length > 0,
  };
}

function port(value: unknown, field: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new HttpError(400, `${field} must be a port number (1-65535)`);
  return n;
}

/** True if the new TLS settings protect the connection less than the old ones. */
function weakerTls(before: StoredServer['msmp'], tls: boolean, tlsInsecure: boolean): boolean {
  if (before.tls && !tls) return true;
  return before.tls && tls && !before.tlsInsecure && tlsInsecure;
}

/**
 * Validates input and merges it over an existing config. An empty secret field keeps the saved secret, but only
 * while it would still go to the same place: same host and port, and (for MSMP) TLS no weaker than before.
 * Otherwise the saved secret is not reused, so an edit can't redirect credentials the UI never shows.
 */
export function buildConfig(input: Partial<ServerConfigInput>, existing?: StoredServer): StoredServer {
  const name = String(input.name ?? '').trim();
  if (!name || name.length > 64) throw new HttpError(400, 'Name is required (max 64 characters)');
  const host = String(input.host ?? '').trim();
  if (!host || !HOST_RE.test(host)) throw new HttpError(400, 'Host must be an IP address or host name, without ws:// or a path');
  const msmpPort = port(input.msmpPort, 'MSMP port');
  const tls = input.msmpTls ?? true;
  const tlsInsecure = input.msmpTlsInsecure ?? false;
  const rconEnabled = Boolean(input.rconEnabled);
  const rconPort = port(input.rconPort ?? 25575, 'RCON port');

  const sameHost = !!existing && existing.host.toLowerCase() === host.toLowerCase();
  const msmpBound = sameHost && existing.msmp.port === msmpPort && !weakerTls(existing.msmp, tls, tlsInsecure);
  const rconBound = sameHost && existing.rcon.port === rconPort;

  let secret = input.msmpSecret?.trim() ?? '';
  if (!secret && existing?.msmp.secret) {
    if (!msmpBound) {
      throw new HttpError(400, 'Enter the MSMP secret again: the saved one is only reused while host, port and TLS settings stay the same');
    }
    secret = existing.msmp.secret;
  }
  if (!secret) throw new HttpError(400, 'The MSMP secret is required');
  if (!SECRET_RE.test(secret)) throw new HttpError(400, 'The MSMP secret must be exactly 40 letters and digits (management-server-secret)');

  let password = input.rconPassword ?? '';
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
    msmp: { port: msmpPort, secret, tls, tlsInsecure },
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
    this.servers.push(server);
    this.save();
  }

  replace(server: StoredServer): void {
    const i = this.servers.findIndex((x) => x.id === server.id);
    if (i < 0) throw new HttpError(404, 'Server not found');
    this.servers[i] = server;
    this.save();
  }

  remove(id: string): void {
    this.get(id);
    this.servers = this.servers.filter((x) => x.id !== id);
    this.save();
  }

  private save(): void {
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify({ servers: this.servers }, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}
