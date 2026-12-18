// Client for the Minecraft Server Management Protocol (MSMP): JSON-RPC 2.0 over WebSocket,
// built into Minecraft Java Edition 1.21.9+. Auth is a Bearer token (management-server-secret).
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { cleanText } from './errors.js';

export interface MsmpOptions {
  host: string;
  port: number;
  secret: string;
  tls: boolean;
  /** Accept self-signed TLS certificates (MSMP keystores are usually self-signed). */
  tlsInsecure: boolean;
  connectTimeoutMs?: number;
  callTimeoutMs?: number;
}

export class MsmpError extends Error {
  constructor(
    message: string,
    public readonly kind: 'auth' | 'network' | 'timeout' | 'rpc' | 'closed' | 'protocol',
    public readonly code?: number,
  ) {
    super(message);
  }
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export const NOTIFICATION_PREFIX = 'minecraft:notification/';

/**
 * Events: 'notification' (name without prefix, params), 'close' (reason),
 * 'protocol_error' (an error thrown while handling a message from the server).
 */
export class MsmpClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private closedByUser = false;

  constructor(private readonly opts: MsmpOptions) {
    super();
  }

  get url(): string {
    const host = this.opts.host.includes(':') && !this.opts.host.startsWith('[') ? `[${this.opts.host}]` : this.opts.host;
    return `${this.opts.tls ? 'wss' : 'ws'}://${host}:${this.opts.port}`;
  }

  get connected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  connect(): Promise<void> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url, {
        headers: { Authorization: `Bearer ${this.opts.secret}` },
        handshakeTimeout: this.opts.connectTimeoutMs ?? 8000,
        rejectUnauthorized: !this.opts.tlsInsecure,
        perMessageDeflate: false,
      });
      this.ws = ws;
      let opened = false;

      ws.on('open', () => {
        opened = true;
        resolve();
      });
      ws.on('message', (data) => {
        try {
          this.handleMessage(data.toString());
        } catch (err) {
          this.emit('protocol_error', err);
        }
      });
      ws.on('error', (err) => {
        if (!opened) reject(classifyConnectError(err));
      });
      ws.on('close', (code, reasonBuf) => {
        const reason = cleanText(reasonBuf.toString(), 120) || `code ${code}`;
        this.failPending(new MsmpError('Connection closed', 'closed'));
        if (!opened) {
          reject(new MsmpError(`Connection closed during handshake (${reason})`, 'network'));
          return;
        }
        if (!this.closedByUser) this.emit('close', reason);
      });
    });
  }

  close(): void {
    this.closedByUser = true;
    this.failPending(new MsmpError('Connection closed', 'closed'));
    this.ws?.terminate();
    this.ws = null;
  }

  /** Calls a method. MSMP takes positional params, e.g. call('minecraft:server/save', [true]). */
  call<T = unknown>(method: string, params: unknown[] = [], timeoutMs = this.opts.callTimeoutMs ?? 10000): Promise<T> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new MsmpError('Not connected', 'closed'));
    }
    const id = this.nextId++;
    const message: Record<string, unknown> = { jsonrpc: '2.0', id, method };
    if (params.length > 0) message.params = params;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new MsmpError(`${method} timed out after ${timeoutMs} ms`, 'timeout'));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      ws.send(JSON.stringify(message), (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new MsmpError(err.message, 'network'));
        }
      });
    });
  }

  private handleMessage(text: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.emit('protocol_error', new MsmpError('Received a message that is not JSON', 'protocol'));
      return;
    }
    for (const msg of Array.isArray(parsed) ? parsed : [parsed]) {
      try {
        this.handleOne(msg);
      } catch (err) {
        // One bad entry (or failing listener) must not drop the rest of a batch.
        this.emit('protocol_error', err);
      }
    }
  }

  private handleOne(msg: unknown): void {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      throw new MsmpError('Received a message that is not a JSON-RPC object', 'protocol');
    }
    const m = msg as Record<string, unknown>;
    if (typeof m.method === 'string') {
      // A request from the server (it has an id) is never a reply to one of ours. MC Console serves no methods.
      if (Object.hasOwn(m, 'id')) return;
      const name = m.method.startsWith(NOTIFICATION_PREFIX) ? m.method.slice(NOTIFICATION_PREFIX.length) : m.method;
      this.emit('notification', name, m.params);
      return;
    }
    const pending = typeof m.id === 'number' ? this.pending.get(m.id) : undefined;
    const problem = replyProblem(m);
    if (!pending) {
      // Unknown, duplicate or late (after a timeout) replies are dropped. An error with id null means the
      // server couldn't read one of our requests.
      if (m.id === null && !problem && Object.hasOwn(m, 'error')) {
        throw new MsmpError(`The server rejected a request: ${rpcErrorText(m.error)}`, 'protocol');
      }
      return;
    }
    this.pending.delete(m.id as number);
    clearTimeout(pending.timer);
    if (problem) {
      pending.reject(new MsmpError(`Malformed reply from the server (${problem})`, 'protocol'));
    } else if (Object.hasOwn(m, 'error')) {
      pending.reject(new MsmpError(rpcErrorText(m.error), 'rpc', (m.error as { code: number }).code));
    } else {
      pending.resolve(m.result);
    }
  }

  private failPending(err: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
}

