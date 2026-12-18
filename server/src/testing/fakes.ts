// Test doubles for Minecraft's RCON and MSMP endpoints. Their wire handling is written independently of the
// clients in src/, so a framing mistake shared by both sides can't make the tests pass.
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { WebSocketServer, type WebSocket } from 'ws';

export const SECRET = 'a'.repeat(40);

export async function waitFor(check: () => boolean, timeoutMs = 3000, what = 'condition'): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

// ---------- RCON ----------

export interface RconFrame {
  id: number;
  type: number;
  body: string;
}

/** One RCON frame, built byte by byte: size, id, type, body, then two NUL bytes (or `end` to corrupt them). */
export function rconFrame(id: number, type: number, body = '', end: [number, number] = [0, 0]): Buffer {
  const text = Buffer.from(body, 'utf8');
  const out = Buffer.alloc(12 + text.length + 2);
  out.writeInt32LE(out.length - 4, 0);
  out.writeInt32LE(id, 4);
  out.writeInt32LE(type, 8);
  text.copy(out, 12);
  out[out.length - 2] = end[0];
  out[out.length - 1] = end[1];
  return out;
}

function readFrames(buf: Buffer): { frames: RconFrame[]; rest: Buffer } {
  const frames: RconFrame[] = [];
  let at = 0;
  while (at + 4 <= buf.length) {
    const size = buf.readInt32LE(at);
    if (at + 4 + size > buf.length) break;
    frames.push({ id: buf.readInt32LE(at + 4), type: buf.readInt32LE(at + 8), body: buf.toString('utf8', at + 12, at + 2 + size) });
    at += 4 + size;
  }
  return { frames, rest: buf.subarray(at) };
}

/** Handles one frame from the client. `send` writes raw bytes back. */
export type RconHandler = (frame: RconFrame, send: (bytes: Buffer) => void, socket: net.Socket) => void;

/**
 * Behaves like vanilla Minecraft: password "pw" (auth reply after `authDelayMs`), every command gets exactly one
 * response frame from `run` (default "ran: <command>"), any other request type gets "Unknown request <type>".
 */
export function vanillaRcon(opts: { password?: string; authDelayMs?: number; run?: RconHandler } = {}): RconHandler {
  const authed = new WeakSet<net.Socket>();
  return (f, send, socket) => {
    if (f.type === 3) {
      const ok = f.body === (opts.password ?? 'pw');
      if (ok) authed.add(socket);
      const answer = () => send(rconFrame(ok ? f.id : -1, 2));
      if (opts.authDelayMs) setTimeout(answer, opts.authDelayMs);
      else answer();
    } else if (f.type === 2 && authed.has(socket)) {
      if (opts.run) opts.run(f, send, socket);
      else send(rconFrame(f.id, 0, `ran: ${f.body}`));
    } else {
      send(rconFrame(f.id, 0, `Unknown request ${f.type.toString(16)}`));
    }
  };
}

export interface FakeRcon {
  port: number;
  /** Connections open right now, and the most that were open at once. */
  open: () => number;
  peak: () => number;
  close: () => Promise<void>;
}

/**
 * `vanillaReadMs`: read like vanilla Minecraft's RCON thread. It reads once, this long after data arrives, and drops
 * the connection unless that read holds exactly one whole frame: packets sent back to back land in one read.
 */
export async function fakeRcon(handler: RconHandler, opts: { vanillaReadMs?: number } = {}): Promise<FakeRcon> {
  let open = 0;
  let peak = 0;
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    open++;
    peak = Math.max(peak, open);
    sockets.add(socket);
    socket.on('close', () => {
      open--;
      sockets.delete(socket);
    });
    socket.on('error', () => undefined);
    let buf: Buffer = Buffer.alloc(0);
    const send = (bytes: Buffer) => {
      if (!socket.destroyed) socket.write(bytes);
    };
    let reading: NodeJS.Timeout | null = null;
    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (opts.vanillaReadMs !== undefined) {
        reading ??= setTimeout(() => {
          reading = null;
          const { frames, rest } = readFrames(buf);
          buf = Buffer.alloc(0);
          if (frames.length !== 1 || rest.length) socket.destroy(); // vanilla's "one read, one packet" check
          else handler(frames[0]!, send, socket);
        }, opts.vanillaReadMs);
        return;
      }
      const { frames, rest } = readFrames(buf);
      buf = rest;
      for (const f of frames) handler(f, send, socket);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as net.AddressInfo).port,
    open: () => open,
    peak: () => peak,
    close: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

