// Keeps one live MSMP connection (and optionally one RCON connection) per configured server,
// tracks status/health and turns MSMP notifications into events for the UI.
import { performance } from 'node:perf_hooks';
import type {
  EventLevel,
  EventOrigin,
  Health,
  OnlinePlayer,
  Player,
  ServerEvent,
  ServerSummary,
  StreamMessage,
} from '@mcconsole/shared';
import { config } from './config.js';
import { cleanText, errorMessage, HttpError, redact } from './errors.js';
import { MsmpClient, MsmpError, notificationParam, unwrap } from './msmp.js';
import { RconClient, RconError } from './rcon.js';
import type { StoredServer } from './store.js';

const MAX_EVENTS = 500;
/** Text and output kept in the event history, all events together (roughly bytes). */
export const MAX_EVENT_BYTES = 2 * 1024 * 1024;
/** Per event: the one-line text and the detail (e.g. command output). */
const MAX_EVENT_TEXT = 1000;
export const MAX_EVENT_DETAIL = 64 * 1024;
/** Events sent in a stream snapshot. */
export const MAX_SNAPSHOT_BYTES = 1024 * 1024;
const RECONNECT_MAX_MS = 60000;
const SETTINGS_REFRESH_EVERY = 12; // polls
/** Status requests in a row without an answer before the MSMP connection is dropped and reopened. */
const MAX_POLL_TIMEOUTS = 3;

export interface ManagerOptions {
  pollIntervalMs: number;
  degradedPingMs: number;
  /** Timeout of MSMP calls (the client's default when unset). */
  msmpCallTimeoutMs?: number;
  /** First reconnect delay; it doubles up to a minute. */
  reconnectMinMs: number;
}

const eventSize = (e: ServerEvent) => e.text.length + (e.detail?.length ?? 0) + 100;

interface ServerState {
  started: boolean;
  players: Player[];
  version: { name: string; protocol: number } | null;
}

type Listener = (msg: StreamMessage) => void;

const PROTOCOL_WARN_EVERY_MS = 10000;

export function playerName(p: Player | undefined): string {
  return p?.name ?? p?.id ?? 'unknown player';
}

/** A player reference from a server message, or undefined if it isn't one. */
export function toPlayer(raw: unknown): Player | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { id, name } = raw as { id?: unknown; name?: unknown };
  const player: Player = {};
  if (typeof id === 'string' && id) player.id = id;
  if (typeof name === 'string' && name) player.name = name;
  return player.id || player.name ? player : undefined;
}

/** Validates a whole server/status result. Returns undefined if any part is malformed. */
export function parseStatus(raw: unknown): ServerState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const s = raw as { started?: unknown; players?: unknown; version?: unknown };
  if (s.started !== undefined && typeof s.started !== 'boolean') return undefined;
  if (s.players !== undefined && !Array.isArray(s.players)) return undefined;
  const players: Player[] = [];
  for (const entry of (s.players as unknown[] | undefined) ?? []) {
    const p = toPlayer(entry);
    if (!p) return undefined;
    players.push(p);
  }
  let version: ServerState['version'] = null;
  if (s.version !== undefined && s.version !== null) {
    if (typeof s.version !== 'object') return undefined;
    const v = s.version as { name?: unknown; protocol?: unknown };
    if (typeof v.name !== 'string') return undefined;
    version = { name: v.name, protocol: typeof v.protocol === 'number' ? v.protocol : 0 };
  }
  return { started: s.started === true, players, version };
}

class MalformedMessage extends Error {}

class ServerConnection {
  readonly summary: ServerSummary;
  private msmp: MsmpClient | null = null;
  private rcon: RconClient | null = null;
  /** The connection attempt in progress, shared by everyone who needs RCON meanwhile. */
  private rconConnecting: Promise<RconClient | null> | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private msmpRetry: NodeJS.Timeout | null = null;
  private rconRetry: NodeJS.Timeout | null = null;
  private msmpBackoff: number;
  private rconBackoff: number;
  private polls = 0;
  private pollTimeouts = 0;
  private stopped = false;
  private everConnected = false;
  private polling = false;

