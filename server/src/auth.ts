// Single admin login. Sessions are stateless signed cookies: "<expiry>.<hmac>".
// The HMAC key includes the admin password, so changing the password logs everyone out.
import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'mcc_session';

const MAX_ATTEMPTS = 10;
const WINDOW_MS = 15 * 60 * 1000;

function digest(value: string): Buffer {
  return scryptSync(value, 'mcconsole-login', 32);
}

function safeEqual(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

export class Auth {
  private readonly userDigest: Buffer;
  private readonly passwordDigest: Buffer;
  private readonly key: Buffer;
  private attempts = new Map<string, { count: number; resetAt: number }>();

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

  /** Returns false when this client made too many failed attempts recently. */
  allowAttempt(client: string): boolean {
    const now = Date.now();
    const entry = this.attempts.get(client);
    if (!entry || entry.resetAt < now) return true;
    return entry.count < MAX_ATTEMPTS;
  }

  checkCredentials(client: string, username: string, password: string): boolean {
    // Always hash both, so timing doesn't reveal which one was wrong.
    const userOk = safeEqual(digest(username), this.userDigest);
    const passOk = safeEqual(digest(password), this.passwordDigest);
    if (userOk && passOk) {
      this.attempts.delete(client);
      return true;
    }
    const now = Date.now();
    const entry = this.attempts.get(client);
    if (!entry || entry.resetAt < now) this.attempts.set(client, { count: 1, resetAt: now + WINDOW_MS });
    else entry.count++;
    return false;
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
