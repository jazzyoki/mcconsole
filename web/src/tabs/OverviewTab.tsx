import type { CSSProperties } from 'react';
import type { ServerSummary } from '@mcconsole/shared';
import { LEVEL_COLOR, avatarColor, clock, dateTime, since } from '../format';
import { useNow, useServerEvents } from '../live';

export default function OverviewTab({ server: s }: { server: ServerSummary }) {
  const now = useNow();
  const events = useServerEvents(s.id).slice(-8).reverse();
  const online = s.msmp.connected;

  return (
    <div className="stack" style={{ gap: 20 }}>
      <div className="grid-kpi">
        <div className="kpi">
          <div className="kpi-label">Players</div>
          <div className="kpi-value">
            {online ? s.players.length : '–'}
            {online && s.maxPlayers !== null && <small> / {s.maxPlayers}</small>}
          </div>
          <div className="kpi-sub">{s.healthReason}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">MSMP ping</div>
          <div className="kpi-value">
            {online && s.msmp.pingMs !== null ? s.msmp.pingMs : '–'}
            {online && s.msmp.pingMs !== null && <small> ms</small>}
          </div>
          <div className="kpi-sub">Round trip of a status request</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Uptime</div>
          <div className="kpi-value">{since(s.upSince, now)}</div>
          <div className="kpi-sub">{s.upSince ? `Seen running since ${dateTime(s.upSince)}` : 'Not running'}</div>
        </div>
        <div className="kpi">
          <div className="kpi-label">Last save</div>
          <div className="kpi-value">{s.lastSaveAt ? since(s.lastSaveAt, now) : '–'}</div>
          <div className="kpi-sub">{s.lastSaveAt ? `ago, at ${clock(s.lastSaveAt)}` : 'No save seen yet'}</div>
        </div>
      </div>

      <div className="grid-auto">
        <section className="panel">
          <h2 className="panel-title" style={{ marginBottom: 12 }}>
            Online now
          </h2>
          {s.players.length === 0 ? (
            <p className="empty">{online ? 'Nobody is online.' : 'Server not connected.'}</p>
          ) : (
            <ul className="list plain">
              {s.players.map((p) => (
                <li key={p.id ?? p.name}>
                  <span aria-hidden="true" className="avatar" style={{ background: avatarColor(p.name) }}>
                    {p.name.charAt(0).toUpperCase()}
                  </span>
                  <span style={{ flex: 1, fontWeight: 500 }}>{p.name}</span>
                  <span className="mono muted" style={{ fontSize: 12 }}>
                    {p.joinedAt ? since(p.joinedAt, now) : ''}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="panel">
          <h2 className="panel-title" style={{ marginBottom: 12 }}>
            Server info
          </h2>
          <dl className="info">
            <dt>MOTD</dt>
            <dd>{s.motd || '–'}</dd>
            <dt>Version</dt>
            <dd>{s.version ? `${s.version.name} (protocol ${s.version.protocol})` : '–'}</dd>
            <dt>Max players</dt>
            <dd>{s.maxPlayers ?? '–'}</dd>
            <dt>MSMP</dt>
            <dd className="mono" style={{ fontSize: 12 }}>
              {online ? `connected · ${s.msmp.tls ? 'TLS' : 'no TLS'}` : s.msmp.error ?? 'not connected'}
            </dd>
            <dt>RCON</dt>
            <dd className="mono" style={{ fontSize: 12 }}>
              {!s.rcon.enabled ? 'off' : s.rcon.connected ? `connected · port ${s.rcon.port}` : s.rcon.error ?? 'not connected'}
            </dd>
          </dl>
        </section>

        <section className="panel">
          <h2 className="panel-title" style={{ marginBottom: 12 }}>
            Recent events
          </h2>
          {events.length === 0 ? (
            <p className="empty">Nothing yet.</p>
          ) : (
            <ol className="list">
              {events.map((e) => (
                <li key={e.id} style={{ alignItems: 'flex-start' }}>
                  <span className="dot" style={{ '--c': LEVEL_COLOR[e.level], width: 8, height: 8, marginTop: 6 } as CSSProperties} />
                  <span style={{ flex: 1, fontSize: 13, overflowWrap: 'anywhere' }}>{e.text}</span>
                  <span className="mono muted" style={{ fontSize: 11 }}>
                    {clock(e.ts)}
                  </span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