  constructor(
    public cfg: StoredServer,
    private readonly manager: Manager,
  ) {
    this.msmpBackoff = this.rconBackoff = manager.options.reconnectMinMs;
    this.summary = {
      id: cfg.id,
      name: cfg.name,
      host: cfg.host,
      health: 'offline',
      healthReason: 'Connecting…',
      msmp: { port: cfg.msmp.port, tls: cfg.msmp.tls, connected: false, pingMs: null, error: null },
      rcon: { enabled: cfg.rcon.enabled, port: cfg.rcon.port, connected: false, error: null },
      started: false,
      version: null,
      players: [],
      maxPlayers: null,
      motd: null,
      upSince: null,
      lastSaveAt: null,
      lastUpdate: null,
    };
  }

  start(): void {
    void this.connectMsmp();
    if (this.cfg.rcon.enabled) void this.ensureRcon();
  }

  stop(): void {
    this.stopped = true;
    for (const t of [this.pollTimer, this.msmpRetry, this.rconRetry]) if (t) clearTimeout(t);
    this.msmp?.close();
    this.rcon?.close();
    this.rcon = null;
  }

  /** Removes this server's secrets from text that leaves the backend (events, errors, command output). */
  redact(text: string): string {
    return redact(text, [this.cfg.msmp.secret, this.cfg.rcon.password]);
  }

  /** An error as one clean, redacted line. Error text can come from the Minecraft server. */
  private safe(err: unknown): string {
    return this.redact(cleanText(errorMessage(err)));
  }

  /** False once this client was replaced or the connection stopped: its results must not change anything. */
  private isCurrent(client: MsmpClient): boolean {
    return !this.stopped && this.msmp === client;
  }

  // ---------- MSMP ----------

  private async connectMsmp(): Promise<void> {
    if (this.stopped) return;
    const client = new MsmpClient({
      host: this.cfg.host,
      port: this.cfg.msmp.port,
      secret: this.cfg.msmp.secret,
      tls: this.cfg.msmp.tls,
      tlsInsecure: this.cfg.msmp.tlsInsecure,
      tlsFingerprint: this.cfg.msmp.fingerprint ?? null,
      callTimeoutMs: this.manager.options.msmpCallTimeoutMs,
    });
    this.msmp = client;
    // A malformed message from the server must never take the whole backend down.
    client.on('notification', (name: string, params: unknown) => {
      try {
        this.onNotification(name, params);
      } catch (err) {
        this.protocolWarning(`notification ${name}`, err);
      }
    });
    client.on('protocol_error', (err: unknown) => this.protocolWarning('message', err));
    client.on('close', (reason: string) => {
      if (this.isCurrent(client)) this.msmpLost(`Connection lost (${this.redact(reason)})`);
    });

    try {
      await client.connect();
    } catch (err) {
      if (!this.isCurrent(client)) return;
      const kind = err instanceof MsmpError ? err.kind : 'network';
      const message = this.safe(err);
      const changed = this.summary.msmp.error !== message;
      this.summary.msmp.connected = false;
      this.summary.msmp.error = message;
      this.summary.health = kind === 'auth' ? 'auth_error' : 'offline';
      if (changed && this.everConnected) this.manager.addEvent(this, 'system', 'error', `MSMP: ${message}`);
      this.update();
      this.scheduleMsmpReconnect();
      return;
    }

    this.msmpBackoff = this.manager.options.reconnectMinMs;
    this.summary.msmp.connected = true;
    this.summary.msmp.error = null;
    this.summary.msmp.pingMs = null;
    this.manager.addEvent(this, 'system', 'success', this.everConnected ? 'MSMP connection restored' : 'Connected over MSMP');
    this.everConnected = true;
    this.polls = 0;
    this.pollTimeouts = 0;
    await this.poll();
  }

  /** The MSMP connection is gone (or useless): clear what it reported and reconnect. */
  private msmpLost(error: string): void {
    if (this.stopped) return;
    this.summary.msmp.connected = false;
    this.summary.msmp.error = error;
    this.summary.msmp.pingMs = null;
    this.summary.started = false;
    this.summary.upSince = null;
    this.summary.players = [];
    this.summary.lastUpdate = null;
    this.manager.addEvent(this, 'system', 'error', 'MSMP connection lost, retrying');
    this.update();
    this.scheduleMsmpReconnect();
  }