/** What makes a JSON-RPC 2.0 response object invalid, or null if it is valid. */
function replyProblem(m: Record<string, unknown>): string | null {
  // Minecraft always sends "jsonrpc": "2.0"; tolerate its absence, but not another version.
  if (Object.hasOwn(m, 'jsonrpc') && m.jsonrpc !== '2.0') return 'not JSON-RPC 2.0';
  const hasResult = Object.hasOwn(m, 'result');
  const hasError = Object.hasOwn(m, 'error');
  if (hasResult && hasError) return 'both result and error';
  if (!hasResult && !hasError) return 'neither result nor error';
  if (hasError) {
    const e = m.error as { code?: unknown; message?: unknown } | null;
    if (!e || typeof e !== 'object' || !Number.isInteger(e.code) || typeof e.message !== 'string') return 'invalid error object';
  }
  return null;
}

function rpcErrorText(error: unknown): string {
  const e = error as { message?: unknown; data?: unknown };
  const text = typeof e.data === 'string' && e.data ? e.data : typeof e.message === 'string' ? e.message : 'Unknown error';
  return cleanText(text) || 'Unknown error';
}

function classifyConnectError(err: Error): MsmpError {
  if (err instanceof MsmpError) return err;
  const msg = err.message;
  if (/\b401\b/.test(msg)) return new MsmpError('Authentication failed: check the management secret (and allowed origins)', 'auth', 401);
  if (/\b403\b/.test(msg)) return new MsmpError('Forbidden (403)', 'auth', 403);
  const code = (err as NodeJS.ErrnoException).code;
  if (code === 'ECONNREFUSED') return new MsmpError('Connection refused: is MSMP enabled on that port?', 'network');
  if (code === 'ETIMEDOUT' || /timed out/i.test(msg)) return new MsmpError('Connection timed out', 'timeout');
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new MsmpError('Host not found', 'network');
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return new MsmpError('Host unreachable', 'network');
  if (/certificate|self[- ]signed|SSL|TLS|EPROTO/i.test(msg) || code === 'EPROTO') {
    return new MsmpError(`TLS error: ${msg}. Try "accept self-signed certificate", or match the TLS setting on the server`, 'network');
  }
  return new MsmpError(msg, 'network');
}

/**
 * MSMP results/params are documented with names (e.g. result "players"). Depending on the
 * server version they arrive either as the bare value or wrapped in an object with that name.
 */
export function unwrap<T>(value: unknown, key: string): T {
  if (value && typeof value === 'object' && !Array.isArray(value) && key in (value as Record<string, unknown>)) {
    return (value as Record<string, unknown>)[key] as T;
  }
  return value as T;
}

/** Notification params may be positional ([player]) or named ({player}). */
export function notificationParam<T>(params: unknown, key: string): T | undefined {
  if (Array.isArray(params)) return params[0] as T | undefined;
  if (params && typeof params === 'object') return unwrap<T>(params, key);
  return undefined;
}
