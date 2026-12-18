// A fake Minecraft server for development: MSMP (ws://, no TLS) and RCON. Started by mock-minecraft.ts.
import net from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';
import { decodePackets, encodePacket } from '../src/rcon.js';

/** The documented mock credentials (README). Not secret, and never those of a real server. */
export const DEFAULT_SECRET = 'mocksecret'.repeat(4);
export const DEFAULT_RCON_PASSWORD = 'mockpassword';

export interface MockOptions {
  /** Address both listeners bind to. Loopback unless MOCK_HOST says otherwise. */
  host: string;
  msmpPort: number;
  rconPort: number;
  secret: string;
  rconPassword: string;
}

export function optionsFromEnv(env: NodeJS.ProcessEnv = process.env): MockOptions {
  return {
    host: env.MOCK_HOST || '127.0.0.1',
    msmpPort: Number(env.MOCK_MSMP_PORT ?? 25585),
    rconPort: Number(env.MOCK_RCON_PORT ?? 25575),
    secret: env.MOCK_SECRET || DEFAULT_SECRET,
    rconPassword: env.MOCK_RCON_PASSWORD || DEFAULT_RCON_PASSWORD,
  };
}

const isLoopback = (host: string) => host === 'localhost' || host === '::1' || host.startsWith('127.');

/**
 * What the mock prints at startup: where it listens and how clients authenticate. The documented defaults are
 * shown so they can be copied; credentials set through the environment are never printed.
 */
export function startupLines(opts: MockOptions, msmpPort: number, rconPort: number): string[] {
  const host = opts.host.includes(':') ? `[${opts.host}]` : opts.host;
  const credential = (value: string, fallback: string, variable: string) => (value === fallback ? `"${value}"` : `set by ${variable}`);
  return [
    `[mock] MSMP ws://${host}:${msmpPort}  secret: ${credential(opts.secret, DEFAULT_SECRET, 'MOCK_SECRET')}`,
    `[mock] RCON ${host}:${rconPort}  password: ${credential(opts.rconPassword, DEFAULT_RCON_PASSWORD, 'MOCK_RCON_PASSWORD')}`,
    ...(isLoopback(opts.host) ? [] : [`[mock] Listening on ${opts.host}: other machines that reach this address can use the mock.`]),
  ];
}

type P = { id: string; name: string };
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const pool: P[] = ['Steve_42', 'MossyMiner', 'KaiPixel', 'Redstone_Rae', 'Lumen', 'ObsidianOwl'].map((name, i) => ({ id: uuid(i + 1), name }));
let online: P[] = pool.slice(0, 3);
const settings: Record<string, unknown> = {
  motd: 'A mock Minecraft server',
  max_players: 20,
  difficulty: 'normal',
  game_mode: 'survival',
  force_game_mode: false,
  allow_flight: true,
  view_distance: 12,
  simulation_distance: 10,
  spawn_protection_radius: 16,
  pause_when_empty_seconds: 60,
  entity_broadcast_range: 100,
  autosave: true,
  player_idle_timeout: 0,
  operator_user_permission_level: 4,
  use_allowlist: true,
  enforce_allowlist: true,
  hide_online_players: false,
  accept_transfers: false,
  status_replies: true,
  status_heartbeat_interval: 0,
};
const gamerules = [
  { key: 'minecraft:keep_inventory', type: 'boolean', value: false },
  { key: 'minecraft:advance_time', type: 'boolean', value: true },
  { key: 'minecraft:spawn_mobs', type: 'boolean', value: true },
  { key: 'minecraft:mob_griefing', type: 'boolean', value: true },
  { key: 'minecraft:players_sleeping_percentage', type: 'integer', value: 100 },
  { key: 'minecraft:random_tick_speed', type: 'integer', value: 3 },
];
let allowlist: P[] = [...pool];
let operators = [{ player: pool[0]!, permissionLevel: 4, bypassesPlayerLimit: false }];
let bans: { player: P; reason?: string; source?: string }[] = [{ player: { id: uuid(99), name: 'Griefer_99' }, reason: 'Griefing spawn', source: 'Server' }];
let ipBans: { ip: string; reason?: string; source?: string }[] = [];