  private scheduleMsmpReconnect(): void {
    if (this.stopped) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.msmpRetry) clearTimeout(this.msmpRetry);
    this.msmpRetry = setTimeout(() => void this.connectMsmp(), this.msmpBackoff);
    this.msmpBackoff = Math.min(this.msmpBackoff * 2, RECONNECT_MAX_MS);
  }

  private async poll(): Promise<void> {
    const client = this.msmp;
    if (this.stopped || !client?.connected || this.polling) return;
    this.polling = true;
    try {
      const t0 = performance.now();
      const raw = unwrap<unknown>(await client.call('minecraft:server/status'), 'status');
      if (!this.isCurrent(client)) return;
      if (!this.applyStatus(raw)) throw new MsmpError('The server sent an invalid status', 'protocol');
      this.summary.msmp.pingMs = Math.round(performance.now() - t0);
      this.summary.msmp.error = null;
      this.pollTimeouts = 0;
      if (this.polls % SETTINGS_REFRESH_EVERY === 0) await this.refreshBasics(client);
      this.polls++;
      if (this.isCurrent(client)) this.update();
    } catch (err) {
      if (!this.isCurrent(client)) return;
      // Whatever we showed before is no longer known to be true: say so.
      this.summary.msmp.pingMs = null;
      this.summary.msmp.error = `Status request failed: ${this.safe(err)}`;
      const timeout = err instanceof MsmpError && err.kind === 'timeout';
      this.pollTimeouts = timeout ? this.pollTimeouts + 1 : 0;
      if (this.pollTimeouts >= MAX_POLL_TIMEOUTS) {
        // Open but unresponsive: start over. Other errors (e.g. RPC errors) keep the normal poll interval.
        client.close();
        this.msmpLost(`No answer to ${MAX_POLL_TIMEOUTS} status requests in a row`);
        return;
      }
      this.update();
    } finally {
      this.polling = false;
      if (this.isCurrent(client) && client.connected) {
        if (this.pollTimer) clearTimeout(this.pollTimer);
        this.pollTimer = setTimeout(() => void this.poll(), this.manager.options.pollIntervalMs);
      }
    }
  }

  /** Re-reads max players and the MOTD right away, e.g. after they were changed in the Settings tab. */
  async refreshInfo(): Promise<void> {
    const client = this.msmp;
    if (!client) return;
    await this.refreshBasics(client);
    if (this.isCurrent(client)) this.update();
  }

  /** Max players and MOTD for the overview; refreshed occasionally. */
  private async refreshBasics(client: MsmpClient): Promise<void> {
    const [max, motd] = await Promise.allSettled([
      client.call('minecraft:serversettings/max_players'),
      client.call('minecraft:serversettings/motd'),
    ]);
    if (!this.isCurrent(client)) return;
    const maxValue = max.status === 'fulfilled' ? unwrap(max.value, 'max') : undefined;
    const motdValue = motd.status === 'fulfilled' ? unwrap(motd.value, 'message') : undefined;
    if (Number.isInteger(maxValue)) this.summary.maxPlayers = maxValue as number;
    if (typeof motdValue === 'string') this.summary.motd = motdValue;
  }

  /** Applies a server/status result. Validates all of it first; returns false (and changes nothing) if malformed. */
  private applyStatus(raw: unknown): boolean {
    const status = parseStatus(raw);
    if (!status) return false;
    const wasStarted = this.summary.started;
    this.summary.started = Boolean(status.started);
    if (this.summary.started && !wasStarted && this.summary.upSince === null) this.summary.upSince = Date.now();
    if (!this.summary.started) this.summary.upSince = null;
    if (status.version) this.summary.version = status.version;

    const previous = new Map(this.summary.players.map((p) => [p.id ?? p.name, p]));
    const next: OnlinePlayer[] = [];
    for (const p of status.players) {
      const key = p.id ?? p.name ?? '';
      const known = previous.get(key);
      // Players already online when we first connect get joinedAt = null (unknown).
      next.push({ id: p.id, name: playerName(p), joinedAt: known ? known.joinedAt : this.summary.lastUpdate === null ? null : Date.now() });
    }
    this.summary.players = next;
    this.summary.lastUpdate = Date.now();
    return true;
  }

  private lastProtocolWarning = 0;

  /** Records a malformed server message as a warning event (at most one every 10 s). Never includes the raw content. */
  private protocolWarning(what: string, err: unknown): void {
    const now = Date.now();
    if (now - this.lastProtocolWarning < PROTOCOL_WARN_EVERY_MS) return;
    this.lastProtocolWarning = now;
    const detail = err instanceof MalformedMessage ? undefined : errorMessage(err);
    this.manager.addEvent(this, 'system', 'warn', `Ignored a malformed MSMP ${what}`, detail);
  }

  private onNotification(name: string, params: unknown): void {
    const player = () => toPlayer(notificationParam<unknown>(params, 'player'));
    const required = () => {
      const p = player();
      if (!p) throw new MalformedMessage('missing player');
      return p;
    };
    switch (name) {
      case 'players/joined': {
        const p = required();
        if (!this.summary.players.some((x) => (x.id ?? x.name) === (p.id ?? p.name))) {
          this.summary.players.push({ id: p.id, name: playerName(p), joinedAt: Date.now() });
        }
        this.manager.addEvent(this, 'msmp', 'success', `${playerName(p)} joined the game`);
        break;
      }
      case 'players/left': {
        const p = required();
        this.summary.players = this.summary.players.filter((x) => (x.id ?? x.name) !== (p.id ?? p.name));
        this.manager.addEvent(this, 'msmp', 'info', `${playerName(p)} left the game`);
        break;
      }
      case 'server/started':
        this.summary.started = true;
        this.summary.upSince = Date.now();
        this.manager.addEvent(this, 'msmp', 'success', 'Server started');
        break;
      case 'server/stopping':
        this.manager.addEvent(this, 'msmp', 'warn', 'Server is stopping');
        break;
      case 'server/saved':
        this.summary.lastSaveAt = Date.now();
        this.manager.addEvent(this, 'msmp', 'info', 'World saved');
        break;
      case 'server/status':
        if (!this.applyStatus(notificationParam<unknown>(params, 'status'))) throw new MalformedMessage('invalid status');
        break;
      case 'operators/added': {
        const op = notificationParam<{ player?: unknown } | null>(params, 'player');
        this.manager.addEvent(this, 'msmp', 'info', `${playerName(toPlayer(op?.player))} is now an operator`);
        break;
      }
      case 'operators/removed': {
        const op = notificationParam<{ player?: unknown } | null>(params, 'player');
        this.manager.addEvent(this, 'msmp', 'info', `${playerName(toPlayer(op?.player))} is no longer an operator`);
        break;
      }
      case 'allowlist/added':
        this.manager.addEvent(this, 'msmp', 'info', `${playerName(player())} added to the allowlist`);
        break;
      case 'allowlist/removed':
        this.manager.addEvent(this, 'msmp', 'info', `${playerName(player())} removed from the allowlist`);
        break;
      case 'bans/added': {
        const ban = notificationParam<{ player?: unknown; reason?: unknown } | null>(params, 'player');
        const reason = typeof ban?.reason === 'string' && ban.reason ? `: ${ban.reason}` : '';
        this.manager.addEvent(this, 'msmp', 'warn', `${playerName(toPlayer(ban?.player))} was banned${reason}`);
        break;
      }
      case 'bans/removed':
        this.manager.addEvent(this, 'msmp', 'info', `${playerName(player())} was unbanned`);
        break;
      case 'ip_bans/added': {
        const ban = notificationParam<{ ip?: unknown } | null>(params, 'player');
        this.manager.addEvent(this, 'msmp', 'warn', `IP ${typeof ban?.ip === 'string' ? ban.ip : '?'} was banned`);
        break;
      }
      case 'ip_bans/removed':
        const ip = notificationParam<unknown>(params, 'player');
        this.manager.addEvent(this, 'msmp', 'info', `IP ${typeof ip === 'string' ? ip : '?'} was unbanned`);
        break;
      case 'gamerules/updated': {
        const rule = notificationParam<{ key?: unknown; value?: unknown } | null>(params, 'gamerule');
        if (typeof rule?.key !== 'string') throw new MalformedMessage('invalid game rule');
        this.manager.addEvent(this, 'msmp', 'info', `Game rule ${rule.key} set to ${String(rule.value)}`);
        break;
      }
      case 'server/saving':
      case 'server/activity':
        return;
      default:
        this.manager.addEvent(this, 'msmp', 'info', name);
    }
    this.update();
  }

  /** Calls an MSMP method on this server, mapping failures to HTTP errors. */
  async call<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
    const client = this.msmp;
    if (!client?.connected) throw new HttpError(503, `${this.cfg.name} is not connected over MSMP`);
    try {
      return await client.call<T>(method, params);
    } catch (err) {
      throw new HttpError(502, `${method}: ${this.safe(err)}`);
    }
  }

  // ---------- RCON ----------

  /** Returns the authenticated RCON client, connecting first if needed. Concurrent callers share one attempt. */
  private ensureRcon(): Promise<RconClient | null> {
    if (this.rcon?.connected) return Promise.resolve(this.rcon);
    this.rconConnecting ??= this.connectRcon().finally(() => {
      this.rconConnecting = null;
    });
    return this.rconConnecting;
  }

  private async connectRcon(): Promise<RconClient | null> {
    if (this.stopped || !this.cfg.rcon.enabled) return null;
    if (this.rconRetry) {
      clearTimeout(this.rconRetry);
      this.rconRetry = null;
    }
    this.rcon?.close(); // a superseded client (it isn't connected, or we wouldn't be here)
    const client = new RconClient({ host: this.cfg.host, port: this.cfg.rcon.port, password: this.cfg.rcon.password });
    this.rcon = client;
    // Events from a client we have since replaced or closed are ignored.
    const current = () => !this.stopped && this.rcon === client;
    client.on('close', () => {
      if (!current()) return;
      this.summary.rcon.connected = false;
      this.summary.rcon.error = 'Connection lost';
      this.manager.addEvent(this, 'system', 'warn', 'RCON connection lost, retrying');
      this.update();
      this.scheduleRconReconnect();
    });
    try {
      await client.connect();
    } catch (err) {
      client.close();
      if (!current()) return null;
      this.summary.rcon.connected = false;
      this.summary.rcon.error = this.safe(err);
      this.update();
      // Wrong password: don't hammer the server, retry slowly.
      if (err instanceof RconError && err.kind === 'auth') this.rconBackoff = RECONNECT_MAX_MS;
      this.scheduleRconReconnect();
      return null;
    }
    if (!current()) {
      client.close();
      return null;
    }
    this.rconBackoff = this.manager.options.reconnectMinMs;
    this.summary.rcon.connected = true;
    this.summary.rcon.error = null;
    this.update();
    return client;
  }

  private scheduleRconReconnect(): void {
    if (this.stopped) return;
    if (this.rconRetry) clearTimeout(this.rconRetry);
    this.rconRetry = setTimeout(() => {
      this.rconRetry = null;
      void this.ensureRcon();
    }, this.rconBackoff);
    this.rconBackoff = Math.min(this.rconBackoff * 2, RECONNECT_MAX_MS);
  }

  async rconCommand(command: string): Promise<string> {
    if (!this.cfg.rcon.enabled) throw new HttpError(400, 'RCON is not set up for this server');
    const client = await this.ensureRcon();
    if (!client) throw new HttpError(503, `RCON: ${this.summary.rcon.error ?? 'not connected'}`);
    try {
      const output = this.redact(await client.command(command));
      this.manager.addEvent(this, 'rcon', 'info', `> ${command.replace(/^\//, '')}`, output);
      return output;
    } catch (err) {
      const status = err instanceof RconError && err.kind === 'input' ? 400 : 502;
      throw new HttpError(status, `RCON: ${this.safe(err)}`);
    }
  }

  // ---------- health ----------

  private computeHealth(): { health: Health; reason: string } {
    const s = this.summary;
    if (!s.msmp.connected) {
      if (s.health === 'auth_error') return { health: 'auth_error', reason: s.msmp.error ?? 'Authentication failed' };
      return { health: 'offline', reason: s.msmp.error ?? 'Not connected' };
    }
    // Without a fresh status, everything below may be out of date: that comes first.
    if (s.msmp.error || s.msmp.pingMs === null) return { health: 'degraded', reason: s.msmp.error ?? 'Waiting for the first status reply' };
    if (!s.started) return { health: 'starting', reason: 'Server is starting' };
    if (s.rcon.enabled && !s.rcon.connected) return { health: 'degraded', reason: `RCON unreachable${s.rcon.error ? `: ${s.rcon.error}` : ''}` };
    if (s.msmp.pingMs > this.manager.options.degradedPingMs) return { health: 'degraded', reason: `Slow MSMP responses (${s.msmp.pingMs} ms)` };
    if (s.players.length === 0) return { health: 'idle', reason: 'No players online' };
    return { health: 'healthy', reason: `${s.players.length} player${s.players.length === 1 ? '' : 's'} online` };
  }

  update(): void {
    if (this.stopped) return;
    const { health, reason } = this.computeHealth();
    this.summary.health = health;
    this.summary.healthReason = reason;
    this.manager.publish(this);
  }
}

