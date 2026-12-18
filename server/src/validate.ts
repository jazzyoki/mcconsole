// Checks for JSON request bodies. TypeScript types don't validate JSON: a string "false" is truthy, so values
// are checked for their real type and rejected with 400 before they are used, stored or sent anywhere.
import net from 'node:net';
import { HttpError } from './errors.js';

/** The request body as an object; a missing body counts as empty. */
export function body(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'The request body must be a JSON object');
  return value as Record<string, unknown>;
}

/** true or false; `fallback` when the field is missing. */
export function bool(value: unknown, field: string, fallback?: boolean): boolean {
  if (value === undefined && fallback !== undefined) return fallback;
  if (typeof value !== 'boolean') throw new HttpError(400, `${field} must be true or false`);
  return value;
}

/** A string (at most `max` characters); '' when the field is missing. */
export function text(value: unknown, field: string, max = 1024): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new HttpError(400, `${field} must be text`);
  if (value.length > max) throw new HttpError(400, `${field} is too long (max ${max} characters)`);
  return value;
}

/** A whole number from `min` to `max`. */
export function int(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new HttpError(400, `${field} must be a whole number from ${min} to ${max}`);
  }
  return value;
}

const LABEL_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/** An IP address (IPv6 optionally in brackets) or a DNS host name. */
export function validHost(host: string): boolean {
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (bare !== host) return net.isIPv6(bare);
  if (net.isIP(host)) return true;
  if (/^[\d.]+$/.test(host)) return false; // looks like an IPv4 address but isn't one
  return host.length <= 253 && host.split('.').every((label) => LABEL_RE.test(label));
}
