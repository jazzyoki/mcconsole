// Types shared by the server and the web app. Type-only: import with `import type`.

/** Overall health of a server as shown in the UI. No TPS/CPU by design. */
export type Health = 'healthy' | 'degraded' | 'idle' | 'starting' | 'offline' | 'auth_error';

/** MSMP player reference. Either field may be missing. */
export interface Player {
  id?: string;
  name?: string;
}

export interface OnlinePlayer {
  id?: string;
  name: string;
  /** When MC Console saw the player join. Null if they were already online when it connected. */
  joinedAt: number | null;
}

export interface ServerSummary {
  id: string;
  name: string;
  host: string;
  health: Health;
  healthReason: string;
  msmp: {
    port: number;
    tls: boolean;
    connected: boolean;
    pingMs: number | null;
    error: string | null;
  };
  rcon: {
    enabled: boolean;
    port: number;
    connected: boolean;
    error: string | null;
  };
  started: boolean;
  version: { name: string; protocol: number } | null;
  players: OnlinePlayer[];
  maxPlayers: number | null;
  motd: string | null;
  /** When MC Console first saw the server running, or when it reported server/started. */
  upSince: number | null;
  lastSaveAt: number | null;
  lastUpdate: number | null;
}

export type EventOrigin = 'msmp' | 'rcon' | 'system';
export type EventLevel = 'info' | 'success' | 'warn' | 'error';

export interface ServerEvent {
  id: number;
  ts: number;
  serverId: string;
  serverName: string;
  source: EventOrigin;
  level: EventLevel;
  text: string;
  /** Extra text, e.g. the output of an RCON command. */
  detail?: string;
}

/** What the UI sends when adding or editing a server. Empty secrets on edit keep the stored ones. */
export interface ServerConfigInput {
  name: string;
  host: string;
  msmpPort: number;
  msmpSecret?: string;
  msmpTls: boolean;
  /** Accept any certificate (no check at all). Ignored when a fingerprint is set. */
  msmpTlsInsecure: boolean;
  /** SHA-256 fingerprint of the one certificate to trust (for self-signed certificates). Empty for none. */
  msmpTlsFingerprint?: string;
  rconEnabled: boolean;
  rconPort: number;
  rconPassword?: string;
}

/** A stored server config as the API returns it: secrets are never sent back. */
export interface ServerConfigView {
  id: string;
  name: string;
  host: string;
  msmpPort: number;
  msmpTls: boolean;
  msmpTlsInsecure: boolean;
  msmpTlsFingerprint: string | null;
  hasMsmpSecret: boolean;
  rconEnabled: boolean;
  rconPort: number;
  hasRconPassword: boolean;
}

export interface ConnectionTestResult {
  msmp: {
    ok: boolean;
    pingMs?: number;
    version?: string;
    players?: number;
    maxPlayers?: number;
    started?: boolean;
    error?: string;
    /** Set when TLS failed because the certificate isn't trusted: its fingerprint, to check and trust it. */
    certificate?: { fingerprint: string; problem: string };
  };
  rcon: {
    ok: boolean;
    skipped?: boolean;
    pingMs?: number;
    error?: string;
  };
}

export type SettingValue = string | number | boolean;
export type Settings = Record<string, SettingValue>;

export interface GameRule {
  key: string;
  type: 'boolean' | 'integer';
  value: boolean | number;
}

export interface Operator {
  player: Player;
  permissionLevel?: number;
  bypassesPlayerLimit?: boolean;
}

export interface UserBan {
  player: Player;
  reason?: string;
  source?: string;
  expires?: string;
}

export interface IpBan {
  ip: string;
  reason?: string;
  source?: string;
  expires?: string;
}

export interface AccessLists {
  allowlist: Player[];
  operators: Operator[];
  bans: UserBan[];
  ipBans: IpBan[];
}

export type AccessListName = 'allowlist' | 'operators' | 'bans' | 'ip_bans';

/** GET /api/version */
export interface VersionInfo {
  /** The release version from version.txt, or null when the file is missing or malformed. */
  version: string | null;
}

/** Messages on the /api/stream server-sent-events channel. */
export type StreamMessage =
  | { type: 'snapshot'; servers: ServerSummary[]; events: ServerEvent[] }
  | { type: 'server'; server: ServerSummary }
  | { type: 'removed'; id: string }
  | { type: 'event'; event: ServerEvent };
