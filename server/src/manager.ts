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
import { errorMessage, HttpError } from './errors.js';
import { MsmpClient, MsmpError, notificationParam, unwrap } from './msmp.js';
import { RconClient, RconError } from './rcon.js';
import type { StoredServer } from './store.js';

const MAX_EVENTS = 500;
const RECONNECT_MIN_MS = 5000;
const RECONNECT_MAX_MS = 60000;
const SETTINGS_REFRESH_EVERY = 12; // polls

interface ServerState {
  started: boolean;
  players: Player[];
  version: { name: string; protocol: number } | null;
}

type Listener = (msg: StreamMessage) => void;

export function playerName(p: Player | undefined): string {
  return p?.name ?? p?.id ?? 'unknown player';
}

class ServerConnection {
  readonly summary: ServerSummary;
  private msmp: MsmpClient | null = null;
  private rcon: RconClient | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private msmpRetry: NodeJS.Timeout | null = null;
  private rconRetry: NodeJS.Timeout | null = null;
  private msmpBackoff = RECONNECT_MIN_MS;
  private rconBackoff = RECONNECT_MIN_MS;
  private polls = 0;
  private stopped = false;
  private everConnected = false;
  private polling = false;

  constructor(
    public cfg: StoredServer,
    private readonly manager: Manager,
  ) {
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
    if (this.cfg.rcon.enabled) void this.connectRcon();
  }