export type { ServerConnection };

export class Manager {
  readonly options: ManagerOptions;
  private connections = new Map<string, ServerConnection>();
  private events: ServerEvent[] = [];
  private eventBytes = 0;
  private nextEventId = 1;
  private listeners = new Set<Listener>();

  constructor(options: Partial<ManagerOptions> = {}) {
    this.options = { pollIntervalMs: config.pollIntervalMs, degradedPingMs: config.degradedPingMs, reconnectMinMs: 5000, ...options };
  }

  /** True while `conn` is the live connection for its server (not removed, not replaced). */
  private owns(conn: ServerConnection): boolean {
    return this.connections.get(conn.cfg.id) === conn;
  }

  /** Sends a connection's summary to the UI, unless that connection has since been removed or replaced. */
  publish(conn: ServerConnection): void {
    if (this.owns(conn)) this.broadcast({ type: 'server', server: conn.summary });
  }

  start(servers: StoredServer[]): void {
    for (const s of servers) this.add(s);
  }

  add(cfg: StoredServer): void {
    const conn = new ServerConnection(cfg, this);
    this.connections.set(cfg.id, conn);
    conn.start();
    this.broadcast({ type: 'server', server: conn.summary });
  }

  /** Restarts the connection with a new config (after an edit). */
  replace(cfg: StoredServer): void {
    this.connections.get(cfg.id)?.stop();
    this.add(cfg);
  }

