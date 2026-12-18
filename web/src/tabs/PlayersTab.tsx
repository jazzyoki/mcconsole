import { useState, type CSSProperties } from 'react';
import type { OnlinePlayer, Operator, ServerSummary } from '@mcconsole/shared';
import { api, errorText } from '../api';
import { avatarColor, since } from '../format';
import { useNow } from '../live';
import { isOperator } from '../players';
import { useToast } from '../toast';
import { useLoad } from '../useLoad';

export default function PlayersTab({ server, onMessageAll }: { server: ServerSummary; onMessageAll: () => void }) {
  const now = useNow();
  const notify = useToast();
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  // Without the operator list, roles are unknown: showing everyone as "Player" would be wrong for operators.
  const operators = useLoad<Operator[]>(server.msmp.connected ? `/servers/${server.id}/operators` : null);
  const role = (p: OnlinePlayer) => {
    if (!operators.data) return <span className="muted" title={operators.error ? "The operator list couldn't be loaded" : 'Loading the operator list…'}>Unknown</span>;
    return isOperator(p, operators.data) ? <span className="badge" style={{ '--c': 'var(--green)' } as CSSProperties}>Operator</span> : <span className="muted">Player</span>;
  };

  const players = server.players.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()));

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      notify(done);
    } catch (err) {
      notify(errorText(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const kick = (list: OnlinePlayer[]) => {
    const reason = window.prompt(list.length === 1 ? `Kick ${list[0]!.name}? Optional message:` : `Kick all ${list.length} players? Optional message:`, '');
    if (reason === null) return;
    void run(
      () => api.post(`/servers/${server.id}/players/kick`, { players: list.map((p) => ({ name: p.name, id: p.id })), message: reason }),
      list.length === 1 ? `Kicked ${list[0]!.name}` : `Kicked ${list.length} players`,
    );
  };

  const ban = (p: OnlinePlayer) => {
    const reason = window.prompt(`Ban ${p.name}? Optional reason:`, '');
    if (reason === null) return;
    void run(async () => {
      await api.post(`/servers/${server.id}/access/bans/add`, { name: p.name, id: p.id, reason });
    }, `Banned ${p.name}`);
  };

  if (!server.msmp.connected) return <p className="empty">The server isn't connected.</p>;

  return (
    <div className="stack">
      <div className="toolbar">
        <input type="search" className="in" aria-label="Search players" placeholder="Search players" value={query} onChange={(e) => setQuery(e.target.value)} style={{ flex: '1 1 260px', width: 'auto' }} />
        <button type="button" className="btn" onClick={onMessageAll}>
          Message all
        </button>
        <button type="button" className="btn warn" disabled={busy || server.players.length === 0} onClick={() => kick(server.players)}>
          Kick all
        </button>
      </div>
      {operators.error && server.players.length > 0 && (
        <div className="alert error" role="alert" style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <span style={{ flex: 1 }}>Couldn't load the operator list, so roles show as unknown. {operators.error}</span>
          <button type="button" className="btn" disabled={operators.loading} onClick={operators.reload}>
            {operators.loading ? 'Retrying…' : 'Retry'}
          </button>
        </div>
      )}
      {server.players.length === 0 ? (
        <p className="empty">Nobody is online.</p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col" style={{ width: '30%' }}>
                  Player
                </th>
                <th scope="col" style={{ width: '30%' }}>
                  UUID
                </th>
                <th scope="col" style={{ width: '12%' }}>
                  Role
                </th>
                <th scope="col" style={{ width: '10%' }}>
                  Online for
                </th>
                <th scope="col" style={{ width: '18%', textAlign: 'right' }}>
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {players.map((p) => (
                <tr key={p.id ?? p.name}>
                  <th scope="row">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <span aria-hidden="true" className="avatar" style={{ background: avatarColor(p.name) }}>
                        {p.name.charAt(0).toUpperCase()}
                      </span>
                      {p.name}
                    </div>
                  </th>
                  <td className="mono muted" style={{ fontSize: 12 }}>
                    {p.id ?? '–'}
                  </td>
                  <td>{role(p)}</td>
                  <td className="mono" style={{ fontSize: 12 }}>
                    {p.joinedAt ? since(p.joinedAt, now) : '–'}
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
                      <button type="button" className="btn" aria-label={`Kick ${p.name}`} disabled={busy} onClick={() => kick([p])}>
                        Kick
                      </button>
                      <button type="button" className="btn" style={{ color: 'var(--red)' }} aria-label={`Ban ${p.name}`} disabled={busy} onClick={() => ban(p)}>
                        Ban
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
