import { useMemo, useState, type CSSProperties } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import type { ServerSummary } from '@mcconsole/shared';
import Header from '../components/Header';
import { SearchIcon } from '../components/Icons';
import ServerDialog from '../components/ServerDialog';
import StatusChip, { Indicator } from '../components/StatusChip';
import { HEALTH, LEVEL_COLOR, clock, median, needsAttention, since } from '../format';
import { useLive, useNow, useServers } from '../live';

type Filter = 'all' | 'online' | 'issues';
const FILTERS: { id: Filter; label: string; test: (s: ServerSummary) => boolean }[] = [
  { id: 'all', label: 'All', test: () => true },
  { id: 'online', label: 'Online', test: (s) => s.msmp.connected },
  { id: 'issues', label: 'Issues', test: (s) => needsAttention(s.health) },
];

export default function Overview({ onLogout }: { onLogout: () => void }) {
  const servers = useServers();
  const { events, connected, loaded } = useLive();
  const now = useNow();
  const navigate = useNavigate();
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);

  const online = servers.filter((s) => s.msmp.connected);
  const players = online.reduce((n, s) => n + s.players.length, 0);
  const maxPlayers = online.reduce((n, s) => n + (s.maxPlayers ?? 0), 0);
  const pings = online.map((s) => s.msmp.pingMs).filter((p): p is number => p !== null);
  const slowest = online.reduce<ServerSummary | null>((a, s) => ((s.msmp.pingMs ?? 0) > (a?.msmp.pingMs ?? -1) ? s : a), null);
  const attention = servers.filter((s) => needsAttention(s.health));

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const test = FILTERS.find((f) => f.id === filter)!.test;
    return servers.filter((s) => test(s) && (!q || `${s.name} ${s.host} ${s.version?.name ?? ''}`.toLowerCase().includes(q)));
  }, [servers, filter, query]);

  const recent = events.slice(-12).reverse();

  return (
    <>
      <Header onAddServer={() => setAdding(true)} onLogout={onLogout} />
      <main className="main">
        <div className="page-head">
          <div style={{ flex: '1 1 320px' }}>
            <h1 className="page-title">Servers</h1>
            <p className="sub">
              {servers.length} server{servers.length === 1 ? '' : 's'} · managed over MSMP, console over RCON
            </p>
          </div>
          <span className="mono muted" style={{ fontSize: 12 }}>
            {connected ? 'Live updates on' : 'Reconnecting…'}
          </span>
        </div>

        {loaded && servers.length === 0 ? (
          <section className="panel" style={{ padding: 32, maxWidth: 640 }}>
            <h2 className="panel-title" style={{ fontSize: 22 }}>
              Add your first server
            </h2>
            <p className="sub" style={{ lineHeight: 1.6 }}>
              MC Console connects to each server's management API (MSMP, Minecraft 1.21.9 or newer) and, if you like, to RCON for console
              commands. You'll need the server's tailnet address, the MSMP port and its management secret.
            </p>
            <button type="button" className="btn primary" style={{ marginTop: 16 }} onClick={() => setAdding(true)}>
              Add server
            </button>
          </section>
        ) : (
          <>
            <section aria-label="Fleet summary" className="grid-kpi">
              <div className="kpi">
                <div className="kpi-label">Servers online</div>
                <div className="kpi-value">
                  {online.length}
                  <small> / {servers.length}</small>
                </div>
                <div className="kpi-sub">{servers.length - online.length === 0 ? 'All reachable' : `${servers.length - online.length} unreachable`}</div>
              </div>
              <div className="kpi">
                <div className="kpi-label">Players online</div>
                <div className="kpi-value">
                  {players}
                  {maxPlayers > 0 && <small> / {maxPlayers}</small>}
                </div>
                <div className="kpi-sub">
                  Across {online.length} server{online.length === 1 ? '' : 's'}
                </div>
              </div>
              <div className="kpi">
                <div className="kpi-label">Median MSMP ping</div>
                <div className="kpi-value">
                  {median(pings) ?? '–'}
                  {pings.length > 0 && <small> ms</small>}
                </div>
                <div className="kpi-sub">{slowest && slowest.msmp.pingMs !== null ? `Slowest: ${slowest.name}, ${slowest.msmp.pingMs} ms` : 'No data yet'}</div>
              </div>
              <div className={`kpi ${attention.length ? 'warn' : ''}`}>
                <div className="kpi-label">Needs attention</div>
                <div className="kpi-value">{attention.length}</div>
                <div className="kpi-sub">{attention.length ? attention.map((s) => `${s.name}: ${HEALTH[s.health].label.toLowerCase()}`).join(' · ') : 'Nothing to do'}</div>
              </div>
            </section>

            <div className="row-wrap">
              <section aria-label="Servers" className="grow stack">
                <div className="toolbar">
                  <label className="search">
                    <SearchIcon />
                    <input type="search" aria-label="Search servers" placeholder="Search by name, host or version" value={query} onChange={(e) => setQuery(e.target.value)} />
                  </label>
                  <div role="group" aria-label="Filter" className="segmented">
                    {FILTERS.map((f) => (
                      <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
                        {f.label} <span>{servers.filter(f.test).length}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="cards">
                  {visible.map((s) => (
                    <ServerCard key={s.id} server={s} now={now} />
                  ))}
                </div>
                {visible.length === 0 && <p className="empty">No servers match.</p>}
              </section>

              <aside aria-label="Live activity" className="side panel">
                <div className="panel-head" style={{ marginBottom: 0 }}>
                  <h2 className="panel-title" style={{ fontSize: 18 }}>
                    Live activity
                  </h2>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: connected ? 'var(--green)' : 'var(--amber)' }}>
                    <span className="dot" style={{ '--c': connected ? 'var(--green)' : 'var(--amber)' } as CSSProperties} />
                    {connected ? 'Streaming' : 'Paused'}
                  </span>
                </div>
                <p className="sub" style={{ margin: '4px 0 16px', fontSize: 12 }}>
                  Events from all servers
                </p>
                {recent.length === 0 ? (
                  <p className="empty">Nothing yet.</p>
                ) : (
                  <ol className="list events">
                    {recent.map((e) => (
                      <li key={e.id}>
                        <span className="dot" style={{ '--c': LEVEL_COLOR[e.level] } as CSSProperties} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: 13, overflowWrap: 'anywhere' }}>{e.text}</div>
                          <div className="event-meta">
                            {clock(e.ts)} · <Link to={`/servers/${e.serverId}`}>{e.serverName}</Link>
                          </div>
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </aside>
            </div>
          </>
        )}
      </main>
      {adding && (
        <ServerDialog
          onClose={() => setAdding(false)}
          onSaved={(id) => {
            setAdding(false);
            navigate(`/servers/${id}`);
          }}
        />
      )}
    </>
  );
}

function ServerCard({ server: s, now }: { server: ServerSummary; now: number }) {
  const color = HEALTH[s.health].color;
  const fill = s.maxPlayers ? Math.min(100, Math.round((s.players.length / s.maxPlayers) * 100)) : 0;
  const warn = needsAttention(s.health);
  const msmpSlow = s.msmp.pingMs === null || s.healthReason.startsWith('Slow');
  const msmpColor = !s.msmp.connected ? 'var(--red)' : msmpSlow ? 'var(--amber)' : 'var(--green)';
  const rconColor = !s.rcon.enabled ? 'var(--gray)' : s.rcon.connected ? 'var(--green)' : 'var(--red)';
  return (
    <Link to={`/servers/${s.id}`} className="card">
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div className="card-name">{s.name}</div>
          <div className="card-host">
            {s.host}:{s.msmp.port}
          </div>
        </div>
        <StatusChip health={s.health} />
      </div>
      {s.motd ? <div className="card-motd">“{s.motd}”</div> : null}
      <div className="stats">
        <div>
          <div className="stat-label">Players</div>
          <div className="stat-value">{s.msmp.connected ? `${s.players.length} / ${s.maxPlayers ?? '?'}` : '–'}</div>
          <div className="bar" style={{ '--c': color } as CSSProperties}>
            <span style={{ width: `${fill}%` }} />
          </div>
        </div>
        <div>
          <div className="stat-label">Ping</div>
          <div className="stat-value" style={{ color: s.health === 'degraded' && s.msmp.pingMs !== null ? 'var(--amber)' : undefined }}>
            {s.msmp.connected && s.msmp.pingMs !== null ? `${s.msmp.pingMs} ms` : '–'}
          </div>
        </div>
        <div>
          <div className="stat-label">Uptime</div>
          <div className="stat-value">{since(s.upSince, now)}</div>
        </div>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        {s.version && <span className="tag">{s.version.name}</span>}
        <span className="conn">
          <Indicator color={msmpColor}>MSMP</Indicator>
          <Indicator color={rconColor}>{s.rcon.enabled ? 'RCON' : 'RCON off'}</Indicator>
        </span>
      </div>
      <div style={{ fontSize: 12, color: warn ? color : 'var(--muted)', overflowWrap: 'anywhere' }}>{s.healthReason}</div>
    </Link>
  );
}