  remove(id: string): void {
    this.connections.get(id)?.stop();
    this.connections.delete(id);
    this.events = this.events.filter((e) => e.serverId !== id);
    this.eventBytes = this.events.reduce((n, e) => n + eventSize(e), 0);
    this.broadcast({ type: 'removed', id });
  }

  stopAll(): void {
    for (const c of this.connections.values()) c.stop();
  }

  get(id: string): ServerConnection {
    const c = this.connections.get(id);
    if (!c) throw new HttpError(404, 'Server not found');
    return c;
  }

  summaries(): ServerSummary[] {
    return [...this.connections.values()].map((c) => c.summary).sort((a, b) => a.name.localeCompare(b.name));
  }

  /** The newest events (oldest first), at most `limit` of them and about `maxBytes` of text. */
  recentEvents(serverId?: string, limit = 200, maxBytes = MAX_SNAPSHOT_BYTES): ServerEvent[] {
    const out: ServerEvent[] = [];
    let bytes = 0;
    for (let i = this.events.length - 1; i >= 0 && out.length < limit; i--) {
      const e = this.events[i]!;
      if (serverId && e.serverId !== serverId) continue;
      bytes += eventSize(e);
      if (bytes > maxBytes) break;
      out.push(e);
    }
    return out.reverse();
  }

