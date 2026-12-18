import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type {
  AccessListName,
  AccessLists,
  ConnectionTestResult,
  GameRule,
  IpBan,
  Operator,
  Player,
  ServerConfigInput,
  SettingValue,
  Settings,
  StreamMessage,
  UserBan,
  VersionInfo,
} from '@mcconsole/shared';
import net from 'node:net';
import { performance } from 'node:perf_hooks';
import { SESSION_COOKIE, type Auth } from './auth.js';
import { config } from './config.js';
import { cleanText, errorMessage, HttpError, redact } from './errors.js';
import { parseStatus, toPlayer, type Manager } from './manager.js';
import { MsmpClient, MsmpError, unwrap } from './msmp.js';
import { RconClient } from './rcon.js';
import { buildConfig, toView, type ServerStore } from './store.js';
import { body, bool, int, text } from './validate.js';

type SettingType = 'boolean' | 'integer' | 'string' | 'difficulty' | 'game_mode';

const INT_MAX = 2147483647;

/** MSMP minecraft:serversettings/* keys: value type, the name of the getter's result and, for numbers, the range. */
const SETTINGS: Record<string, { type: SettingType; result: string; min?: number; max?: number }> = {
  motd: { type: 'string', result: 'message' },
  max_players: { type: 'integer', result: 'max' },
  difficulty: { type: 'difficulty', result: 'difficulty' },
  game_mode: { type: 'game_mode', result: 'mode' },
  force_game_mode: { type: 'boolean', result: 'forced' },
  allow_flight: { type: 'boolean', result: 'allowed' },
  view_distance: { type: 'integer', result: 'distance', min: 2, max: 32 },
  simulation_distance: { type: 'integer', result: 'distance', min: 2, max: 32 },
  spawn_protection_radius: { type: 'integer', result: 'radius' },
  pause_when_empty_seconds: { type: 'integer', result: 'seconds' },
  entity_broadcast_range: { type: 'integer', result: 'percentage_points', min: 10, max: 1000 },
  autosave: { type: 'boolean', result: 'enabled' },
  player_idle_timeout: { type: 'integer', result: 'seconds' },
  operator_user_permission_level: { type: 'integer', result: 'level', min: 0, max: 4 },
  use_allowlist: { type: 'boolean', result: 'used' },
  enforce_allowlist: { type: 'boolean', result: 'enforced' },
  hide_online_players: { type: 'boolean', result: 'hidden' },
  accept_transfers: { type: 'boolean', result: 'accepted' },
  status_replies: { type: 'boolean', result: 'enabled' },
  status_heartbeat_interval: { type: 'integer', result: 'seconds' },
};

const DIFFICULTIES = ['peaceful', 'easy', 'normal', 'hard'];
const GAME_MODES = ['survival', 'creative', 'adventure', 'spectator'];
const PLAYER_NAME_RE = /^[A-Za-z0-9_]{1,16}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GAME_RULE_RE = /^[A-Za-z0-9_:.-]{1,128}$/;
const BAN_SOURCE = 'MC Console';

/** Checks a new setting value against the setting's type and range. */
function checkSetting(key: string, value: unknown): SettingValue {
  const def = SETTINGS[key];
  if (!def) throw new HttpError(400, `Unknown setting ${key}`);
  switch (def.type) {
    case 'boolean':
      return bool(value, key);
    case 'integer':
      return int(value, key, def.min ?? 0, def.max ?? INT_MAX);
    case 'difficulty':
    case 'game_mode': {
      const allowed = def.type === 'difficulty' ? DIFFICULTIES : GAME_MODES;
      if (typeof value !== 'string' || !allowed.includes(value)) throw new HttpError(400, `${key} must be one of ${allowed.join(', ')}`);
      return value;
    }
    default:
      return text(value, key, 256);
  }
}

