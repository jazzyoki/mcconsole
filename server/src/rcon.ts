// Minimal Minecraft RCON client (Source RCON protocol over TCP).
// Packet: int32 LE length | int32 LE request id | int32 LE type | body (UTF-8) | 0x00 0x00
import { EventEmitter } from 'node:events';
import net from 'node:net';

const TYPE_RESPONSE = 0;
const TYPE_COMMAND = 2;
const TYPE_AUTH_RESPONSE = 2;
const TYPE_AUTH = 3;

/** Minecraft reads at most 1460 bytes per incoming packet. */
export const MAX_COMMAND_BYTES = 1400;
/** Command output kept per command. The rest of a longer reply is read and dropped. */
export const MAX_OUTPUT_BYTES = 256 * 1024;
const MAX_PACKET_BYTES = 1024 * 1024;

export interface RconOptions {
  host: string;
  port: number;
  password: string;
  timeoutMs?: number;
}

export class RconError extends Error {
  constructor(
    message: string,
    public readonly kind: 'auth' | 'network' | 'timeout' | 'closed' | 'input',
  ) {
    super(message);
  }
}

interface Packet {
  id: number;
  type: number;
  body: string;
}

export function encodePacket(id: number, type: number, body: string): Buffer {
  const bodyBuf = Buffer.from(body, 'utf8');
  const buf = Buffer.alloc(14 + bodyBuf.length);
  buf.writeInt32LE(10 + bodyBuf.length, 0);
  buf.writeInt32LE(id, 4);
  buf.writeInt32LE(type, 8);
  bodyBuf.copy(buf, 12);
  // last two bytes stay 0x00
  return buf;
}

/** Splits complete packets off the front of a buffer. Returns the packets and the leftover bytes. */
export function decodePackets(buf: Buffer): { packets: Packet[]; rest: Buffer } {
  const packets: Packet[] = [];
  let offset = 0;
  while (buf.length - offset >= 4) {
    const length = buf.readInt32LE(offset);
    if (length < 10 || length > MAX_PACKET_BYTES) throw new RconError(`Malformed RCON packet (length ${length})`, 'network');
    if (buf.length - offset < 4 + length) break;
    if (buf[offset + 2 + length] !== 0 || buf[offset + 3 + length] !== 0) {
      throw new RconError('Malformed RCON packet (missing end bytes)', 'network');
    }
    const id = buf.readInt32LE(offset + 4);
    const type = buf.readInt32LE(offset + 8);
    const body = buf.subarray(offset + 12, offset + 4 + length - 2).toString('utf8');
    packets.push({ id, type, body });
    offset += 4 + length;
  }
  return { packets, rest: buf.subarray(offset) };
}

/** Removes Minecraft § formatting codes from command output. */
export function stripFormatting(text: string): string {
  return text.replace(/§[0-9a-fk-orx]/gi, '');
}

/** Events: 'close'. Commands are sent one at a time. */
export class RconClient extends EventEmitter {
  private socket: net.Socket | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private listener: ((p: Packet) => void) | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private authed = false;
  /** Why the connection was dropped, if it was a protocol error rather than the peer closing it. */
  private failure: RconError | null = null;

  constructor(private readonly opts: RconOptions) {
    super();
  }

  get connected(): boolean {
    return this.authed && !!this.socket && !this.socket.destroyed;
  }