// ---------- MSMP ----------

export interface RpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method: string;
  params?: unknown;
}

export type MsmpHandler = (req: RpcRequest, ws: WebSocket) => void;

export const STATUS = { started: true, players: [{ id: 'u-1', name: 'Steve' }], version: { name: '1.21.10', protocol: 773 } };

/** Answers server/status with STATUS and serversettings reads with fixed values; other methods get an error. */
export const vanillaMsmp: MsmpHandler = (req, ws) => {
  if (req.method === 'minecraft:server/status') result(ws, req.id, STATUS);
  else if (req.method === 'minecraft:serversettings/max_players') result(ws, req.id, 20);
  else if (req.method === 'minecraft:serversettings/motd') result(ws, req.id, 'A server');
  else ws.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, error: { code: -32601, message: 'Method not found' } }));
};

export const result = (ws: WebSocket, id: unknown, value: unknown) => ws.send(JSON.stringify({ jsonrpc: '2.0', id, result: value }));
export const notify = (ws: WebSocket, name: string, params: unknown) =>
  ws.send(JSON.stringify({ jsonrpc: '2.0', method: `minecraft:notification/${name}`, params }));

export interface FakeMsmp {
  port: number;
  /** The most recent client connection. */
  socket: () => WebSocket | null;
  connections: () => number;
  /** Upgrade requests received (each one carries the client's secret). */
  requests: () => number;
  close: () => Promise<void>;
}

export interface TestCertificate {
  key: string;
  cert: string;
  /** SHA-256 fingerprint as Node reports it ("AB:CD:…"). */
  fingerprint: string;
}

/** A fresh self-signed certificate made with openssl, or null when openssl isn't available. */
export function selfSignedCertificate(): TestCertificate | null {
  const dir = mkdtempSync(path.join(tmpdir(), 'mcc-cert-'));
  try {
    const key = path.join(dir, 'key.pem');
    const cert = path.join(dir, 'cert.pem');
    execFileSync(
      'openssl',
      ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=mcconsole-test'],
      { stdio: 'ignore' },
    );
    const pem = readFileSync(cert, 'utf8');
    return { key: readFileSync(key, 'utf8'), cert: pem, fingerprint: new X509Certificate(pem).fingerprint256 };
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function fakeMsmp(handler: MsmpHandler = vanillaMsmp, secret = SECRET, tls?: TestCertificate): Promise<FakeMsmp> {
  let requests = 0;
  const verifyClient = (info: { req: { headers: Record<string, unknown> } }, cb: (ok: boolean, code?: number, message?: string) => void) => {
    requests++;
    cb(info.req.headers.authorization === `Bearer ${secret}`, 401, 'Unauthorized');
  };
  let server: https.Server | undefined;
  let wss: WebSocketServer;
  if (tls) {
    server = https.createServer({ key: tls.key, cert: tls.cert });
    wss = new WebSocketServer({ server, verifyClient });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  } else {
    wss = new WebSocketServer({ port: 0, host: '127.0.0.1', verifyClient });
    await new Promise((resolve) => wss.once('listening', resolve));
  }
  let current: WebSocket | null = null;
  let connections = 0;
  wss.on('connection', (ws) => {
    current = ws;
    connections++;
    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString()) as RpcRequest | RpcRequest[];
      for (const req of Array.isArray(parsed) ? parsed : [parsed]) handler(req, ws);
    });
  });
  return {
    port: ((server ?? wss).address() as net.AddressInfo).port,
    socket: () => current,
    connections: () => connections,
    requests: () => requests,
    close: () =>
      new Promise((resolve) => {
        for (const c of wss.clients) c.terminate();
        wss.close(() => (server ? server.close(() => resolve()) : resolve()));
      }),
  };
}
