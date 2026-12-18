// Client for the Minecraft Server Management Protocol (MSMP): JSON-RPC 2.0 over WebSocket,
// built into Minecraft Java Edition 1.21.9+. Auth is a Bearer token (management-server-secret).
import { EventEmitter } from 'node:events';
import WebSocket from 'ws';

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
    public readonly kind: 'auth' | 'network' | 'timeout' | 'rpc' | 'closed',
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
        const reason = reasonBuf.toString() || `code ${code}`;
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
      return;
    }
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    for (const msg of messages) {
      if (!msg || typeof msg !== 'object') continue;
      const m = msg as { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: unknown };
      if (typeof m.method === 'string' && m.id === undefined) {
        const name = m.method.startsWith(NOTIFICATION_PREFIX) ? m.method.slice(NOTIFICATION_PREFIX.length) : m.method;
        try {
          this.emit('notification', name, m.params);
        } catch (err) {
          // One failing listener must not drop the rest of a batch.
          this.emit('protocol_error', err);
        }
        continue;
      }
      if (typeof m.id !== 'number') continue;
      const pending = this.pending.get(m.id);
      if (!pending) continue;
      this.pending.delete(m.id);
      clearTimeout(pending.timer);
      if (m.error && typeof m.error === 'object') {
        const e = m.error as { code?: number; message?: string; data?: unknown };
        const detail = typeof e.data === 'string' ? e.data : e.message ?? 'Unknown error';
        pending.reject(new MsmpError(detail, 'rpc', e.code));
      } else {
        pending.resolve(m.result);
      }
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

function classifyConnectError(err: Error): MsmpError {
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
