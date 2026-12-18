// Single admin login. Sessions are stateless signed cookies: "<expiry>.<hmac>".
// The HMAC key includes the admin password, so changing the password logs everyone out.
import { createHmac, scrypt, scryptSync, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

export const SESSION_COOKIE = 'mcc_session';

const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;
/** Password hashing is slow on purpose; this many checks may run at once. */
const MAX_CONCURRENT_CHECKS = 4;
/** Expired entries are swept once the table is this big; above the hard cap, new clients have to wait. */
const PRUNE_ABOVE = 1000;
const MAX_TRACKED_CLIENTS = 10000;
const MAX_INPUT_LENGTH = 1024;

const scryptAsync = promisify(scrypt) as (value: string, salt: string, length: number) => Promise<Buffer>;

function digest(value: string): Buffer {
  return scryptSync(value, 'mcconsole-login', 32);
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** ok: logged in · wrong: bad credentials · limited: too many failures from this client · busy: try again shortly */
export type LoginResult = 'ok' | 'wrong' | 'limited' | 'busy';

export class Auth {
  private readonly userDigest: Buffer;
  private readonly passwordDigest: Buffer;
  private readonly key: Buffer;
  private attempts = new Map<string, { count: number; resetAt: number }>();
  private checking = 0;

  constructor(
    username: string,
    password: string,
    sessionSecret: string,
    private readonly sessionMs: number,
  ) {
    this.userDigest = digest(username);
    this.passwordDigest = digest(password);
    this.key = createHmac('sha256', sessionSecret).update(this.passwordDigest).digest();
  }

  /**
   * Checks a login. At most 10 attempts per client in 15 minutes; a success resets the count. Each attempt is
   * counted before the (slow, asynchronous) password check, so parallel requests can't get past the limit.
   */
  async login(client: string, username: string, password: string): Promise<LoginResult> {
    const now = Date.now();
    if (this.attempts.size >= PRUNE_ABOVE) {
      for (const [key, e] of this.attempts) if (e.resetAt <= now) this.attempts.delete(key);
    }
    let entry = this.attempts.get(client);
    if (entry && entry.resetAt <= now) {
      this.attempts.delete(client);
      entry = undefined;
    }
    if (entry && entry.count >= MAX_ATTEMPTS) return 'limited';
    if (this.checking >= MAX_CONCURRENT_CHECKS) return 'busy';
    if (!entry) {
      if (this.attempts.size >= MAX_TRACKED_CLIENTS) return 'busy';
      entry = { count: 0, resetAt: now + WINDOW_MS };
      this.attempts.set(client, entry);
    }
    entry.count++;
    if (username.length > MAX_INPUT_LENGTH || password.length > MAX_INPUT_LENGTH) return 'wrong';

    this.checking++;
    try {
      // Always hash both, so timing doesn't reveal which one was wrong.
      const [user, pass] = await Promise.all([scryptAsync(username, 'mcconsole-login', 32), scryptAsync(password, 'mcconsole-login', 32)]);
      const userOk = safeEqual(user, this.userDigest);
      const passOk = safeEqual(pass, this.passwordDigest);
      if (!userOk || !passOk) return 'wrong';
      this.attempts.delete(client);
      return 'ok';
    } finally {
      this.checking--;
    }
  }

  issueToken(): { token: string; maxAgeSeconds: number } {
    const expires = Date.now() + this.sessionMs;
    const payload = String(expires);
    return { token: `${payload}.${this.sign(payload)}`, maxAgeSeconds: Math.floor(this.sessionMs / 1000) };
  }

  verifyToken(token: string | undefined): boolean {
    if (!token) return false;
    const dot = token.indexOf('.');
    if (dot <= 0) return false;
    const payload = token.slice(0, dot);
    const sig = Buffer.from(token.slice(dot + 1));
    if (!safeEqual(sig, Buffer.from(this.sign(payload)))) return false;
    return Number(payload) > Date.now();
  }

  private sign(payload: string): string {
    return createHmac('sha256', this.key).update(payload).digest('base64url');
  }
}