  addEvent(conn: ServerConnection, source: EventOrigin, level: EventLevel, text: string, detail?: string): void {
    // A stopped connection's late results must not show up for a removed (or replaced) server.
    if (!this.owns(conn)) return;
    let kept = detail;
    if (kept !== undefined && kept.length > MAX_EVENT_DETAIL) kept = `${kept.slice(0, MAX_EVENT_DETAIL)}\n[Truncated in the event history]`;
    const event: ServerEvent = {
      id: this.nextEventId++,
      ts: Date.now(),
      serverId: conn.cfg.id,
      serverName: conn.cfg.name,
      source,
      level,
      text: conn.redact(cleanText(text, MAX_EVENT_TEXT)),
      ...(kept !== undefined ? { detail: conn.redact(kept) } : {}),
    };
    this.events.push(event);
    this.eventBytes += eventSize(event);
    while (this.events.length > MAX_EVENTS || this.eventBytes > MAX_EVENT_BYTES) {
      this.eventBytes -= eventSize(this.events.shift()!);
    }
    this.broadcast({ type: 'event', event });
  }

  get subscriberCount(): number {
    return this.listeners.size;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  broadcast(msg: StreamMessage): void {
    for (const l of this.listeners) {
      try {
        l(msg);
      } catch {
        // a broken listener must not stop the others
      }
    }
  }
}