/** True if a value the server sent for a setting has the setting's type. */
function validSetting(key: string, value: unknown): value is SettingValue {
  switch (SETTINGS[key]?.type) {
    case 'boolean':
      return typeof value === 'boolean';
    case 'integer':
      return Number.isInteger(value);
    case undefined:
      return false;
    default:
      return typeof value === 'string';
  }
}

/** A game rule from the server, or null if malformed. Before API 2.0.0 values were strings: normalize them. */
function normalizeRule(raw: unknown): GameRule | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as { key?: unknown; type?: unknown; value?: unknown };
  if (typeof r.key !== 'string' || !r.key) return null;
  let value = r.value;
  if (value === 'true' || value === 'false') value = value === 'true';
  else if (typeof value === 'string' && /^-?\d+$/.test(value)) value = Number(value);
  if (typeof value !== 'boolean' && !Number.isSafeInteger(value)) return null;
  return { key: r.key, type: typeof value === 'boolean' ? 'boolean' : 'integer', value: value as boolean | number };
}

/** A list from an MSMP reply: entries that don't parse are dropped; anything but a list is an error. */
function replyList<T>(value: unknown, what: string, parse: (entry: unknown) => T | undefined): T[] {
  if (!Array.isArray(value)) throw new HttpError(502, `The server sent an invalid ${what}`);
  return value.map(parse).filter((x): x is T => x !== undefined);
}

const optionalText = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
const withText = <T extends object>(base: T, extra: Record<string, unknown>): T => {
  for (const [k, v] of Object.entries(extra)) if (typeof v === 'string' && v) (base as Record<string, unknown>)[k] = v;
  return base;
};

function parseOperator(raw: unknown): Operator | undefined {
  const o = (raw ?? {}) as { player?: unknown; permissionLevel?: unknown; bypassesPlayerLimit?: unknown };
  const player = toPlayer(o.player);
  if (!player) return undefined;
  return {
    player,
    ...(Number.isInteger(o.permissionLevel) ? { permissionLevel: o.permissionLevel as number } : {}),
    ...(typeof o.bypassesPlayerLimit === 'boolean' ? { bypassesPlayerLimit: o.bypassesPlayerLimit } : {}),
  };
}

function parseUserBan(raw: unknown): UserBan | undefined {
  const b = (raw ?? {}) as { player?: unknown; reason?: unknown; source?: unknown; expires?: unknown };
  const player = toPlayer(b.player);
  return player ? withText<UserBan>({ player }, { reason: b.reason, source: b.source, expires: b.expires }) : undefined;
}

function parseIpBan(raw: unknown): IpBan | undefined {
  const b = (raw ?? {}) as { ip?: unknown; reason?: unknown; source?: unknown; expires?: unknown };
  const ip = optionalText(b.ip);
  return ip ? withText<IpBan>({ ip }, { reason: b.reason, source: b.source, expires: b.expires }) : undefined;
}

function playerRef(raw: unknown): Player {
  const b = body(raw);
  const id = text(b.id, 'Player id', 64);
  const name = text(b.name, 'Player name', 64).trim();
  if (UUID_RE.test(id)) return { id, ...(name ? { name } : {}) };
  if (!PLAYER_NAME_RE.test(name)) throw new HttpError(400, 'Enter a valid player name (letters, digits, _; max 16)');
  return { name };
}

function message(value: unknown, max = 512): { literal: string } {
  const literal = text(value, 'Message', 4096).trim();
  if (!literal) throw new HttpError(400, 'Message is empty');
  if (literal.length > max) throw new HttpError(400, `Message too long (max ${max} characters)`);
  return { literal };
}

/** Unsent stream data above which a reader counts as stalled and is dropped (it reconnects with a snapshot). */
const MAX_STREAM_BACKLOG = 4 * 1024 * 1024;
const STREAM_PING_MS = 25000;

/** The open /api/stream responses, so logout and shutdown can end them. */
class Streams {
  private open = new Set<{ token: string; end: () => void }>();
  closing = false;