  stop(): void {
    this.stopped = true;
    for (const t of [this.pollTimer, this.msmpRetry, this.rconRetry]) if (t) clearTimeout(t);
    this.msmp?.close();
    this.rcon?.close();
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
    });
    this.msmp = client;
    client.on('notification', (name: string, params: unknown) => this.onNotification(name, params));
    client.on('close', (reason: string) => {
      if (this.stopped) return;
      this.summary.msmp.connected = false;
      this.summary.msmp.error = `Connection lost (${reason})`;
      this.summary.started = false;
      this.summary.upSince = null;
      this.summary.players = [];
      this.summary.lastUpdate = null;
      this.manager.addEvent(this, 'system', 'error', 'MSMP connection lost, retrying');
      this.update();
      this.scheduleMsmpReconnect();
    });

    try {
      await client.connect();
    } catch (err) {
      if (this.stopped) return;
      const kind = err instanceof MsmpError ? err.kind : 'network';
      const message = errorMessage(err);
      const changed = this.summary.msmp.error !== message;
      this.summary.msmp.connected = false;
      this.summary.msmp.error = message;
      this.summary.health = kind === 'auth' ? 'auth_error' : 'offline';
      if (changed && this.everConnected) this.manager.addEvent(this, 'system', 'error', `MSMP: ${message}`);
      this.update();
      this.scheduleMsmpReconnect();
      return;
    }

    this.msmpBackoff = RECONNECT_MIN_MS;
    this.summary.msmp.connected = true;
    this.summary.msmp.error = null;
    this.manager.addEvent(this, 'system', 'success', this.everConnected ? 'MSMP connection restored' : 'Connected over MSMP');
    this.everConnected = true;
    this.polls = 0;
    await this.poll();
  }

  private scheduleMsmpReconnect(): void {
    if (this.stopped) return;
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.msmpRetry = setTimeout(() => void this.connectMsmp(), this.msmpBackoff);
    this.msmpBackoff = Math.min(this.msmpBackoff * 2, RECONNECT_MAX_MS);
  }

  private async poll(): Promise<void> {
    if (this.stopped || !this.msmp?.connected || this.polling) return;
    this.polling = true;
    try {
      const t0 = performance.now();
      const status = unwrap<ServerState>(await this.msmp.call('minecraft:server/status'), 'status');
      this.summary.msmp.pingMs = Math.round(performance.now() - t0);
      this.applyStatus(status);
      if (this.polls % SETTINGS_REFRESH_EVERY === 0) await this.refreshBasics();
      this.polls++;
      this.update();
    } catch (err) {
      if (err instanceof MsmpError && err.kind === 'timeout') {
        this.summary.msmp.pingMs = null;
        this.summary.msmp.error = err.message;
        this.update();
      }
    } finally {
      this.polling = false;
      if (!this.stopped && this.msmp?.connected) {
        this.pollTimer = setTimeout(() => void this.poll(), config.pollIntervalMs);
      }
    }
  }

  /** Re-reads max players and the MOTD right away, e.g. after they were changed in the Settings tab. */
  async refreshInfo(): Promise<void> {
    await this.refreshBasics();
    this.update();
  }

  /** Max players and MOTD for the overview; refreshed occasionally. */
  private async refreshBasics(): Promise<void> {
    const client = this.msmp;
    if (!client) return;
    const [max, motd] = await Promise.allSettled([
      client.call('minecraft:serversettings/max_players'),
      client.call('minecraft:serversettings/motd'),
    ]);
    if (max.status === 'fulfilled') this.summary.maxPlayers = Number(unwrap(max.value, 'max'));
    if (motd.status === 'fulfilled') this.summary.motd = String(unwrap(motd.value, 'message') ?? '');
  }

  private applyStatus(status: ServerState | undefined): void {
    if (!status || typeof status !== 'object') return;
    const wasStarted = this.summary.started;
    this.summary.started = Boolean(status.started);
    if (this.summary.started && !wasStarted && this.summary.upSince === null) this.summary.upSince = Date.now();
    if (!this.summary.started) this.summary.upSince = null;
    if (status.version) this.summary.version = { name: String(status.version.name), protocol: Number(status.version.protocol) };

    const previous = new Map(this.summary.players.map((p) => [p.id ?? p.name, p]));
    const next: OnlinePlayer[] = [];
    for (const p of status.players ?? []) {
      const key = p.id ?? p.name ?? '';
      const known = previous.get(key);
      // Players already online when we first connect get joinedAt = null (unknown).
      next.push({ id: p.id, name: playerName(p), joinedAt: known ? known.joinedAt : this.summary.lastUpdate === null ? null : Date.now() });
    }
    this.summary.players = next;
    this.summary.lastUpdate = Date.now();
  }

  private onNotification(name: string, params: unknown): void {
    const player = () => notificationParam<Player>(params, 'player');
    switch (name) {
      case 'players/joined': {
        const p = player();
        if (p && !this.summary.players.some((x) => (x.id ?? x.name) === (p.id ?? p.name))) {
          this.summary.players.push({ id: p.id, name: playerName(p), joinedAt: Date.now() });
        }
        this.manager.addEvent(this, 'msmp', 'success', `${playerName(p)} joined the game`);
        break;
      }
      case 'players/left': {
        const p = player();
        this.summary.players = this.summary.players.filter((x) => (x.id ?? x.name) !== (p?.id ?? p?.name));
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
        this.applyStatus(notificationParam<ServerState>(params, 'status'));
        break;
      case 'operators/added': {
        const op = notificationParam<{ player?: Player }>(params, 'player');
        this.manager.addEvent(this, 'msmp', 'info', `${playerName(op?.player)} is now an operator`);
        break;
      }
      case 'operators/removed': {
        const op = notificationParam<{ player?: Player }>(params, 'player');
        this.manager.addEvent(this, 'msmp', 'info', `${playerName(op?.player)} is no longer an operator`);
        break;
      }
      case 'allowlist/added':
        this.manager.addEvent(this, 'msmp', 'info', `${playerName(player())} added to the allowlist`);
        break;
      case 'allowlist/removed':
        this.manager.addEvent(this, 'msmp', 'info', `${playerName(player())} removed from the allowlist`);
        break;
      case 'bans/added': {
        const ban = notificationParam<{ player?: Player; reason?: string }>(params, 'player');
        this.manager.addEvent(this, 'msmp', 'warn', `${playerName(ban?.player)} was banned${ban?.reason ? `: ${ban.reason}` : ''}`);
        break;
      }
      case 'bans/removed':
        this.manager.addEvent(this, 'msmp', 'info', `${playerName(player())} was unbanned`);
        break;
      case 'ip_bans/added': {
        const ban = notificationParam<{ ip?: string }>(params, 'player');
        this.manager.addEvent(this, 'msmp', 'warn', `IP ${ban?.ip ?? ''} was banned`);
        break;
      }
      case 'ip_bans/removed':
        this.manager.addEvent(this, 'msmp', 'info', `IP ${String(notificationParam<string>(params, 'player') ?? '')} was unbanned`);
        break;
      case 'gamerules/updated': {
        const rule = notificationParam<{ key?: string; value?: unknown }>(params, 'gamerule');
        this.manager.addEvent(this, 'msmp', 'info', `Game rule ${rule?.key ?? '?'} set to ${String(rule?.value)}`);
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
      throw new HttpError(502, `${method}: ${errorMessage(err)}`);
    }
  }

  // ---------- RCON ----------

  private async connectRcon(): Promise<void> {
    if (this.stopped || !this.cfg.rcon.enabled) return;
    const client = new RconClient({ host: this.cfg.host, port: this.cfg.rcon.port, password: this.cfg.rcon.password });
    this.rcon = client;
    client.on('close', () => {
      if (this.stopped) return;
      this.summary.rcon.connected = false;
      this.summary.rcon.error = 'Connection lost';
      this.manager.addEvent(this, 'system', 'warn', 'RCON connection lost, retrying');
      this.update();
      this.scheduleRconReconnect();
    });
    try {
      await client.connect();
      this.rconBackoff = RECONNECT_MIN_MS;
      this.summary.rcon.connected = true;
      this.summary.rcon.error = null;
      this.update();
    } catch (err) {
      if (this.stopped) return;
      this.summary.rcon.connected = false;
      this.summary.rcon.error = errorMessage(err);
      this.update();
      // Wrong password: don't hammer the server, retry slowly.
      if (err instanceof RconError && err.kind === 'auth') this.rconBackoff = RECONNECT_MAX_MS;
      this.scheduleRconReconnect();
    }
  }

  private scheduleRconReconnect(): void {
    if (this.stopped) return;
    if (this.rconRetry) clearTimeout(this.rconRetry);
    this.rconRetry = setTimeout(() => void this.connectRcon(), this.rconBackoff);
    this.rconBackoff = Math.min(this.rconBackoff * 2, RECONNECT_MAX_MS);
  }

  async rconCommand(command: string): Promise<string> {
    if (!this.cfg.rcon.enabled) throw new HttpError(400, 'RCON is not set up for this server');
    if (!this.rcon?.connected) {
      if (this.rconRetry) clearTimeout(this.rconRetry);
      await this.connectRcon();
      if (!this.rcon?.connected) throw new HttpError(503, `RCON: ${this.summary.rcon.error ?? 'not connected'}`);
    }
    try {
      const output = await this.rcon.command(command);
      this.manager.addEvent(this, 'rcon', 'info', `> ${command.replace(/^\//, '')}`, output);
      return output;
    } catch (err) {
      const status = err instanceof RconError && err.kind === 'input' ? 400 : 502;
      throw new HttpError(status, `RCON: ${errorMessage(err)}`);
    }
  }

  // ---------- health ----------

  private computeHealth(): { health: Health; reason: string } {
    const s = this.summary;
    if (!s.msmp.connected) {
      if (s.health === 'auth_error') return { health: 'auth_error', reason: s.msmp.error ?? 'Authentication failed' };
      return { health: 'offline', reason: s.msmp.error ?? 'Not connected' };
    }
    if (!s.started) return { health: 'starting', reason: 'Server is starting' };
    if (s.msmp.pingMs === null) return { health: 'degraded', reason: s.msmp.error ?? 'Status request timed out' };
    if (s.rcon.enabled && !s.rcon.connected) return { health: 'degraded', reason: `RCON unreachable${s.rcon.error ? `: ${s.rcon.error}` : ''}` };
    if (s.msmp.pingMs > config.degradedPingMs) return { health: 'degraded', reason: `Slow MSMP responses (${s.msmp.pingMs} ms)` };
    if (s.players.length === 0) return { health: 'idle', reason: 'No players online' };
    return { health: 'healthy', reason: `${s.players.length} player${s.players.length === 1 ? '' : 's'} online` };
  }

  update(): void {
    const { health, reason } = this.computeHealth();
    this.summary.health = health;
    this.summary.healthReason = reason;
    this.manager.broadcast({ type: 'server', server: this.summary });
  }
}

export type { ServerConnection };

export class Manager {
  private connections = new Map<string, ServerConnection>();
  private events: ServerEvent[] = [];
  private nextEventId = 1;
  private listeners = new Set<Listener>();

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

  recentEvents(serverId?: string, limit = 200): ServerEvent[] {
    const list = serverId ? this.events.filter((e) => e.serverId === serverId) : this.events;
    return list.slice(-limit);
  }

  addEvent(conn: ServerConnection, source: EventOrigin, level: EventLevel, text: string, detail?: string): void {
    const event: ServerEvent = {
      id: this.nextEventId++,
      ts: Date.now(),
      serverId: conn.cfg.id,
      serverName: conn.cfg.name,
      source,
      level,
      text,
      ...(detail !== undefined ? { detail } : {}),
    };
    this.events.push(event);
    if (this.events.length > MAX_EVENTS) this.events.splice(0, this.events.length - MAX_EVENTS);
    this.broadcast({ type: 'event', event });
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