  async connect(): Promise<void> {
    const timeoutMs = this.opts.timeoutMs ?? 8000;
    const socket = net.createConnection({ host: this.opts.host, port: this.opts.port });
    this.socket = socket;
    socket.setNoDelay(true);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new RconError('Connection timed out', 'timeout'));
      }, timeoutMs);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve();
      });
      socket.once('error', (err: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        reject(new RconError(err.code === 'ECONNREFUSED' ? 'Connection refused: is RCON enabled on that port?' : err.message, 'network'));
      });
    });

    socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      try {
        const { packets, rest } = decodePackets(this.buffer);
        this.buffer = rest;
        for (const p of packets) this.listener?.(p);
      } catch (err) {
        // The stream can't be trusted past a broken frame.
        this.failure = err instanceof RconError ? err : new RconError(String(err), 'network');
        socket.destroy();
      }
    });
    socket.on('error', () => {
      /* handled by close */
    });
    socket.on('close', () => {
      const wasAuthed = this.authed;
      this.authed = false;
      this.socket = null;
      if (wasAuthed) this.emit('close');
    });

    try {
      const authId = this.nextId++;
      const reply = await this.waitFor(
        (p) => p.type === TYPE_AUTH_RESPONSE && (p.id === authId || p.id === -1),
        () => socket.write(encodePacket(authId, TYPE_AUTH, this.opts.password)),
        timeoutMs,
        'RCON did not answer the login in time',
      );
      if (reply.id === -1) throw new RconError('RCON authentication failed: check the password', 'auth');
    } catch (err) {
      // Never leave a half-open connection behind.
      socket.destroy();
      throw err;
    }
    this.authed = true;
  }

  /** Runs a command and returns its (formatting-stripped) output. */
  command(cmd: string): Promise<string> {
    const run = this.queue.then(() => this.runCommand(cmd));
    this.queue = run.catch(() => undefined);
    return run;
  }

  close(): void {
    this.authed = false;
    this.socket?.destroy();
    this.socket = null;
  }

  private async runCommand(cmd: string): Promise<string> {
    const socket = this.socket;
    if (!socket || !this.connected) throw new RconError('Not connected', 'closed');
    const text = cmd.replace(/^\//, '').trim();
    if (!text) throw new RconError('Empty command', 'input');
    if (Buffer.byteLength(text, 'utf8') > MAX_COMMAND_BYTES) throw new RconError(`Command too long (max ${MAX_COMMAND_BYTES} bytes)`, 'input');

    const id = this.nextId++;
    const terminatorId = this.nextId++;
    const parts: string[] = [];
    let kept = 0;
    let truncated = false;
    let responses = 0;
    const uncertain = 'The command may or may not have run';
    // Large outputs come in several packets. Minecraft answers requests in order, so a second
    // packet with an unknown type marks the end: its reply ("Unknown request 0") comes last.
    // Minecraft sends at least one response packet per command, even when the output is empty.
    // The end marker goes out only once that first response is here: Minecraft reads each request with a
    // single read and drops the connection, without running anything, if that read holds more than one
    // packet. Sent right after the command, the end marker often arrives in the same read (seen over Tailscale).
    let markerSent = false;
    await this.waitFor(
      (p) => {
        if (p.id !== id && p.id !== terminatorId) return false;
        if (p.type !== TYPE_RESPONSE) throw new RconError(`RCON sent an unexpected packet type (${p.type}). ${uncertain}`, 'network');
        if (p.id === terminatorId) {
          if (responses === 0) throw new RconError(`RCON ended the reply without the command's response. ${uncertain}`, 'network');
          return true;
        }
        responses++;
        if (!markerSent) {
          markerSent = true;
          socket.write(encodePacket(terminatorId, TYPE_RESPONSE, ''));
        }
        const size = Buffer.byteLength(p.body, 'utf8');
        if (kept + size <= MAX_OUTPUT_BYTES) {
          parts.push(p.body);
          kept += size;
        } else {
          truncated = true;
        }
        return false;
      },
      () => socket.write(encodePacket(id, TYPE_COMMAND, text)),
      this.opts.timeoutMs ?? 10000,
      // The connection is dropped after a timeout (see waitFor). Don't retry automatically: it may have run.
      `RCON did not answer in time. ${uncertain}`,
      `Connection closed. ${uncertain}`,
    );
    const output = stripFormatting(parts.join(''));
    return truncated ? `${output}\n[Output truncated: more than ${MAX_OUTPUT_BYTES / 1024} KB]` : output;
  }

  /**
   * Sends a request and waits for the packet that `match` accepts. On a timeout, or when `match` throws, the
   * socket is destroyed: the connection's state is unknown, and late replies must not be mistaken for answers
   * to later requests.
   */
  private waitFor(
    match: (p: Packet) => boolean,
    send: () => void,
    timeoutMs: number,
    timeoutMessage: string,
    closedMessage = 'Connection closed',
  ): Promise<Packet> {
    return new Promise<Packet>((resolve, reject) => {
      const socket = this.socket;
      if (!socket) {
        reject(new RconError('Not connected', 'closed'));
        return;
      }
      const cleanup = () => {
        clearTimeout(timer);
        this.listener = null;
        socket.off('close', onClose);
      };
      const timer = setTimeout(() => {
        cleanup();
        socket.destroy();
        reject(new RconError(timeoutMessage, 'timeout'));
      }, timeoutMs);
      const onClose = () => {
        cleanup();
        const failure = this.failure;
        reject(failure ? new RconError(`${failure.message}. ${closedMessage}`, 'network') : new RconError(closedMessage, 'closed'));
      };
      socket.once('close', onClose);
      this.listener = (p) => {
        let done: boolean;
        try {
          done = match(p);
        } catch (err) {
          cleanup();
          socket.destroy();
          reject(err);
          return;
        }
        if (done) {
          cleanup();
          resolve(p);
        }
      };
      send();
    });
  }
}