  add(entry: { token: string; end: () => void }): () => void {
    this.open.add(entry);
    return () => this.open.delete(entry);
  }

  endSession(token: string): void {
    for (const s of [...this.open]) if (s.token === token) s.end();
  }

  endAll(): void {
    this.closing = true;
    for (const s of [...this.open]) s.end();
  }
}

export function registerRoutes(app: FastifyInstance, deps: { auth: Auth; store: ServerStore; manager: Manager; version: string | null }): void {
  const { auth } = deps;
  const streams = new Streams();
  // Open streams would keep the HTTP server from closing: end them first.
  app.addHook('preClose', async () => streams.endAll());

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message });
    const status = (err as { statusCode?: number }).statusCode;
    if (status && status >= 400 && status < 500) return reply.code(status).send({ error: errorMessage(err) });
    req.log.error(err);
    return reply.code(500).send({ error: 'Internal error' });
  });

  app.get('/api/health', async () => ({ ok: true }));

  // ---------- session ----------
  app.post('/api/auth/login', async (req, reply) => {
    const b = body(req.body);
    const field = (v: unknown) => (typeof v === 'string' ? v : '');
    // req.ip is the peer address unless TRUST_PROXY names proxies allowed to set X-Forwarded-For.
    const result = await auth.login(req.ip, field(b.username), field(b.password));
    if (result === 'limited') throw new HttpError(429, 'Too many failed attempts. Try again in 15 minutes.');
    if (result === 'busy') throw new HttpError(429, 'Too many login attempts right now. Try again in a moment.');
    if (result === 'wrong') throw new HttpError(401, 'Wrong username or password');
    const { token, maxAgeSeconds } = auth.issueToken();
    reply.setCookie(SESSION_COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'strict',
      secure: config.cookieSecure,
      maxAge: maxAgeSeconds,
    });
    return { username: config.adminUsername };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) {
      auth.revoke(token);
      streams.endSession(token);
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  // Everything else needs a session. The check is a hook of this plugin, so it runs for every route
  // registered inside it, however the request spelled the URL (the router decodes it, req.url doesn't).
  void app.register(async (api) => {
    api.addHook('onRequest', async (req: FastifyRequest, reply: FastifyReply) => {
      if (!auth.verifyToken(req.cookies[SESSION_COOKIE])) {
        return reply.code(401).send({ error: 'Not logged in' });
      }
      // CSRF: cross-site forms can't set custom headers.
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.headers['x-mcconsole'] !== '1') {
        return reply.code(403).send({ error: 'Missing x-mcconsole header' });
      }
    });
    protectedRoutes(api, { ...deps, streams });
  });
}