const clients = new Set<WebSocket>();
const notify = (method: string, params?: unknown) => {
  const msg = JSON.stringify({ jsonrpc: '2.0', method: `minecraft:notification/${method}`, ...(params !== undefined ? { params: [params] } : {}) });
  for (const c of clients) c.send(msg);
};
const status = () => ({ started: true, players: online, version: { name: '1.21.10', protocol: 773 } });

/** Replies like a vanilla server for a few common commands. */
function rconReply(command: string): string {
  const [name = '', ...args] = command.trim().replace(/^\//, '').split(/\s+/);
  switch (name) {
    case 'list':
      return `There are ${online.length} of a max of ${String(settings.max_players)} players online: ${online.map((x) => x.name).join(', ')}`;
    case 'say':
    case 'save-all':
      return name === 'save-all' ? 'Saving the game (this may take a moment!)Saved the game' : '';
    case 'time':
      return args[0] === 'query' ? 'The time is 6000' : `Set the time to ${args[1] === 'night' ? 13000 : 1000}`;
    case 'weather':
      return `Set the weather to ${args[0] === 'rain' ? 'rain' : args[0] === 'thunder' ? 'rain & thunder' : 'clear'}`;
    case 'difficulty':
      return args[0] ? `The difficulty has been set to ${args[0]}` : 'The difficulty is Normal';
    case 'seed':
      return 'Seed: [-4172144997902289642]';
    default:
      return `§cUnknown or incomplete command, see below for error§r\n${command}<--[HERE]`;
  }
}
const match = (a: { id?: string; name?: string }, b: P) => (a.id && a.id === b.id) || (a.name && a.name.toLowerCase() === b.name.toLowerCase());
const resolve = (p: { id?: string; name?: string }): P => pool.find((x) => match(p, x)) ?? { id: p.id ?? uuid(500 + Math.floor(Math.random() * 400)), name: p.name ?? 'unknown' };

function handle(method: string, params: unknown[]): unknown {
  const [a] = params as [never];
  const m = method.replace(/^minecraft:/, '');
  const setting = /^serversettings\/(\w+)(\/set)?$/.exec(m);
  if (setting) {
    const key = setting[1]!;
    if (!(key in settings)) throw { code: -32601, message: 'Method not found' };
    if (setting[2]) settings[key] = a;
    return settings[key];
  }
  switch (m) {
    case 'server/status':
      return status();
    case 'server/save':
      setTimeout(() => notify('server/saved'), 300);
      return true;
    case 'server/stop':
      return true;
    case 'server/system_message':
      console.log('[mock] system message:', JSON.stringify(a));
      return true;
    case 'players':
      return online;
    case 'players/kick': {
      const kicked = (a as { player: P }[]).map((k) => k.player);
      for (const k of kicked) {
        const p = online.find((x) => match(k, x));
        if (p) notify('players/left', p);
      }
      online = online.filter((x) => !kicked.some((k) => match(k, x)));
      return kicked;
    }
    case 'gamerules':
      return gamerules;
    case 'gamerules/update': {
      const upd = a as { key: string; value: unknown };
      const rule = gamerules.find((r) => r.key === upd.key);
      if (!rule) throw { code: -32602, message: 'Unknown game rule' };
      rule.value = upd.value as never;
      notify('gamerules/updated', rule);
      return rule;
    }
    case 'allowlist':
      return allowlist;
    case 'allowlist/add':
      for (const p of a as P[]) if (!allowlist.some((x) => match(p, x))) allowlist.push(resolve(p));
      return allowlist;
    case 'allowlist/remove':
      allowlist = allowlist.filter((x) => !(a as P[]).some((p) => match(p, x)));
      return allowlist;
    case 'operators':
      return operators;
    case 'operators/add':
      for (const o of a as { player: P; permissionLevel?: number }[]) {
        operators.push({ player: resolve(o.player), permissionLevel: o.permissionLevel ?? 4, bypassesPlayerLimit: false });
        notify('operators/added', o);
      }
      return operators;
    case 'operators/remove':
      operators = operators.filter((o) => !(a as P[]).some((p) => match(p, o.player)));
      return operators;
    case 'bans':
      return bans;
    case 'bans/add':
      for (const b of a as { player: P; reason?: string }[]) {
        bans.push({ ...b, player: resolve(b.player) });
        online = online.filter((x) => !match(b.player, x));
        notify('bans/added', b);
      }
      return bans;
    case 'bans/remove':
      bans = bans.filter((b) => !(a as P[]).some((p) => match(p, b.player)));
      return bans;
    case 'ip_bans':
      return ipBans;
    case 'ip_bans/add':
      ipBans.push(...(a as { ip: string }[]));
      return ipBans;
    case 'ip_bans/remove':
      ipBans = ipBans.filter((b) => !(a as string[]).includes(b.ip));
      return ipBans;
    default:
      throw { code: -32601, message: 'Method not found', data: `Method not found: ${method}` };
  }
}

export interface RunningMock {
  msmp: net.AddressInfo;
  rcon: net.AddressInfo;
  close: () => Promise<void>;
}

/** Starts both listeners on `opts.host` (port 0 picks a free port). Rejects if either can't listen. */
export async function startMock(opts: MockOptions): Promise<RunningMock> {
  const wss = new WebSocketServer({
    host: opts.host,
    port: opts.msmpPort,
    verifyClient: (info, cb) => cb(info.req.headers.authorization === `Bearer ${opts.secret}`, 401, 'Unauthorized'),
  });
  wss.on('connection', (ws) => {
    clients.add(ws);
    ws.on('close', () => clients.delete(ws));
    ws.on('message', (data) => {
      let req: { id: number; method: string; params?: unknown[] };
      try {
        req = JSON.parse(data.toString()) as typeof req;
      } catch {
        ws.send(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }));
        return;
      }
      // simulate a little latency
      setTimeout(() => {
        try {
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: handle(req.method, req.params ?? []) }));
        } catch (error) {
          ws.send(JSON.stringify({ jsonrpc: '2.0', id: req.id, error }));
        }
      }, 5 + Math.random() * 15);
    });
  });

  const rcon = net.createServer((sock) => {
    let buf: Buffer = Buffer.alloc(0);
    let authed = false;
    sock.on('error', () => undefined);
    sock.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      let packets;
      try {
        ({ packets, rest: buf } = decodePackets(buf));
      } catch {
        sock.destroy();
        return;
      }
      for (const p of packets) {
        if (p.type === 3) {
          authed = p.body === opts.rconPassword;
          sock.write(encodePacket(authed ? p.id : -1, 2, ''));
        } else if (p.type === 2 && authed) {
          sock.write(encodePacket(p.id, 0, rconReply(p.body)));
        } else {
          sock.write(encodePacket(p.id, 0, `Unknown request ${p.type.toString(16)}`));
        }
      }
    });
  });

  const close = async () => {
    clearInterval(joins);
    for (const c of wss.clients) c.terminate();
    await Promise.all([new Promise<void>((r) => wss.close(() => r())), new Promise<void>((r) => rcon.close(() => r()))]);
  };

  // Random joins/leaves so the UI has something to show.
  const joins = setInterval(() => {
    const offline = pool.filter((p) => !online.some((o) => o.id === p.id));
    if (offline.length && (Math.random() < 0.5 || online.length === 0)) {
      const p = offline[Math.floor(Math.random() * offline.length)]!;
      online.push(p);
      notify('players/joined', p);
    } else if (online.length) {
      const p = online[Math.floor(Math.random() * online.length)]!;
      online = online.filter((x) => x !== p);
      notify('players/left', p);
    }
  }, 20000);

  try {
    await Promise.all([
      new Promise<void>((resolve, reject) => {
        wss.once('listening', resolve);
        wss.once('error', reject);
      }),
      new Promise<void>((resolve, reject) => {
        rcon.once('error', reject);
        rcon.listen(opts.rconPort, opts.host, resolve);
      }),
    ]);
  } catch (err) {
    await close().catch(() => undefined);
    throw err;
  }
  return { msmp: wss.address() as net.AddressInfo, rcon: rcon.address() as net.AddressInfo, close };
}
