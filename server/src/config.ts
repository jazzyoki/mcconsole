import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Load a .env file in development (repo root or server folder). In Docker, env comes from compose.
for (const candidate of ['.env', '../.env']) {
  if (existsSync(candidate)) {
    try {
      process.loadEnvFile(candidate);
    } catch {
      // ignore unreadable .env
    }
    break;
  }
}

const env = process.env;
const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * TRUST_PROXY: which proxies may report the client address in X-Forwarded-For. Unset: none, the peer address
 * counts (right when nothing sits in front of MC Console). "loopback" fits `tailscale serve` on the same host.
 * Also accepts addresses and CIDRs separated by commas, or "true" (trust any sender; not recommended).
 */
export function parseTrustProxy(value: string | undefined): boolean | string {
  const v = value?.trim() ?? '';
  if (v === '' || v === 'false') return false;
  if (v === 'true') return true;
  return v;
}

function num(value: string | undefined, fallback: number): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const config = {
  port: num(env.PORT, 8080),
  /** Address to listen on. 0.0.0.0 = every interface; a Tailscale IP keeps the UI on the tailnet. */
  host: env.HOST || '0.0.0.0',
  dataDir: path.resolve(env.DATA_DIR ?? './data'),
  webDist: path.resolve(env.WEB_DIST ?? path.join(here, '../../web/dist')),
  adminUsername: env.ADMIN_USERNAME || 'admin',
  adminPassword: env.ADMIN_PASSWORD ?? '',
  /** Set to true when MC Console is served over HTTPS (e.g. behind tailscale serve). */
  cookieSecure: env.COOKIE_SECURE === 'true',
  trustProxy: parseTrustProxy(env.TRUST_PROXY),
  sessionDays: num(env.SESSION_DAYS, 7),
  /** How often each server is asked for its status over MSMP. */
  pollIntervalMs: num(env.POLL_INTERVAL_MS, 5000),
  /** MSMP round-trip time above which a server counts as degraded. */
  degradedPingMs: num(env.DEGRADED_PING_MS, 100),
  logLevel: env.LOG_LEVEL ?? 'info',
};

/** Secret used to sign session cookies. From SESSION_SECRET, else generated once into the data dir. */
export function loadSessionSecret(): string {
  if (env.SESSION_SECRET) return env.SESSION_SECRET;
  mkdirSync(config.dataDir, { recursive: true });
  const file = path.join(config.dataDir, 'session.key');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  const secret = randomBytes(32).toString('hex');
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}