function protectedRoutes(app: FastifyInstance, deps: { auth: Auth; store: ServerStore; manager: Manager; version: string | null; streams: Streams }): void {
  const { auth, store, manager, version, streams } = deps;

  app.get('/api/auth/me', async () => ({ username: config.adminUsername }));
  // Behind the login like the rest: the version would tell strangers which known bugs to try.
  app.get('/api/version', async (): Promise<VersionInfo> => ({ version }));

  // ---------- live stream (server-sent events) ----------
  // The stream lives only as long as its session: it ends at expiry, on logout and on shutdown. The browser then
  // reconnects; with a valid session it gets a fresh snapshot, otherwise a 401 that shows the login page.
  app.get('/api/stream', (req, reply) => {
    const token = req.cookies[SESSION_COOKIE] ?? '';
    const expiresAt = auth.expiresAt(token);
    if (expiresAt === null) {
      void reply.code(401).send({ error: 'Not logged in' });
      return;
    }
    if (streams.closing) {
      void reply.code(503).send({ error: 'Shutting down' });
      return;
    }
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    let ended = false;
    let unsubscribe = () => {};
    let forget = () => {};
    const end = () => {
      if (ended) return;
      ended = true;
      clearInterval(ping);
      clearTimeout(expiry);
      unsubscribe();
      forget();
      if (!res.writableEnded) res.end();
    };
    const write = (chunk: string) => {
      if (ended) return;
      // A reader that can't keep up is dropped rather than buffered without limit.
      if (res.writableLength > MAX_STREAM_BACKLOG) end();
      else res.write(chunk);
    };
    const ping = setInterval(() => (auth.verifyToken(token) ? write(': ping\n\n') : end()), STREAM_PING_MS);
    const expiry = setTimeout(end, Math.min(Math.max(expiresAt - Date.now(), 0), 2 ** 31 - 1));
    forget = streams.add({ token, end });
    req.raw.on('close', end);
    write(`data: ${JSON.stringify({ type: 'snapshot', servers: manager.summaries(), events: manager.recentEvents(undefined, 300) } satisfies StreamMessage)}\n\n`);
    unsubscribe = manager.subscribe((msg) => write(`data: ${JSON.stringify(msg)}\n\n`));
  });

  // ---------- server configs ----------
  app.get('/api/servers', async () => manager.summaries());

  app.post('/api/servers', async (req, reply) => {
    const cfg = buildConfig(body(req.body) as Partial<ServerConfigInput>);
    store.add(cfg);
    manager.add(cfg);
    reply.code(201);
    return toView(cfg);
  });

  app.get<{ Params: { id: string } }>('/api/servers/:id/config', async (req) => toView(store.get(req.params.id)));

  app.put<{ Params: { id: string } }>('/api/servers/:id', async (req) => {
    const cfg = buildConfig(body(req.body) as Partial<ServerConfigInput>, store.get(req.params.id));
    store.replace(cfg);
    manager.replace(cfg);
    return toView(cfg);
  });

  app.delete<{ Params: { id: string } }>('/api/servers/:id', async (req) => {
    store.remove(req.params.id);
    manager.remove(req.params.id);
    return { ok: true };
  });

  /** Tries both connections without saving. With `id`, blank secrets fall back to the stored ones. */
  app.post('/api/servers/test', async (req): Promise<ConnectionTestResult> => {
    const b = body(req.body);
    const id = text(b.id, 'id', 64);
    const cfg = buildConfig(b as Partial<ServerConfigInput>, id ? store.get(id) : undefined);
    // Error text can come from the peer: never echo the secrets back.
    const safe = (err: unknown) => redact(cleanText(errorMessage(err)), [cfg.msmp.secret, cfg.rcon.password]);
    const result: ConnectionTestResult = { msmp: { ok: false }, rcon: { ok: false, skipped: !cfg.rcon.enabled } };

    const msmp = new MsmpClient({
      host: cfg.host,
      port: cfg.msmp.port,
      secret: cfg.msmp.secret,
      tls: cfg.msmp.tls,
      tlsInsecure: cfg.msmp.tlsInsecure,
      tlsFingerprint: cfg.msmp.fingerprint ?? null,
    });
    try {
      await msmp.connect();
      const t0 = performance.now();
      const status = parseStatus(unwrap(await msmp.call('minecraft:server/status'), 'status'));
      if (!status) throw new MsmpError('The server sent an invalid status', 'protocol');
      result.msmp.pingMs = Math.round(performance.now() - t0);
      result.msmp.started = status.started;
      result.msmp.version = status.version?.name;
      result.msmp.players = status.players.length;
      try {
        const max = unwrap(await msmp.call('minecraft:serversettings/max_players'), 'max');
        if (Number.isInteger(max)) result.msmp.maxPlayers = max as number;
      } catch {
        // optional
      }
      result.msmp.ok = true;
    } catch (err) {
      result.msmp.error = safe(err);
      if (err instanceof MsmpError && err.certificate) result.msmp.certificate = err.certificate;
    } finally {
      msmp.close();
    }

    if (cfg.rcon.enabled) {
      const rcon = new RconClient({ host: cfg.host, port: cfg.rcon.port, password: cfg.rcon.password });
      try {
        const t0 = performance.now();
        await rcon.connect();
        result.rcon.pingMs = Math.round(performance.now() - t0);
        result.rcon.ok = true;
      } catch (err) {
        result.rcon.error = safe(err);
      } finally {
        rcon.close();
      }
    }
    return result;
  });

  // ---------- events ----------
  app.get<{ Querystring: { serverId?: string; limit?: string } }>('/api/events', async (req) =>
    manager.recentEvents(req.query.serverId, Math.min(Number(req.query.limit) || 200, 500)),
  );

  // ---------- per-server actions ----------
  type IdReq = FastifyRequest<{ Params: { id: string } }>;
  const conn = (req: IdReq) => manager.get(req.params.id);

  app.get<{ Params: { id: string } }>('/api/servers/:id', async (req) => conn(req).summary);

  app.post<{ Params: { id: string } }>('/api/servers/:id/save', async (req) => {
    const flush = bool(body(req.body).flush, 'flush', false);
    await conn(req).call('minecraft:server/save', [flush]);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/servers/:id/stop', async (req) => {
    await conn(req).call('minecraft:server/stop');
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/servers/:id/message', async (req) => {
    const b = body(req.body);
    const msg = message(b.message);
    const overlay = bool(b.overlay, 'overlay', false);
    await conn(req).call('minecraft:server/system_message', [{ message: msg, overlay }]);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/servers/:id/players/kick', async (req) => {
    const b = body(req.body);
    if (!Array.isArray(b.players) || b.players.length > 200) throw new HttpError(400, 'players must be a list (max 200)');
    const players = b.players.map(playerRef);
    if (players.length === 0) throw new HttpError(400, 'No players given');
    const msg = text(b.message, 'Message', 4096).trim() ? message(b.message, 256) : undefined;
    await conn(req).call('minecraft:players/kick', [players.map((player) => ({ player, ...(msg ? { message: msg } : {}) }))]);
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/servers/:id/rcon', async (req) => {
    const command = text(body(req.body).command, 'command', 4096);
    const output = await conn(req).rconCommand(command);
    return { output };
  });

  // ---------- settings ----------
  app.get<{ Params: { id: string } }>('/api/servers/:id/settings', async (req) => {
    const c = conn(req);
    const keys = Object.keys(SETTINGS);
    const results = await Promise.allSettled(keys.map((k) => c.call(`minecraft:serversettings/${k}`)));
    const settings: Settings = {};
    const unavailable: string[] = [];
    results.forEach((r, i) => {
      const key = keys[i]!;
      const value = r.status === 'fulfilled' ? unwrap(r.value, SETTINGS[key]!.result) : undefined;
      if (validSetting(key, value)) settings[key] = value;
      else unavailable.push(key);
    });
    if (unavailable.length === keys.length) throw new HttpError(502, 'The server returned no settings');
    return { settings, unavailable };
  });

  app.put<{ Params: { id: string } }>('/api/servers/:id/settings', async (req) => {
    const c = conn(req);
    const changes = Object.entries(body(req.body)).map(([k, v]) => [k, checkSetting(k, v)] as const);
    const applied: Settings = {};
    for (const [key, value] of changes) {
      const already = Object.keys(applied).length ? ` (already applied: ${Object.keys(applied).join(', ')})` : '';
      let answer: unknown;
      try {
        answer = unwrap(await c.call(`minecraft:serversettings/${key}/set`, [value]), SETTINGS[key]!.result);
      } catch (err) {
        throw new HttpError(502, `Could not set ${key}: ${errorMessage(err)}${already}`);
      }
      if (!validSetting(key, answer)) throw new HttpError(502, `The server answered the change of ${key} with an invalid value${already}`);
      applied[key] = answer;
    }
    // The overview shows these two; update it now instead of at the next periodic refresh.
    if ('motd' in applied || 'max_players' in applied) await c.refreshInfo();
    return { settings: applied };
  });

  // ---------- game rules ----------
  app.get<{ Params: { id: string } }>('/api/servers/:id/gamerules', async (req) => {
    const rules = replyList(unwrap(await conn(req).call('minecraft:gamerules'), 'gamerules'), 'game rule list', (r) => normalizeRule(r) ?? undefined);
    return rules.sort((a, b) => a.key.localeCompare(b.key));
  });

  app.put<{ Params: { id: string } }>('/api/servers/:id/gamerules', async (req) => {
    const b = body(req.body);
    const key = text(b.key, 'Game rule key', 128);
    if (!GAME_RULE_RE.test(key)) throw new HttpError(400, 'Game rule key is required (letters, digits, _ : . -)');
    if (typeof b.value !== 'boolean' && !Number.isSafeInteger(b.value)) throw new HttpError(400, 'Value must be true/false or a whole number');
    const rule = normalizeRule(unwrap(await conn(req).call('minecraft:gamerules/update', [{ key, value: b.value }]), 'gamerule'));
    if (!rule) throw new HttpError(502, 'The server answered with an invalid game rule');
    return rule;
  });

  // ---------- access lists ----------
  // The players tab needs only the operators: fetched on their own, a failing ban list can't hide them.
  app.get<{ Params: { id: string } }>('/api/servers/:id/operators', async (req) => {
    const operators = await conn(req).call('minecraft:operators');
    return replyList(unwrap(operators, 'operators'), 'operator list', parseOperator);
  });

  app.get<{ Params: { id: string } }>('/api/servers/:id/access', async (req) => {
    const c = conn(req);
    const [allowlist, operators, bans, ipBans] = await Promise.all([
      c.call('minecraft:allowlist'),
      c.call('minecraft:operators'),
      c.call('minecraft:bans'),
      c.call('minecraft:ip_bans'),
    ]);
    const lists: AccessLists = {
      allowlist: replyList(unwrap(allowlist, 'allowlist'), 'allowlist', toPlayer),
      operators: replyList(unwrap(operators, 'operators'), 'operator list', parseOperator),
      bans: replyList(unwrap(bans, 'banlist'), 'ban list', parseUserBan),
      ipBans: replyList(unwrap(ipBans, 'banlist'), 'IP ban list', parseIpBan),
    };
    return lists;
  });

  app.post<{ Params: { id: string; list: AccessListName; action: 'add' | 'remove' } }>(
    '/api/servers/:id/access/:list/:action',
    async (req) => {
      const { list, action } = req.params;
      if (action !== 'add' && action !== 'remove') throw new HttpError(404, 'Unknown action');
      const b = body(req.body);
      const reason = text(b.reason, 'Reason', 1024).trim().slice(0, 256) || undefined;
      const c = conn(req);
      let entry: unknown;
      switch (list) {
        case 'allowlist':
          entry = playerRef(b);
          break;
        case 'operators': {
          const player = playerRef(b);
          if (action === 'remove') entry = player;
          else entry = { player, permissionLevel: b.permissionLevel === undefined ? 4 : int(b.permissionLevel, 'Permission level', 1, 4) };
          break;
        }
        case 'bans': {
          const player = playerRef(b);
          entry = action === 'remove' ? player : { player, source: BAN_SOURCE, ...(reason ? { reason } : {}) };
          break;
        }
        case 'ip_bans': {
          const ip = text(b.ip, 'IP address', 64).trim();
          if (!net.isIP(ip)) throw new HttpError(400, 'Enter a valid IP address');
          entry = action === 'remove' ? ip : { ip, source: BAN_SOURCE, ...(reason ? { reason } : {}) };
          break;
        }
        default:
          throw new HttpError(404, 'Unknown list');
      }
      await c.call(`minecraft:${list}/${action}`, [[entry]]);
      return { ok: true };
    },
  );
}
